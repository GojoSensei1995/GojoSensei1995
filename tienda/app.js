/* Cattleya · Caja de la tienda.
 * App web sin librerías: habla directo con Supabase (Auth, PostgREST y la función
 * registrar_venta_carrito). Cada tabla tiene RLS: cada cuenta solo ve y cambia lo suyo.
 * La clave de abajo es la «publicable» de Supabase: está hecha para ir en el navegador. */
"use strict";

const SUPABASE_URL = "https://qfqnjfaxvxeoartgsngg.supabase.co";
const SUPABASE_KEY = "sb_publishable_03VSl-PnMKJViwSR2nsCKw_0QSfft2a";
const ZONA = "America/Bogota";
const ESPERA_MS = 15000;
const LLAVE_SESION = "cattleya.sesion";

const estado = {
  sesion: null,      // { access_token, refresh_token, expires_at, user }
  perfil: null,      // { display_name, shop_name }
  productos: [],
  turno: null,       // fila de shift_summary del turno abierto, o null
  carrito: new Map(),// product_id -> cantidad
  pago: "efectivo",
  recibido: "",
  llave: null,       // llave de la venta en curso: la misma en cada reintento
  cobrando: false,
  mensajeIngreso: "",
};

/* ---------- Utilidades ---------- */

function h(etiqueta, atributos, ...hijos) {
  const el = document.createElement(etiqueta);
  for (const [k, v] of Object.entries(atributos || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "class") el.className = v;
    else if (k === "style") el.style.cssText = v; // por CSSOM: la política de seguridad no deja style="" en línea
    else if (k === "value") el.value = v;
    else if (k === "checked") el.checked = !!v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const hijo of hijos.flat()) {
    if (hijo === null || hijo === undefined || hijo === false) continue;
    el.append(hijo instanceof Node ? hijo : document.createTextNode(String(hijo)));
  }
  return el;
}

const pesos = (n) => "$" + Math.round(Number(n) || 0).toLocaleString("es-CO");
const soloDigitos = (t) => String(t || "").replace(/\D/g, "");
const leerPesos = (t) => { const d = soloDigitos(t); return d === "" ? null : Number(d); };
const sinTildes = (t) => String(t || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const hoyColombia = () => new Intl.DateTimeFormat("en-CA", { timeZone: ZONA }).format(new Date());
const hora = (iso) => new Date(iso).toLocaleTimeString("es-CO", { timeZone: ZONA, hour: "numeric", minute: "2-digit" });
const fechaCorta = (iso) => new Date(iso).toLocaleDateString("es-CO", { timeZone: ZONA, day: "numeric", month: "short" });
const nuevaLlave = () => (crypto.randomUUID ? crypto.randomUUID()
  : Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join(""));

let temporizadorAviso = null;
function avisar(texto) {
  const el = document.getElementById("aviso");
  el.textContent = texto;
  el.hidden = false;
  clearTimeout(temporizadorAviso);
  temporizadorAviso = setTimeout(() => { el.hidden = true; }, 4000);
}

function confirmar(texto, botonSi = "Sí", botonNo = "Cancelar") {
  return new Promise((resolver) => {
    const d = h("dialog", {},
      h("p", { style: "font-weight:600" }, texto),
      h("div", { class: "botones" },
        h("button", { onclick: () => { d.close(); resolver(false); } }, botonNo),
        h("button", { class: "principal", onclick: () => { d.close(); resolver(true); } }, botonSi)));
    d.addEventListener("close", () => d.remove());
    d.addEventListener("cancel", () => resolver(false));
    document.body.append(d);
    d.showModal();
  });
}

/* ---------- Errores en español ---------- */

class ErrorApi extends Error {
  constructor(mensaje, codigo, estadoHttp, red = false) {
    super(mensaje);
    this.codigo = codigo;
    this.estadoHttp = estadoHttp;
    this.red = red;
  }
}

const MENSAJES = {
  weak_password: "La contraseña debe tener al menos 8 caracteres, con mayúscula, minúscula, número y símbolo.",
  email_address_invalid: "Ese correo no es válido. Revisa que esté bien escrito.",
  validation_failed: "Revisa el correo y la contraseña.",
  user_already_exists: "Ya hay una cuenta con ese correo. Ingresa o usa «Olvidé mi contraseña».",
  email_exists: "Ya hay una cuenta con ese correo. Ingresa o usa «Olvidé mi contraseña».",
  email_not_confirmed: "Confirma tu correo: te enviamos un enlace. Revisa también la carpeta de spam.",
  invalid_credentials: "Correo o contraseña incorrectos.",
  over_email_send_rate_limit: "Se enviaron muchos correos seguidos. Espera unos minutos y vuelve a intentar.",
  over_request_rate_limit: "Demasiados intentos seguidos. Espera un minuto y vuelve a intentar.",
  signup_disabled: "Por ahora no se pueden crear cuentas nuevas.",
  refresh_token_not_found: "Tu sesión se cerró. Ingresa de nuevo.",
  "42501": "No tienes permiso para hacer eso.",
  PGRST301: "Tu sesión se cerró. Ingresa de nuevo.",
};

function mensajeDe(error) {
  if (error instanceof ErrorApi) return error.message;
  if (error && error.name === "AbortError") return "No hubo respuesta. Revisa tu conexión e inténtalo de nuevo.";
  return "No se pudo completar. Revisa tu conexión e inténtalo de nuevo.";
}

/* ---------- Supabase ---------- */

async function pedir(ruta, { metodo = "GET", cuerpo, conSesion = true, encabezados = {} } = {}) {
  if (conSesion) await asegurarSesion();
  const control = new AbortController();
  const reloj = setTimeout(() => control.abort(), ESPERA_MS);
  let r;
  try {
    r = await fetch(SUPABASE_URL + ruta, {
      method: metodo,
      signal: control.signal,
      headers: {
        apikey: SUPABASE_KEY,
        "Content-Type": "application/json",
        ...(conSesion && estado.sesion ? { Authorization: "Bearer " + estado.sesion.access_token } : {}),
        ...encabezados,
      },
      body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
    });
  } catch (e) {
    throw new ErrorApi(e.name === "AbortError"
      ? "No hubo respuesta. Revisa tu conexión e inténtalo de nuevo."
      : "Sin conexión. Revisa el internet e inténtalo de nuevo.", "red", 0, true);
  } finally {
    clearTimeout(reloj);
  }
  const texto = await r.text();
  let datos = null;
  try { datos = texto ? JSON.parse(texto) : null; } catch { datos = texto; }
  if (r.ok) return datos;

  const codigo = (datos && (datos.error_code || (typeof datos.code === "string" ? datos.code : null))) || String(r.status);
  if (r.status === 401 && conSesion) {
    cerrarSesionLocal("Tu sesión se cerró. Ingresa de nuevo.");
    throw new ErrorApi("Tu sesión se cerró. Ingresa de nuevo.", codigo, 401);
  }
  if (MENSAJES[codigo]) throw new ErrorApi(MENSAJES[codigo], codigo, r.status);
  const original = datos && (datos.message || datos.msg || datos.error_description || datos.error);
  if (codigo === "P0001" && original) throw new ErrorApi(original, codigo, r.status); // mensajes de la base, ya en español
  if (codigo === "23505") throw new ErrorApi("Eso ya existe.", codigo, r.status);
  if (codigo === "23514") throw new ErrorApi("Algún valor no es válido. Revisa los números.", codigo, r.status);
  throw new ErrorApi("No se pudo completar (" + codigo + "). Inténtalo de nuevo.", codigo, r.status);
}

const rest = (ruta, opciones) => pedir("/rest/v1/" + ruta, opciones);

function guardarSesion(datos) {
  estado.sesion = {
    access_token: datos.access_token,
    refresh_token: datos.refresh_token,
    expires_at: datos.expires_at || Math.floor(Date.now() / 1000) + (datos.expires_in || 3600),
    user: datos.user,
  };
  localStorage.setItem(LLAVE_SESION, JSON.stringify(estado.sesion));
}

let renovando = null;
async function asegurarSesion() {
  const s = estado.sesion;
  if (!s) throw new ErrorApi("Ingresa para continuar.", "sin_sesion", 401);
  if (s.expires_at - Date.now() / 1000 > 60) return;
  renovando = renovando || pedir("/auth/v1/token?grant_type=refresh_token", {
    metodo: "POST", conSesion: false, cuerpo: { refresh_token: s.refresh_token },
  }).then(guardarSesion).catch((e) => {
    if (!e.red) cerrarSesionLocal("Tu sesión se cerró. Ingresa de nuevo.");
    throw e;
  }).finally(() => { renovando = null; });
  await renovando;
}

function cerrarSesionLocal(mensaje = "") {
  estado.sesion = null;
  estado.perfil = null;
  estado.productos = [];
  estado.turno = null;
  estado.carrito = new Map();
  estado.llave = null;
  localStorage.removeItem(LLAVE_SESION);
  estado.mensajeIngreso = mensaje;
  if (!location.hash.startsWith("#/ingresar")) location.hash = "#/ingresar";
  else pintar();
}

/* ---------- Datos ---------- */

async function cargarProductos() {
  estado.productos = await rest("product?select=id,name,code,price,cost,stock,active,favorite&order=name.asc") || [];
  // Lo que ya no existe o quedó inactivo sale del carrito.
  for (const id of [...estado.carrito.keys()]) {
    const p = estado.productos.find((x) => x.id === id);
    if (!p || !p.active) estado.carrito.delete(id);
  }
  guardarCarrito();
}

async function cargarTurno() {
  const filas = await rest("shift_summary?select=*&status=eq.open&limit=1") || [];
  estado.turno = filas[0] || null;
}

async function cargarPerfil() {
  const filas = await rest("profiles?select=display_name,shop_name&limit=1") || [];
  estado.perfil = filas[0] || {};
}

function llaveCarrito() { return "cattleya.carrito." + (estado.sesion?.user?.id || ""); }
function guardarCarrito() {
  if (!estado.sesion) return;
  localStorage.setItem(llaveCarrito(), JSON.stringify({ items: [...estado.carrito], pago: estado.pago }));
}
function leerCarrito() {
  try {
    const d = JSON.parse(localStorage.getItem(llaveCarrito()) || "null");
    if (d) { estado.carrito = new Map(d.items); estado.pago = d.pago === "nequi" ? "nequi" : "efectivo"; }
  } catch { estado.carrito = new Map(); }
}

/* ---------- Armazón ---------- */

const PESTANAS = [
  ["#/vender", "🛒", "Vender"],
  ["#/productos", "📦", "Productos"],
  ["#/caja", "💵", "Caja"],
  ["#/dia", "📈", "Mi día"],
];

function armazon(actual, ...contenido) {
  const unidades = [...estado.carrito.values()].reduce((a, b) => a + b, 0);
  return [
    h("header", { class: "barra" },
      h("span", { class: "tienda" }, estado.perfil?.shop_name || "Mi tienda"),
      h("button", { class: "boton", onclick: salir, "aria-label": "Salir de la cuenta" }, "Salir")),
    h("main", {}, ...contenido),
    h("nav", { class: "pestanas", "aria-label": "Secciones" },
      PESTANAS.map(([ruta, ico, texto]) => h("a", { href: ruta, "aria-current": actual === ruta ? "page" : null },
        h("span", { class: "ico", "aria-hidden": "true" }, ico),
        h("span", {}, texto, ruta === "#/vender" && unidades ? " " : "",
          ruta === "#/vender" && unidades ? h("span", { class: "punto", "aria-label": unidades + " en el carrito" }, unidades) : "")))),
  ];
}

async function salir() {
  if (estado.carrito.size && !(await confirmar("Tienes productos en el carrito. ¿Salir de todos modos?", "Salir"))) return;
  const token = estado.sesion?.access_token;
  localStorage.removeItem(llaveCarrito());
  if (token) fetch(SUPABASE_URL + "/auth/v1/logout", { method: "POST", headers: { apikey: SUPABASE_KEY, Authorization: "Bearer " + token } }).catch(() => {});
  cerrarSesionLocal("Saliste de tu cuenta.");
}

/* ---------- Ingreso, registro y contraseña ---------- */

function vistaIngresar() {
  const error = h("div", { class: "error oculto", role: "alert" });
  const correo = h("input", { type: "email", autocomplete: "username", required: true, id: "correo" });
  const clave = h("input", { type: "password", autocomplete: "current-password", required: true, id: "clave" });
  const boton = h("button", { class: "principal", type: "submit" }, "Ingresar");
  const formulario = h("form", {
    onsubmit: async (ev) => {
      ev.preventDefault();
      error.classList.add("oculto");
      boton.disabled = true; boton.textContent = "Ingresando…";
      try {
        const datos = await pedir("/auth/v1/token?grant_type=password", {
          metodo: "POST", conSesion: false, cuerpo: { email: correo.value.trim(), password: clave.value },
        });
        guardarSesion(datos);
        estado.mensajeIngreso = "";
        await iniciarDatos();
        location.hash = "#/vender";
      } catch (e) {
        error.textContent = mensajeDe(e);
        error.classList.remove("oculto");
        boton.disabled = false; boton.textContent = "Ingresar";
      }
    },
  },
  h("label", { for: "correo" }, "Correo"), correo,
  h("label", { for: "clave" }, "Contraseña"), clave,
  error,
  h("div", { style: "margin-top:16px" }, boton));
  return [h("main", {},
    h("h1", {}, h("span", { class: "marca" }, "Cattleya")),
    h("p", { class: "sutil" }, "La caja de tu tienda: ventas, turnos e inventario."),
    estado.mensajeIngreso ? h("div", { class: "alerta" }, estado.mensajeIngreso) : null,
    formulario,
    h("div", { class: "botones" },
      h("a", { class: "boton", href: "#/crear" }, "Crear cuenta"),
      h("a", { class: "boton", href: "#/olvide" }, "Olvidé mi contraseña")))];
}

const REGLAS_CLAVE = [
  [(c) => c.length >= 8, "8 caracteres o más"],
  [(c) => /[a-z]/.test(c), "una minúscula"],
  [(c) => /[A-Z]/.test(c), "una mayúscula"],
  [(c) => /[0-9]/.test(c), "un número"],
  [(c) => /[^A-Za-z0-9]/.test(c), "un símbolo (por ejemplo ! . - #)"],
];

function digitoVerificacion(nit) {
  const pesosDv = [3, 7, 13, 17, 19, 23, 29, 37, 41, 43, 47, 53, 59, 67, 71];
  const d = soloDigitos(nit).split("").reverse();
  const suma = d.reduce((s, x, i) => s + Number(x) * pesosDv[i], 0) % 11;
  return suma > 1 ? 11 - suma : suma;
}

function vistaCrear() {
  const error = h("div", { class: "error oculto", role: "alert" });
  const campo = (id, texto, attrs = {}) => [h("label", { for: id }, texto), h("input", { id, ...attrs })];
  const tipo = h("select", { id: "tipo" }, h("option", { value: "NIT" }, "NIT (RUT)"), h("option", { value: "CC" }, "Cédula"));
  const dvCaja = h("div", {}, ...campo("dv", "Dígito de verificación (DV)", { inputmode: "numeric", maxlength: "1" }));
  tipo.addEventListener("change", () => dvCaja.classList.toggle("oculto", tipo.value !== "NIT"));
  const clave = h("input", { id: "clave", type: "password", autocomplete: "new-password", required: true });
  const reglas = h("ul", { class: "ayuda", style: "margin:6px 0 0;padding-left:18px" });
  const pintarReglas = () => {
    reglas.replaceChildren(...REGLAS_CLAVE.map(([ok, t]) => h("li", { style: ok(clave.value) ? "color:var(--verde)" : "" }, (ok(clave.value) ? "✓ " : "") + t)));
  };
  clave.addEventListener("input", pintarReglas);
  pintarReglas();
  const boton = h("button", { class: "principal", type: "submit" }, "Crear cuenta");
  const val = (id) => document.getElementById(id).value.trim();

  const formulario = h("form", {
    onsubmit: async (ev) => {
      ev.preventDefault();
      error.classList.add("oculto");
      const mostrar = (t) => { error.textContent = t; error.classList.remove("oculto"); };
      const numero = soloDigitos(val("numero"));
      const dv = soloDigitos(val("dv"));
      if (!val("nombre") || !val("tienda")) return mostrar("Escribe tu nombre y el nombre de la tienda.");
      if (!/^[0-9]{5,15}$/.test(numero)) return mostrar("El número de documento debe tener entre 5 y 15 dígitos, sin puntos.");
      if (tipo.value === "NIT") {
        if (!/^[0-9]$/.test(dv)) return mostrar("Escribe el dígito de verificación del NIT (un solo número).");
        if (Number(dv) !== digitoVerificacion(numero)) return mostrar("El dígito de verificación no corresponde a ese NIT. Revisa el número.");
      }
      const fallas = REGLAS_CLAVE.filter(([ok]) => !ok(clave.value)).map(([, t]) => t);
      if (fallas.length) return mostrar("A la contraseña le falta: " + fallas.join(", ") + ".");
      boton.disabled = true; boton.textContent = "Creando…";
      try {
        const datos = await pedir("/auth/v1/signup", {
          metodo: "POST", conSesion: false,
          cuerpo: {
            email: val("correo"), password: clave.value,
            data: { display_name: val("nombre"), shop_name: val("tienda"), doc_type: tipo.value, doc_number: numero, doc_dv: tipo.value === "NIT" ? dv : "" },
          },
        });
        if (datos && datos.access_token) {
          guardarSesion(datos);
          await iniciarDatos();
          location.hash = "#/vender";
          return;
        }
        const usuario = (datos && datos.user) || datos;
        if (usuario && Array.isArray(usuario.identities) && usuario.identities.length === 0) {
          throw new ErrorApi(MENSAJES.user_already_exists, "user_already_exists", 400);
        }
        estado.mensajeIngreso = "Te enviamos un correo para confirmar tu cuenta. Ábrelo, toca el enlace y luego ingresa aquí. Revisa también la carpeta de spam.";
        location.hash = "#/ingresar";
      } catch (e) {
        mostrar(mensajeDe(e));
        boton.disabled = false; boton.textContent = "Crear cuenta";
      }
    },
  },
  ...campo("nombre", "Tu nombre", { autocomplete: "name", required: true }),
  ...campo("tienda", "Nombre de la tienda", { required: true }),
  ...campo("correo", "Correo", { type: "email", autocomplete: "email", required: true }),
  h("label", { for: "tipo" }, "Tipo de documento"), tipo,
  ...campo("numero", "Número de NIT o cédula", { inputmode: "numeric", required: true, autocomplete: "off" }),
  dvCaja,
  h("label", { for: "clave" }, "Contraseña"), clave,
  h("p", { class: "ayuda" }, "Debe tener:"), reglas,
  error,
  h("div", { style: "margin-top:16px" }, boton));

  return [h("main", {},
    h("a", { class: "boton", href: "#/ingresar" }, "← Volver"),
    h("h1", {}, "Crear cuenta"),
    h("p", { class: "sutil" }, "Usa tus datos reales: el NIT o la cédula identifica tu negocio."),
    formulario)];
}

function vistaOlvide() {
  const nota = h("div", { class: "oculto", role: "status" });
  const correo = h("input", { id: "correo", type: "email", autocomplete: "email", required: true });
  const boton = h("button", { class: "principal", type: "submit" }, "Enviar enlace");
  return [h("main", {},
    h("a", { class: "boton", href: "#/ingresar" }, "← Volver"),
    h("h1", {}, "Olvidé mi contraseña"),
    h("form", {
      onsubmit: async (ev) => {
        ev.preventDefault();
        boton.disabled = true;
        try {
          await pedir("/auth/v1/recover", { metodo: "POST", conSesion: false, cuerpo: { email: correo.value.trim() } });
          nota.className = "exito";
          nota.textContent = "Si ese correo tiene cuenta, te llegará un enlace para cambiar la contraseña. Revisa también la carpeta de spam.";
        } catch (e) {
          nota.className = "error";
          nota.textContent = mensajeDe(e);
        }
        boton.disabled = false;
      },
    }, h("label", { for: "correo" }, "Correo de tu cuenta"), correo, nota, h("div", { style: "margin-top:16px" }, boton)))];
}

/* ---------- Vender (carrito) ---------- */

function cambiarCarrito(id, cantidad) {
  const p = estado.productos.find((x) => x.id === id);
  if (!p) return;
  const tope = Math.min(1000, p.stock === null || p.stock === undefined ? 1000 : p.stock);
  const nueva = Math.max(0, Math.min(tope, cantidad));
  if (cantidad > tope) avisar(p.stock !== null && p.stock !== undefined ? "Solo quedan " + p.stock + " de " + p.name + "." : "Máximo 1.000 por producto.");
  if (nueva === 0) estado.carrito.delete(id); else estado.carrito.set(id, nueva);
  estado.llave = null; // el carrito cambió: es otra venta
  guardarCarrito();
}

function totalCarrito() {
  let total = 0, unidades = 0;
  for (const [id, q] of estado.carrito) {
    const p = estado.productos.find((x) => x.id === id);
    if (p) { total += p.price * q; unidades += q; }
  }
  return { total, unidades };
}

function vistaVender() {
  const buscador = h("input", { type: "search", placeholder: "Busca por nombre o código", "aria-label": "Buscar producto", enterkeyhint: "search", autocomplete: "off" });
  const lista = h("ul", { class: "lista", "aria-label": "Productos" });
  const panel = h("section", { class: "cobro", "aria-label": "Cobro" });
  const mensaje = h("div", { role: "alert" });

  function pintarLista() {
    const q = sinTildes(buscador.value.trim());
    let activos = estado.productos.filter((p) => p.active);
    if (q) activos = activos.filter((p) => sinTildes(p.name).includes(q) || sinTildes(p.code).includes(q));
    else activos = [...activos].sort((a, b) => (b.favorite - a.favorite) || ((estado.carrito.has(b.id) ? 1 : 0) - (estado.carrito.has(a.id) ? 1 : 0)) || a.name.localeCompare(b.name, "es"));
    if (!estado.productos.some((p) => p.active)) {
      lista.replaceChildren(h("li", { class: "vacio" }, "Aún no tienes productos activos. ", h("a", { href: "#/productos/nuevo" }, "Crea el primero")));
      return;
    }
    if (!activos.length) { lista.replaceChildren(h("li", { class: "vacio" }, "Ningún producto coincide con «" + buscador.value + "».")); return; }
    lista.replaceChildren(...activos.slice(0, 60).map((p) => {
      const q2 = estado.carrito.get(p.id) || 0;
      const quedan = p.stock === null || p.stock === undefined ? "" : " · quedan " + p.stock;
      const agotado = p.stock !== null && p.stock !== undefined && p.stock <= 0;
      return h("li", {},
        h("div", { class: "texto" },
          h("div", { class: "nombre" }, (p.favorite ? "★ " : "") + p.name),
          h("div", { class: "detalle" }, pesos(p.price) + quedan + (p.code ? " · " + p.code : ""))),
        q2 ? h("div", { class: "cantidad" },
          h("button", { class: "redondo", "aria-label": "Quitar uno de " + p.name, onclick: () => { cambiarCarrito(p.id, q2 - 1); pintarTodo(); } }, "−"),
          h("span", { "aria-label": q2 + " en el carrito" }, q2),
          h("button", { class: "redondo", "aria-label": "Agregar uno de " + p.name, disabled: agotado || (p.stock != null && q2 >= p.stock), onclick: () => { cambiarCarrito(p.id, q2 + 1); pintarTodo(); } }, "+"))
          : h("button", { class: "redondo", "aria-label": "Agregar " + p.name, disabled: agotado, onclick: () => { cambiarCarrito(p.id, 1); pintarTodo(); } }, agotado ? "0" : "+"));
    }));
  }

  function pintarPanel() {
    const { total, unidades } = totalCarrito();
    const recibido = leerPesos(estado.recibido);
    const efectivo = estado.pago === "efectivo";
    const falta = efectivo && recibido !== null && recibido > 0 && recibido < total;
    const inputRecibido = h("input", {
      inputmode: "numeric", placeholder: "Recibido (opcional)", "aria-label": "Efectivo recibido", value: estado.recibido,
      oninput: (ev) => { estado.recibido = ev.target.value; pintarCambio(); },
    });
    const cambio = h("p", { class: "cambio", "aria-live": "polite" });
    const boton = h("button", { class: "principal", disabled: !unidades || estado.cobrando, onclick: cobrar },
      estado.cobrando ? "Cobrando…" : "Cobrar " + pesos(total));
    function pintarCambio() {
      const r = leerPesos(estado.recibido);
      if (!efectivo || r === null || r === 0) cambio.textContent = "";
      else if (r < total) { cambio.textContent = "Faltan " + pesos(total - r); cambio.style.color = "var(--rojo)"; }
      else { cambio.textContent = "Cambio: " + pesos(r - total); cambio.style.color = ""; }
      boton.disabled = !unidades || estado.cobrando || (r !== null && r > 0 && r < total);
    }
    panel.replaceChildren(
      h("div", { class: "total" },
        h("span", {}, unidades ? unidades + (unidades === 1 ? " producto" : " productos") : "Carrito vacío",
          unidades ? h("button", { class: "enlace", style: "margin-left:10px", onclick: vaciar }, "Vaciar") : ""),
        h("span", { class: "n" }, pesos(total))),
      h("div", { class: "medios", role: "group", "aria-label": "Medio de pago" },
        h("button", { "aria-pressed": String(efectivo), onclick: () => { estado.pago = "efectivo"; estado.llave = null; guardarCarrito(); pintarPanel(); } }, "Efectivo"),
        h("button", { "aria-pressed": String(!efectivo), onclick: () => { estado.pago = "nequi"; estado.llave = null; guardarCarrito(); pintarPanel(); } }, "Nequi")),
      efectivo ? inputRecibido : h("p", { class: "sutil" }, "Revisa en tu Nequi que el pago llegó antes de cobrar."),
      cambio,
      boton);
    pintarCambio();
    if (falta) boton.disabled = true;
  }

  function pintarTodo() { pintarLista(); pintarPanel(); pintarPestanaCarrito(); }

  async function vaciar() {
    if (!(await confirmar("¿Vaciar el carrito?", "Vaciar"))) return;
    estado.carrito.clear(); estado.recibido = ""; estado.llave = null; guardarCarrito(); pintarTodo();
  }

  async function cobrar() {
    const { total } = totalCarrito();
    if (!estado.carrito.size || estado.cobrando) return;
    const recibido = estado.pago === "efectivo" ? leerPesos(estado.recibido) : null;
    if (recibido !== null && recibido > 0 && recibido < total) { mensaje.className = "error"; mensaje.textContent = "El efectivo recibido es menor que el total."; return; }
    estado.llave = estado.llave || nuevaLlave();
    estado.cobrando = true; mensaje.className = ""; mensaje.textContent = ""; pintarPanel();
    try {
      await rest("rpc/registrar_venta_carrito", {
        metodo: "POST",
        cuerpo: {
          p_items: [...estado.carrito].map(([product_id, qty]) => ({ product_id, qty })),
          p_payment: estado.pago,
          p_received: recibido && recibido > 0 ? recibido : null,
          p_key: estado.llave,
        },
      });
      const cambio = recibido && recibido > total ? " · Cambio " + pesos(recibido - total) : "";
      avisar("Venta registrada por " + pesos(total) + cambio);
      estado.carrito.clear(); estado.recibido = ""; estado.llave = null; guardarCarrito();
      await Promise.all([cargarProductos(), cargarTurno()]).catch(() => {});
    } catch (e) {
      mensaje.className = "error";
      mensaje.textContent = e.red
        ? "No hubo respuesta. Toca Cobrar de nuevo: si la venta ya quedó, no se cobra dos veces."
        : mensajeDe(e);
      if (!e.red) { estado.llave = null; await cargarProductos().catch(() => {}); }
    } finally {
      estado.cobrando = false;
      pintarTodo();
    }
  }

  buscador.addEventListener("input", pintarLista);
  buscador.addEventListener("keydown", (ev) => {
    if (ev.key !== "Enter") return;
    ev.preventDefault();
    const q = sinTildes(buscador.value.trim());
    if (!q) return;
    const activos = estado.productos.filter((p) => p.active);
    const exacto = activos.find((p) => p.code && sinTildes(p.code) === q)
      || (activos.filter((p) => sinTildes(p.name).includes(q) || sinTildes(p.code).includes(q)).length === 1
        ? activos.find((p) => sinTildes(p.name).includes(q) || sinTildes(p.code).includes(q)) : null);
    if (exacto) { cambiarCarrito(exacto.id, (estado.carrito.get(exacto.id) || 0) + 1); buscador.value = ""; pintarTodo(); }
  });

  pintarLista(); pintarPanel();
  return armazon("#/vender",
    h("h1", {}, "Vender"),
    estado.turno ? null : h("div", { class: "alerta" }, "No hay turno abierto. ", h("a", { href: "#/caja" }, "Ábrelo en Caja"), " para poder cobrar."),
    buscador, lista, mensaje, panel);
}

function pintarPestanaCarrito() {
  const nav = document.querySelector("nav.pestanas");
  if (!nav) return;
  const nuevo = armazon(location.hash || "#/vender")[2];
  nav.replaceWith(nuevo);
}

/* ---------- Productos ---------- */

function vistaProductos() {
  const buscador = h("input", { type: "search", placeholder: "Buscar producto", "aria-label": "Buscar producto" });
  const lista = h("ul", { class: "lista" });
  const pintarLista = () => {
    const q = sinTildes(buscador.value.trim());
    const filas = estado.productos.filter((p) => !q || sinTildes(p.name).includes(q) || sinTildes(p.code).includes(q));
    if (!estado.productos.length) { lista.replaceChildren(h("li", { class: "vacio" }, "Aún no tienes productos.")); return; }
    lista.replaceChildren(...filas.map((p) => h("li", {
      class: "tocable" + (p.active ? "" : " inactivo"), tabindex: "0", role: "button",
      "aria-label": "Editar " + p.name,
      onclick: () => { location.hash = "#/productos/" + p.id; },
      onkeydown: (ev) => { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); location.hash = "#/productos/" + p.id; } },
    },
    h("div", { class: "texto" },
      h("div", { class: "nombre" }, (p.favorite ? "★ " : "") + p.name),
      h("div", { class: "detalle" }, pesos(p.price) + (p.stock === null ? " · sin control de existencias" : " · quedan " + p.stock) + (p.code ? " · " + p.code : ""))),
    p.active ? null : h("span", { class: "etiqueta gris" }, "Inactivo"),
    h("span", { "aria-hidden": "true", class: "sutil" }, "›"))));
  };
  buscador.addEventListener("input", pintarLista);
  pintarLista();
  const inactivos = estado.productos.filter((p) => !p.active).length;
  return armazon("#/productos",
    h("div", { class: "fila", style: "align-items:center" },
      h("h1", {}, "Productos"),
      h("a", { class: "boton", href: "#/productos/nuevo", style: "flex:0 0 auto" }, "+ Nuevo")),
    h("p", { class: "sutil" }, estado.productos.length + " productos" + (inactivos ? " · " + inactivos + " inactivos (no salen al vender)" : "") + ". Toca uno para editarlo."),
    buscador, lista);
}

function vistaProducto(id) {
  const nuevo = id === "nuevo";
  const p = nuevo ? { name: "", code: "", price: "", cost: "", stock: "", favorite: false, active: true }
    : estado.productos.find((x) => x.id === id);
  if (!p) return armazon("#/productos", h("p", { class: "vacio" }, "Ese producto no existe."), h("a", { class: "boton", href: "#/productos" }, "← Volver"));
  const error = h("div", { class: "error oculto", role: "alert" });
  const entrada = (idc, texto, valor, attrs = {}) => [h("label", { for: idc }, texto), h("input", { id: idc, value: valor ?? "", ...attrs })];
  const fmt = (n) => (n === null || n === undefined || n === "" ? "" : Number(n).toLocaleString("es-CO"));
  const favorito = h("input", { type: "checkbox", id: "favorito", checked: p.favorite });
  const activo = h("input", { type: "checkbox", id: "activo", checked: p.active });
  const boton = h("button", { class: "principal", type: "submit" }, nuevo ? "Crear producto" : "Guardar cambios");
  const val = (k) => document.getElementById(k).value.trim();

  const formulario = h("form", {
    onsubmit: async (ev) => {
      ev.preventDefault();
      error.classList.add("oculto");
      const mostrar = (t) => { error.textContent = t; error.classList.remove("oculto"); };
      const nombre = val("nombre");
      const precio = leerPesos(val("precio"));
      const costo = leerPesos(val("costo"));
      const existencias = val("existencias") === "" ? null : Number(soloDigitos(val("existencias")));
      if (!nombre) return mostrar("Escribe el nombre del producto.");
      if (precio === null) return mostrar("Escribe el precio de venta.");
      if (costo !== null && costo > precio) {
        if (!(await confirmar("El costo (" + pesos(costo) + ") es mayor que el precio (" + pesos(precio) + "). ¿Guardar así?", "Guardar"))) return;
      }
      const fila = { name: nombre, code: val("codigo") || null, price: precio, cost: costo, stock: existencias, favorite: favorito.checked, active: activo.checked };
      boton.disabled = true;
      try {
        if (nuevo) await rest("product", { metodo: "POST", cuerpo: fila, encabezados: { Prefer: "return=minimal" } });
        else await rest("product?id=eq." + encodeURIComponent(p.id), { metodo: "PATCH", cuerpo: fila, encabezados: { Prefer: "return=minimal" } });
        await cargarProductos();
        avisar(nuevo ? "Producto creado." : "Cambios guardados.");
        location.hash = "#/productos";
      } catch (e) {
        mostrar(e.codigo === "23505" ? "Ya tienes otro producto con ese código." : mensajeDe(e));
        boton.disabled = false;
      }
    },
  },
  ...entrada("nombre", "Nombre", p.name, { required: true, maxlength: "120" }),
  ...entrada("codigo", "Código (opcional)", p.code, { maxlength: "60", autocomplete: "off" }),
  h("div", { class: "fila" },
    h("div", {}, ...entrada("precio", "Precio de venta", fmt(p.price), { inputmode: "numeric", required: true })),
    h("div", {}, ...entrada("costo", "Costo (opcional)", fmt(p.cost), { inputmode: "numeric" }))),
  ...entrada("existencias", "Existencias", p.stock ?? "", { inputmode: "numeric" }),
  h("p", { class: "ayuda" }, "Déjalo vacío si no quieres llevar el control de existencias de este producto."),
  h("label", { class: "interruptor", for: "activo" }, h("span", {}, "Activo (sale para vender)"), activo),
  h("label", { class: "interruptor", for: "favorito" }, h("span", {}, "Favorito (sale de primero)"), favorito),
  error,
  h("div", { style: "margin-top:16px" }, boton));

  return armazon("#/productos",
    h("a", { class: "boton", href: "#/productos" }, "← Productos"),
    h("h1", {}, nuevo ? "Nuevo producto" : "Editar producto"),
    formulario);
}

/* ---------- Caja (turnos y gastos) ---------- */

async function vistaCaja() {
  await cargarTurno();
  const t = estado.turno;
  const contenido = [h("h1", {}, "Caja")];

  if (!t) {
    const error = h("div", { class: "error oculto", role: "alert" });
    const base = h("input", { id: "base", inputmode: "numeric", placeholder: "Ej: 50.000" });
    const boton = h("button", { class: "principal", type: "submit" }, "Abrir turno");
    contenido.push(h("form", {
      class: "tarjeta",
      onsubmit: async (ev) => {
        ev.preventDefault();
        error.classList.add("oculto");
        const valor = leerPesos(base.value) ?? 0;
        if (!(await confirmar("¿Abrir el turno con " + pesos(valor) + " de base en efectivo?", "Abrir turno"))) return;
        boton.disabled = true;
        try {
          await rest("shift", { metodo: "POST", cuerpo: { opening_cash: valor }, encabezados: { Prefer: "return=minimal" } });
          avisar("Turno abierto con " + pesos(valor) + " de base.");
          pintar();
        } catch (e) {
          error.textContent = e.codigo === "23505" ? "Ya hay un turno abierto." : mensajeDe(e);
          error.classList.remove("oculto");
          boton.disabled = false;
          if (e.codigo === "23505") pintar();
        }
      },
    },
    h("h2", { style: "margin-top:0" }, "Abrir turno"),
    h("label", { for: "base" }, "Efectivo inicial en la caja (base)"), base,
    h("p", { class: "ayuda" }, "Cuenta los billetes y monedas con que empiezas. Puedes escribir 50000 o 50.000."),
    error, h("div", { style: "margin-top:12px" }, boton)));
  } else {
    const ventas = await rest("sale?select=id,created_at,total,cash,nequi,received,change_given,items&shift_id=eq." + t.shift_id + "&order=created_at.desc&limit=200") || [];
    const gastos = await rest("expense?select=id,concept,amount,payment,created_at&shift_id=eq." + t.shift_id + "&order=created_at.desc&limit=200") || [];
    contenido.push(h("section", { class: "tarjeta" },
      h("h2", { style: "margin-top:0" }, "Turno abierto · desde las " + hora(t.opened_at)),
      h("div", { class: "renglon" }, h("span", {}, "Base"), h("b", {}, pesos(t.opening_cash))),
      h("div", { class: "renglon" }, h("span", {}, "Ventas en efectivo"), h("b", {}, pesos(t.cash_sales))),
      h("div", { class: "renglon" }, h("span", {}, "Ventas por Nequi"), h("b", {}, pesos(t.nequi_sales))),
      h("div", { class: "renglon" }, h("span", {}, "Gastos en efectivo"), h("b", {}, "− " + pesos(t.cash_expenses))),
      h("div", { class: "renglon" }, h("span", {}, h("b", {}, "Efectivo que debe haber")), h("b", {}, pesos(t.expected_cash))),
      h("p", { class: "sutil" }, t.sales_count + (Number(t.sales_count) === 1 ? " venta" : " ventas") + " en este turno.")));

    // Gasto
    const errorG = h("div", { class: "error oculto", role: "alert" });
    const concepto = h("input", { id: "concepto", maxlength: "120", placeholder: "Ej: hielo, bolsas, transporte" });
    const valorG = h("input", { id: "valorg", inputmode: "numeric", placeholder: "Ej: 8.000" });
    const medioG = h("select", { id: "mediog" }, h("option", { value: "efectivo" }, "Efectivo de la caja"), h("option", { value: "nequi" }, "Nequi"));
    let llaveGasto = nuevaLlave();
    const botonG = h("button", { type: "submit" }, "Anotar gasto");
    contenido.push(h("details", { class: "tarjeta" },
      h("summary", { style: "font-weight:700;cursor:pointer" }, "Anotar un gasto"),
      h("form", {
        onsubmit: async (ev) => {
          ev.preventDefault();
          errorG.classList.add("oculto");
          const monto = leerPesos(valorG.value);
          if (!concepto.value.trim()) { errorG.textContent = "Escribe en qué se gastó."; errorG.classList.remove("oculto"); return; }
          if (!monto) { errorG.textContent = "Escribe el valor del gasto."; errorG.classList.remove("oculto"); return; }
          botonG.disabled = true;
          try {
            await rest("expense", { metodo: "POST", cuerpo: { concept: concepto.value.trim(), amount: monto, payment: medioG.value, idempotency_key: llaveGasto }, encabezados: { Prefer: "return=minimal" } });
            llaveGasto = nuevaLlave();
            avisar("Gasto anotado: " + pesos(monto));
            pintar();
          } catch (e) {
            if (e.codigo === "23505") { llaveGasto = nuevaLlave(); avisar("Ese gasto ya había quedado anotado."); pintar(); return; }
            errorG.textContent = e.red ? "No hubo respuesta. Toca «Anotar gasto» de nuevo: no se anota dos veces." : mensajeDe(e);
            errorG.classList.remove("oculto");
            botonG.disabled = false;
          }
        },
      },
      h("label", { for: "concepto" }, "Concepto"), concepto,
      h("div", { class: "fila" }, h("div", {}, h("label", { for: "valorg" }, "Valor"), valorG), h("div", {}, h("label", { for: "mediog" }, "Pagado con"), medioG)),
      errorG, h("div", { style: "margin-top:12px" }, botonG))));

    // Cierre
    const errorC = h("div", { class: "error oculto", role: "alert" });
    const contado = h("input", { id: "contado", inputmode: "numeric", placeholder: "Ej: " + Number(t.expected_cash).toLocaleString("es-CO") });
    const diferencia = h("p", { class: "sutil", "aria-live": "polite" });
    contado.addEventListener("input", () => {
      const c = leerPesos(contado.value);
      if (c === null) { diferencia.textContent = ""; return; }
      const d = c - Number(t.expected_cash);
      diferencia.textContent = d === 0 ? "Cuadra exacto." : d > 0 ? "Sobran " + pesos(d) + "." : "Faltan " + pesos(-d) + ".";
      diferencia.style.color = d === 0 ? "var(--verde)" : "var(--rojo)";
    });
    const botonC = h("button", { class: "principal", type: "submit" }, "Cerrar turno");
    contenido.push(h("form", {
      class: "tarjeta",
      onsubmit: async (ev) => {
        ev.preventDefault();
        errorC.classList.add("oculto");
        const c = leerPesos(contado.value);
        if (c === null) { errorC.textContent = "Cuenta el efectivo de la caja y escríbelo antes de cerrar."; errorC.classList.remove("oculto"); return; }
        const d = c - Number(t.expected_cash);
        const texto = "Contaste " + pesos(c) + ". " + (d === 0 ? "Cuadra exacto." : d > 0 ? "Sobran " + pesos(d) + "." : "Faltan " + pesos(-d) + ".") + " ¿Cerrar el turno? Después no se puede cambiar.";
        if (!(await confirmar(texto, "Cerrar turno"))) return;
        botonC.disabled = true;
        try {
          await rest("shift?id=eq." + t.shift_id, { metodo: "PATCH", cuerpo: { status: "closed", counted_cash: c }, encabezados: { Prefer: "return=minimal" } });
          avisar("Turno cerrado.");
          pintar();
        } catch (e) {
          errorC.textContent = mensajeDe(e); errorC.classList.remove("oculto"); botonC.disabled = false;
        }
      },
    },
    h("h2", { style: "margin-top:0" }, "Cerrar turno"),
    h("label", { for: "contado" }, "Efectivo contado en la caja"), contado, diferencia,
    errorC, h("div", { style: "margin-top:12px" }, botonC)));

    // Movimientos del turno
    contenido.push(h("h2", {}, "Ventas del turno"));
    contenido.push(ventas.length ? h("ul", { class: "lista" }, ventas.map((v) => h("li", {},
      h("div", { class: "texto" },
        h("div", { class: "nombre" }, (v.items || []).map((i) => i.qty + " × " + i.name).join(", ")),
        h("div", { class: "detalle" }, hora(v.created_at) + (v.cash && v.change_given ? " · recibido " + pesos(v.received) + ", cambio " + pesos(v.change_given) : ""))),
      h("span", { class: "etiqueta" + (v.nequi ? "" : " verde") }, v.nequi ? "Nequi" : "Efectivo"),
      h("b", {}, pesos(v.total))))) : h("p", { class: "vacio" }, "Aún no hay ventas en este turno."));
    if (gastos.length) {
      contenido.push(h("h2", {}, "Gastos del turno"));
      contenido.push(h("ul", { class: "lista" }, gastos.map((g) => h("li", {},
        h("div", { class: "texto" }, h("div", { class: "nombre" }, g.concept), h("div", { class: "detalle" }, hora(g.created_at))),
        h("span", { class: "etiqueta gris" }, g.payment === "nequi" ? "Nequi" : "Efectivo"),
        h("b", {}, "− " + pesos(g.amount))))));
    }
  }

  const cerrados = await rest("shift_summary?select=*&status=eq.closed&order=opened_at.desc&limit=10") || [];
  if (cerrados.length) {
    contenido.push(h("h2", {}, "Turnos anteriores"));
    contenido.push(h("ul", { class: "lista" }, cerrados.map((c) => {
      const d = Number(c.counted_cash) - Number(c.expected_cash);
      return h("li", {},
        h("div", { class: "texto" },
          h("div", { class: "nombre" }, fechaCorta(c.opened_at) + ", " + hora(c.opened_at) + " a " + (c.closed_at ? hora(c.closed_at) : "")),
          h("div", { class: "detalle" }, "Esperado " + pesos(c.expected_cash) + " · contado " + pesos(c.counted_cash) + " · " + c.sales_count + " ventas")),
        h("span", { class: "etiqueta" + (d === 0 ? " verde" : "") }, d === 0 ? "Cuadró" : d > 0 ? "Sobró " + pesos(d) : "Faltó " + pesos(-d)));
    })));
  }
  return armazon("#/caja", ...contenido);
}

/* ---------- Mi día ---------- */

async function vistaDia() {
  const hoy = hoyColombia();
  const [resumenes, ventas] = await Promise.all([
    rest("today_summary?select=*"),
    rest("sale?select=items,total&local_day=eq." + hoy + "&limit=5000"),
  ]);
  const r = (resumenes && resumenes[0]) || { sales_total: 0, cash_total: 0, nequi_total: 0, expenses_total: 0, net_total: 0, sales_count: 0 };
  const costos = new Map(estado.productos.map((p) => [p.id, p.cost]));
  let costoVendido = 0, sinCosto = 0;
  const porProducto = new Map();
  for (const v of ventas || []) {
    for (const i of v.items || []) {
      const c = costos.get(i.product_id);
      if (c === null || c === undefined) sinCosto += i.qty * i.price; else costoVendido += i.qty * c;
      const a = porProducto.get(i.name) || { qty: 0, total: 0 };
      a.qty += i.qty; a.total += i.qty * i.price; porProducto.set(i.name, a);
    }
  }
  const ventasConCosto = Number(r.sales_total) - sinCosto;
  const ganancia = ventasConCosto - costoVendido;
  const top = [...porProducto].sort((a, b) => b[1].total - a[1].total).slice(0, 5);
  const fechaTexto = new Date().toLocaleDateString("es-CO", { timeZone: ZONA, weekday: "long", day: "numeric", month: "long" });

  return armazon("#/dia",
    h("h1", {}, "Mi día"),
    h("p", { class: "sutil" }, fechaTexto),
    h("div", { class: "cifras" },
      h("div", { class: "cifra grande" }, h("div", { class: "t" }, "Vendiste hoy"), h("div", { class: "n" }, pesos(r.sales_total))),
      h("div", { class: "cifra" }, h("div", { class: "t" }, "Ventas"), h("div", { class: "n" }, r.sales_count)),
      h("div", { class: "cifra" }, h("div", { class: "t" }, "Gastos"), h("div", { class: "n" }, pesos(r.expenses_total))),
      h("div", { class: "cifra" }, h("div", { class: "t" }, "En efectivo"), h("div", { class: "n" }, pesos(r.cash_total))),
      h("div", { class: "cifra" }, h("div", { class: "t" }, "Por Nequi"), h("div", { class: "n" }, pesos(r.nequi_total)))),
    h("section", { class: "tarjeta" },
      h("div", { class: "renglon" }, h("span", {}, "Ventas menos gastos"), h("b", {}, pesos(r.net_total))),
      h("div", { class: "renglon" }, h("span", {}, "Ganancia de lo vendido (precio − costo)"), h("b", {}, pesos(ganancia))),
      h("div", { class: "renglon" }, h("span", {}, h("b", {}, "Ganancia después de gastos")), h("b", {}, pesos(ganancia - Number(r.expenses_total)))),
      h("p", { class: "ayuda" }, "La ganancia usa el costo que tiene hoy cada producto." +
        (sinCosto ? " Hay " + pesos(sinCosto) + " en ventas de productos sin costo anotado: no entran en la ganancia. Anota su costo en Productos." : ""))),
    top.length ? [h("h2", {}, "Lo más vendido hoy"),
      h("ul", { class: "lista" }, top.map(([nombre, a]) => h("li", {},
        h("div", { class: "texto" }, h("div", { class: "nombre" }, nombre), h("div", { class: "detalle" }, a.qty + " unidades")),
        h("b", {}, pesos(a.total)))))] : h("p", { class: "vacio" }, "Aún no hay ventas hoy."));
}

/* ---------- Enrutador ---------- */

async function iniciarDatos() {
  leerCarrito();
  await Promise.all([cargarPerfil(), cargarProductos(), cargarTurno()]);
}

let pintando = 0;
async function pintar() {
  const turno = ++pintando;
  const app = document.getElementById("app");
  const ruta = location.hash || "#/vender";
  const publica = ["#/ingresar", "#/crear", "#/olvide"].includes(ruta);
  if (!estado.sesion && !publica) { location.hash = "#/ingresar"; return; }
  if (estado.sesion && publica) { location.hash = "#/vender"; return; }
  let vista;
  try {
    if (ruta === "#/ingresar") vista = vistaIngresar();
    else if (ruta === "#/crear") vista = vistaCrear();
    else if (ruta === "#/olvide") vista = vistaOlvide();
    else if (ruta === "#/productos") { await cargarProductos(); vista = vistaProductos(); }
    else if (ruta.startsWith("#/productos/")) vista = vistaProducto(decodeURIComponent(ruta.slice(12)));
    else if (ruta === "#/caja") vista = await vistaCaja();
    else if (ruta === "#/dia") { await cargarProductos(); vista = await vistaDia(); }
    else { if (ruta !== "#/vender") { location.hash = "#/vender"; return; } await cargarTurno().catch(() => {}); vista = vistaVender(); }
  } catch (e) {
    if (!estado.sesion) return;
    vista = armazon(ruta, h("div", { class: "error", role: "alert" }, mensajeDe(e)), h("button", { onclick: pintar }, "Reintentar"));
  }
  if (turno !== pintando) return; // llegó otra navegación mientras cargaba
  app.replaceChildren(...[vista].flat());
  const primero = app.querySelector("main input:not([type=checkbox])");
  if (primero && matchMedia("(pointer:fine)").matches && ruta !== "#/caja") primero.focus();
  window.scrollTo(0, 0);
}

window.addEventListener("hashchange", pintar);

(async function arrancar() {
  try {
    const guardada = JSON.parse(localStorage.getItem(LLAVE_SESION) || "null");
    if (guardada && guardada.refresh_token) {
      estado.sesion = guardada;
      await iniciarDatos();
    }
  } catch (e) {
    if (!e.red) cerrarSesionLocal(estado.sesion ? "Tu sesión se cerró. Ingresa de nuevo." : "");
    else estado.mensajeIngreso = mensajeDe(e);
  }
  pintar();
})();
