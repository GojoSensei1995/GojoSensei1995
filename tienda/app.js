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
  generacion: 0,     // sube al salir: una respuesta de la sesión anterior se descarta
  perfil: null,      // { display_name, shop_name }
  productos: [],
  turno: null,       // fila de shift_summary del turno abierto, o null
  carrito: new Map(),// product_id -> cantidad
  pago: "efectivo",
  recibido: "",
  // Cobro enviado y sin resultado claro: { llave, items, pago, recibido, total }. Mientras exista,
  // el carrito no se puede cambiar y «Cobrar» reenvía exactamente lo mismo con la misma llave.
  pendiente: null,
  cobrando: false,
  mensajeIngreso: "",
  recuperacion: null, // sesión que llega con el enlace de «Olvidé mi contraseña»
  datosListos: false, // ya se cargaron perfil, productos y turno de esta sesión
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
// Pesos enteros: «50000», «50.000», «$ 50.000». Vacío = null. Cualquier otra cosa (negativos,
// centavos «50.000,00», letras) = NaN, para avisar en vez de cambiar el valor sin decir nada.
function leerPesos(t) {
  const s = String(t ?? "").trim().replace(/^\$\s*/, "");
  if (s === "") return null;
  if (/^\d{1,3}(\.\d{3})+$/.test(s) || /^\d{1,12}$/.test(s)) return Number(s.replace(/\./g, ""));
  return NaN;
}
const esNumero = (n) => typeof n === "number" && Number.isFinite(n);
const sinTildes = (t) => String(t || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const hoyColombia = () => new Intl.DateTimeFormat("en-CA", { timeZone: ZONA }).format(new Date());
const hora = (iso) => new Date(iso).toLocaleTimeString("es-CO", { timeZone: ZONA, hour: "numeric", minute: "2-digit" });
const fechaCorta = (iso) => new Date(iso).toLocaleDateString("es-CO", { timeZone: ZONA, day: "numeric", month: "short" });
const nuevaLlave = () => (crypto.randomUUID ? crypto.randomUUID()
  : Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join(""));

let temporizadorAviso = null;
function avisar(texto, ms = 4000) {
  const el = document.getElementById("aviso");
  el.textContent = texto;
  el.hidden = false;
  clearTimeout(temporizadorAviso);
  temporizadorAviso = setTimeout(() => { el.hidden = true; }, ms);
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

// ¿El servidor rechazó la petición antes de hacer algo? Solo un 4xx definitivo lo asegura. Sin
// respuesta, con 408/429, con 5xx o con una respuesta ilegible, pudo haber quedado hecho.
const rechazoSeguro = (e) => e instanceof ErrorApi && !e.red
  && e.estadoHttp >= 400 && e.estadoHttp < 500 && e.estadoHttp !== 408 && e.estadoHttp !== 429;

const MENSAJES = {
  weak_password: "La contraseña debe tener al menos 8 caracteres, con mayúscula, minúscula, número y símbolo.",
  email_address_invalid: "Ese correo no es válido. Revisa que esté bien escrito.",
  validation_failed: "Revisa el correo y la contraseña.",
  user_already_exists: "Ya hay una cuenta con ese correo. Ingresa o usa «Olvidé mi contraseña».",
  email_exists: "Ya hay una cuenta con ese correo. Ingresa o usa «Olvidé mi contraseña».",
  email_not_confirmed: "Confirma tu correo: te enviamos un enlace. Revisa también la carpeta de spam.",
  invalid_credentials: "Correo o contraseña incorrectos.",
  same_password: "La contraseña nueva debe ser distinta de la anterior.",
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

async function pedir(ruta, { metodo = "GET", cuerpo, conSesion = true, encabezados = {}, token } = {}) {
  if (conSesion && !token) await asegurarSesion();
  const control = new AbortController();
  const reloj = setTimeout(() => control.abort(), ESPERA_MS);
  let r, texto;
  try {
    r = await fetch(SUPABASE_URL + ruta, {
      method: metodo,
      signal: control.signal,
      headers: {
        apikey: SUPABASE_KEY,
        "Content-Type": "application/json",
        ...(token ? { Authorization: "Bearer " + token }
          : conSesion && estado.sesion ? { Authorization: "Bearer " + estado.sesion.access_token } : {}),
        ...encabezados,
      },
      body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
    });
    texto = await r.text(); // el cuerpo también cuenta en el plazo y en los cortes de red
  } catch (e) {
    throw new ErrorApi(e.name === "AbortError"
      ? "No hubo respuesta. Revisa tu conexión e inténtalo de nuevo."
      : "Sin conexión. Revisa el internet e inténtalo de nuevo.", "red", 0, true);
  } finally {
    clearTimeout(reloj);
  }
  let datos = null, legible = true;
  try { datos = texto ? JSON.parse(texto) : null; } catch { datos = texto; legible = false; }
  if (r.ok) {
    if (!legible) throw new ErrorApi("La respuesta llegó incompleta. Inténtalo de nuevo.", "ilegible", r.status, true);
    return datos;
  }

  const codigo = (datos && (datos.error_code || (typeof datos.code === "string" ? datos.code : null))) || String(r.status);
  if (r.status === 401 && conSesion && !token) {
    cerrarSesionLocal("Tu sesión se cerró. Ingresa de nuevo.");
    throw new ErrorApi("Tu sesión se cerró. Ingresa de nuevo.", codigo, 401);
  }
  if (MENSAJES[codigo]) throw new ErrorApi(MENSAJES[codigo], codigo, r.status);
  const original = datos && (datos.message || datos.msg || datos.error_description || datos.error);
  if (codigo === "P0001" && original) throw new ErrorApi(original, codigo, r.status); // mensajes de la base, ya en español
  if (codigo === "23505") throw new ErrorApi("Eso ya existe.", codigo, r.status);
  if (codigo === "23514") throw new ErrorApi("Algún valor no es válido. Revisa los números.", codigo, r.status);
  if (r.status >= 500) throw new ErrorApi("El servidor no respondió bien (" + r.status + "). Inténtalo de nuevo.", codigo, r.status);
  throw new ErrorApi("No se pudo completar (" + codigo + "). Inténtalo de nuevo.", codigo, r.status);
}

const rest = (ruta, opciones) => pedir("/rest/v1/" + ruta, opciones);

// Trae todas las filas, de a 1.000 (el tope de filas por respuesta de Supabase).
async function todas(ruta) {
  const filas = [];
  for (let desde = 0; ; desde += 1000) {
    const parte = await rest(ruta, { encabezados: { Range: desde + "-" + (desde + 999), "Range-Unit": "items" } }) || [];
    filas.push(...parte);
    if (parte.length < 1000) return filas;
  }
}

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
  const gen = estado.generacion;
  renovando = renovando || pedir("/auth/v1/token?grant_type=refresh_token", {
    metodo: "POST", conSesion: false, cuerpo: { refresh_token: s.refresh_token },
  }).then((datos) => { if (gen === estado.generacion) guardarSesion(datos); }).catch((e) => {
    // Solo un rechazo de la sesión (400/401/403) la cierra; una falla pasajera la deja para reintentar.
    if (gen === estado.generacion && [400, 401, 403].includes(e.estadoHttp)) cerrarSesionLocal("Tu sesión se cerró. Ingresa de nuevo.");
    throw e;
  }).finally(() => { renovando = null; });
  await renovando;
}

function cerrarSesionLocal(mensaje = "") {
  estado.generacion++;
  estado.sesion = null;
  estado.perfil = null;
  estado.productos = [];
  estado.turno = null;
  estado.carrito = new Map();
  estado.pendiente = null;
  estado.recibido = "";
  estado.datosListos = false;
  localStorage.removeItem(LLAVE_SESION);
  estado.mensajeIngreso = mensaje;
  if (!location.hash.startsWith("#/ingresar")) location.hash = "#/ingresar";
  else pintar();
}

/* ---------- Datos ---------- */

// Cada carga descarta su resultado si mientras tanto se salió de la cuenta.
async function cargarProductos() {
  const gen = estado.generacion;
  const filas = await todas("product?select=id,name,code,price,cost,stock,active,favorite&order=name.asc,id.asc");
  if (gen !== estado.generacion) return;
  estado.productos = filas;
  if (estado.pendiente) return; // el cobro pendiente se resuelve tal como se envió
  // Lo que ya no existe o quedó inactivo sale del carrito.
  for (const id of [...estado.carrito.keys()]) {
    const p = estado.productos.find((x) => x.id === id);
    if (!p || !p.active) estado.carrito.delete(id);
  }
  guardarCarrito();
}

async function cargarTurno() {
  const gen = estado.generacion;
  const filas = await rest("shift_summary?select=*&status=eq.open&limit=1") || [];
  if (gen === estado.generacion) estado.turno = filas[0] || null;
}

async function cargarPerfil() {
  const gen = estado.generacion;
  const filas = await rest("profiles?select=display_name,shop_name&limit=1") || [];
  if (gen === estado.generacion) estado.perfil = filas[0] || {};
}

function llaveCarrito() { return "cattleya.carrito." + (estado.sesion?.user?.id || ""); }
function guardarCarrito() {
  if (!estado.sesion) return;
  localStorage.setItem(llaveCarrito(), JSON.stringify({ items: [...estado.carrito], pago: estado.pago, pendiente: estado.pendiente }));
}
function leerCarrito() {
  try {
    const d = JSON.parse(localStorage.getItem(llaveCarrito()) || "null");
    if (d) {
      estado.carrito = new Map(d.items);
      estado.pago = d.pago === "nequi" ? "nequi" : "efectivo";
      estado.pendiente = d.pendiente && d.pendiente.llave ? d.pendiente : null;
    }
  } catch { estado.carrito = new Map(); estado.pendiente = null; }
}

// ¿Quedó registrada la venta de esa llave? Devuelve la venta o null.
async function ventaDeLlave(llave) {
  const filas = await rest("sale?select=id,total,cash,nequi,received,change_given&idempotency_key=eq." + encodeURIComponent(llave) + "&limit=1") || [];
  return filas[0] || null;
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
  if (estado.pendiente) {
    avisar("Hay un cobro sin confirmar. Resuélvelo en Vender antes de salir.");
    location.hash = "#/vender";
    return;
  }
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
          // El enlace vuelve a esta app si su dirección está en «Redirect URLs» de Supabase Auth.
          const volver = encodeURIComponent(location.origin + location.pathname);
          await pedir("/auth/v1/recover?redirect_to=" + volver, { metodo: "POST", conSesion: false, cuerpo: { email: correo.value.trim() } });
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

// Pantalla a la que llega el enlace del correo de recuperación.
function vistaClaveNueva() {
  const error = h("div", { class: "error oculto", role: "alert" });
  const clave = h("input", { id: "clave", type: "password", autocomplete: "new-password", required: true });
  const reglas = h("ul", { class: "ayuda", style: "margin:6px 0 0;padding-left:18px" });
  const pintarReglas = () => reglas.replaceChildren(...REGLAS_CLAVE.map(([ok, t]) =>
    h("li", { style: ok(clave.value) ? "color:var(--verde)" : "" }, (ok(clave.value) ? "✓ " : "") + t)));
  clave.addEventListener("input", pintarReglas);
  pintarReglas();
  const boton = h("button", { class: "principal", type: "submit" }, "Guardar contraseña");
  return [h("main", {},
    h("h1", {}, "Contraseña nueva"),
    h("form", {
      onsubmit: async (ev) => {
        ev.preventDefault();
        error.classList.add("oculto");
        const fallas = REGLAS_CLAVE.filter(([ok]) => !ok(clave.value)).map(([, t]) => t);
        if (fallas.length) { error.textContent = "A la contraseña le falta: " + fallas.join(", ") + "."; error.classList.remove("oculto"); return; }
        boton.disabled = true;
        try {
          const usuario = await pedir("/auth/v1/user", { metodo: "PUT", token: estado.recuperacion.access_token, cuerpo: { password: clave.value } });
          guardarSesion({ ...estado.recuperacion, user: usuario });
          estado.recuperacion = null;
          await iniciarDatos();
          avisar("Contraseña cambiada.");
          location.hash = "#/vender";
        } catch (e) {
          error.textContent = [401, 403].includes(e.estadoHttp) || e.codigo === "bad_jwt"
            ? "El enlace venció o no es válido. Pide otro en «Olvidé mi contraseña»." : mensajeDe(e);
          error.classList.remove("oculto");
          boton.disabled = false;
        }
      },
    }, h("label", { for: "clave" }, "Escribe tu contraseña nueva"), clave, h("p", { class: "ayuda" }, "Debe tener:"), reglas,
    error, h("div", { style: "margin-top:16px" }, boton)))];
}

/* ---------- Vender (carrito) ---------- */

// Mientras se cobra, o mientras hay un cobro sin resultado claro, el carrito no cambia: así el
// reintento envía exactamente lo mismo con la misma llave y nunca registra la venta dos veces.
const carritoBloqueado = () => estado.cobrando || !!estado.pendiente;

function cambiarCarrito(id, cantidad) {
  if (carritoBloqueado()) return;
  const p = estado.productos.find((x) => x.id === id);
  if (!p) return;
  const tope = Math.min(1000, p.stock === null || p.stock === undefined ? 1000 : p.stock);
  const nueva = Math.max(0, Math.min(tope, cantidad));
  if (cantidad > tope) avisar(p.stock !== null && p.stock !== undefined ? "Solo quedan " + p.stock + " de " + p.name + "." : "Máximo 1.000 por producto.");
  if (nueva === 0) estado.carrito.delete(id); else estado.carrito.set(id, nueva);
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

// La venta quedó: limpia el carrito y muestra lo que de verdad registró la base.
async function ventaHecha(intento, idVenta, venta) {
  if (!venta && idVenta) {
    venta = await rest("sale?select=id,total,cash,nequi,received,change_given&id=eq." + encodeURIComponent(idVenta))
      .then((f) => (f && f[0]) || null).catch(() => null);
  }
  estado.carrito.clear(); estado.recibido = ""; estado.pendiente = null; guardarCarrito();
  const total = venta ? Number(venta.total) : intento.total;
  const cambio = venta ? Number(venta.change_given) : 0;
  const texto = "Venta registrada por " + pesos(total) + (cambio > 0 ? " · Cambio " + pesos(cambio) : "");
  if (venta && total !== intento.total) {
    avisar("Ojo: un precio cambió. " + texto + " (en pantalla decía " + pesos(intento.total) + ").", 12000);
  } else avisar(texto);
  await Promise.all([cargarProductos(), cargarTurno()]).catch(() => {});
}

// Al abrir la app con un cobro pendiente guardado: pregunta a la base si quedó.
async function resolverPendiente() {
  const intento = estado.pendiente;
  if (!intento) return;
  const venta = await ventaDeLlave(intento.llave).catch(() => undefined);
  if (venta) await ventaHecha(intento, venta.id, venta);
}

function vistaVender() {
  const buscador = h("input", { type: "search", placeholder: "Busca por nombre o código", "aria-label": "Buscar producto", enterkeyhint: "search", autocomplete: "off" });
  const lista = h("ul", { class: "lista", "aria-label": "Productos" });
  const panel = h("section", { class: "cobro", "aria-label": "Cobro" });
  const mensaje = h("div", { role: "alert" });

  function pintarLista() {
    const q = sinTildes(buscador.value.trim());
    const bloqueado = carritoBloqueado();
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
          h("button", { class: "redondo", "aria-label": "Quitar uno de " + p.name, disabled: bloqueado, onclick: () => { cambiarCarrito(p.id, q2 - 1); pintarTodo(); } }, "−"),
          h("span", { "aria-label": q2 + " en el carrito" }, q2),
          h("button", { class: "redondo", "aria-label": "Agregar uno de " + p.name, disabled: bloqueado || agotado || (p.stock != null && q2 >= p.stock) || q2 >= 1000, onclick: () => { cambiarCarrito(p.id, q2 + 1); pintarTodo(); } }, "+"))
          : h("button", { class: "redondo", "aria-label": "Agregar " + p.name, disabled: bloqueado || agotado, onclick: () => { cambiarCarrito(p.id, 1); pintarTodo(); } }, agotado ? "0" : "+"));
    }));
  }

  function pintarPanel() {
    const { total, unidades } = totalCarrito();
    const pendiente = estado.pendiente;
    const bloqueado = carritoBloqueado();
    const efectivo = (pendiente ? pendiente.pago : estado.pago) === "efectivo";
    const inputRecibido = h("input", {
      inputmode: "numeric", placeholder: "Recibido (opcional)", "aria-label": "Efectivo recibido",
      value: pendiente ? (pendiente.recibido ? pendiente.recibido.toLocaleString("es-CO") : "") : estado.recibido,
      disabled: bloqueado,
      oninput: (ev) => { estado.recibido = ev.target.value; pintarCambio(); },
    });
    const cambio = h("p", { class: "cambio", "aria-live": "polite" });
    const boton = h("button", { class: "principal", onclick: cobrar },
      estado.cobrando ? "Cobrando…" : pendiente ? "Reintentar cobro de " + pesos(pendiente.total) : "Cobrar " + pesos(total));
    const elegir = (pago) => () => { if (!bloqueado && estado.pago !== pago) { estado.pago = pago; guardarCarrito(); pintarPanel(); } };
    function pintarCambio() {
      const r = pendiente ? pendiente.recibido : leerPesos(estado.recibido);
      const base = pendiente ? pendiente.total : total;
      let invalido = false;
      cambio.style.color = "";
      if (!efectivo || r === null || r === 0) cambio.textContent = "";
      else if (!esNumero(r)) { cambio.textContent = "Escribe el recibido solo con números, por ejemplo 20.000"; cambio.style.color = "var(--rojo)"; invalido = true; }
      else if (r < base) { cambio.textContent = "Faltan " + pesos(base - r); cambio.style.color = "var(--rojo)"; invalido = true; }
      else cambio.textContent = "Cambio: " + pesos(r - base);
      boton.disabled = estado.cobrando || (!pendiente && (!unidades || (efectivo && invalido)));
    }
    panel.replaceChildren(
      pendiente ? h("div", { class: "alerta" },
        "No llegó la confirmación del último cobro. Toca «Reintentar cobro»: si la venta ya quedó, no se cobra dos veces.",
        h("div", {}, h("button", { class: "enlace", disabled: estado.cobrando, onclick: descartar }, "Revisar si quedó y desbloquear el carrito"))) : null,
      h("div", { class: "total" },
        h("span", {}, unidades ? unidades + (unidades === 1 ? " producto" : " productos") : "Carrito vacío",
          unidades && !bloqueado ? h("button", { class: "enlace", style: "margin-left:10px", onclick: vaciar }, "Vaciar") : ""),
        h("span", { class: "n" }, pesos(pendiente ? pendiente.total : total))),
      h("div", { class: "medios", role: "group", "aria-label": "Medio de pago" },
        h("button", { "aria-pressed": String(efectivo), disabled: bloqueado && !efectivo, onclick: elegir("efectivo") }, "Efectivo"),
        h("button", { "aria-pressed": String(!efectivo), disabled: bloqueado && efectivo, onclick: elegir("nequi") }, "Nequi")),
      efectivo ? inputRecibido : h("p", { class: "sutil" }, "Revisa en tu Nequi que el pago llegó antes de cobrar."),
      cambio,
      boton);
    pintarCambio();
  }

  function pintarTodo() { pintarLista(); pintarPanel(); pintarPestanaCarrito(); }

  async function vaciar() {
    if (carritoBloqueado() || !(await confirmar("¿Vaciar el carrito?", "Vaciar"))) return;
    estado.carrito.clear(); estado.recibido = ""; guardarCarrito(); pintarTodo();
  }

  async function descartar() {
    const intento = estado.pendiente;
    if (!intento || estado.cobrando) return;
    estado.cobrando = true; pintarPanel();
    try {
      const venta = await ventaDeLlave(intento.llave);
      if (venta) await ventaHecha(intento, venta.id, venta);
      else {
        estado.pendiente = null; guardarCarrito();
        mensaje.className = "exito"; mensaje.textContent = "Esa venta no había quedado. Ya puedes cambiar el carrito o cobrar de nuevo.";
      }
    } catch (e) {
      mensaje.className = "error"; mensaje.textContent = "No pude revisar: " + mensajeDe(e);
    } finally {
      estado.cobrando = false; pintarTodo();
    }
  }

  async function cobrar() {
    if (estado.cobrando) return;
    let intento = estado.pendiente;
    if (!intento) {
      const { total } = totalCarrito();
      if (!estado.carrito.size) return;
      const recibido = estado.pago === "efectivo" ? leerPesos(estado.recibido) : null;
      if (recibido !== null && (!esNumero(recibido) || (recibido > 0 && recibido < total))) {
        mensaje.className = "error"; mensaje.textContent = "Revisa el efectivo recibido."; return;
      }
      // Se guarda ANTES de enviar: si la página se cierra sin respuesta, al volver se resuelve con la misma llave.
      intento = {
        llave: nuevaLlave(),
        items: [...estado.carrito].map(([product_id, qty]) => ({ product_id, qty })),
        pago: estado.pago,
        recibido: recibido && recibido > 0 ? recibido : null,
        total,
      };
      estado.pendiente = intento; guardarCarrito();
    }
    estado.cobrando = true; mensaje.className = ""; mensaje.textContent = ""; pintarTodo();
    try {
      const idVenta = await rest("rpc/registrar_venta_carrito", {
        metodo: "POST",
        cuerpo: { p_items: intento.items, p_payment: intento.pago, p_received: intento.recibido, p_key: intento.llave },
      });
      await ventaHecha(intento, idVenta, null);
    } catch (e) {
      mensaje.className = "error";
      if (rechazoSeguro(e)) {
        // La base rechazó la venta antes de guardarla: se puede corregir el carrito.
        estado.pendiente = null; guardarCarrito();
        mensaje.textContent = mensajeDe(e);
        await cargarProductos().catch(() => {});
      } else {
        mensaje.textContent = mensajeDe(e) + " Si la venta ya quedó, reintentar no la cobra dos veces.";
      }
    } finally {
      estado.cobrando = false;
      pintarTodo();
    }
  }

  buscador.addEventListener("input", pintarLista);
  buscador.addEventListener("keydown", (ev) => {
    if (ev.key !== "Enter") return;
    ev.preventDefault();
    if (carritoBloqueado()) return;
    const q = sinTildes(buscador.value.trim());
    if (!q) return;
    const activos = estado.productos.filter((p) => p.active);
    const coinciden = activos.filter((p) => sinTildes(p.name).includes(q) || sinTildes(p.code).includes(q));
    const exacto = activos.find((p) => p.code && sinTildes(p.code) === q) || (coinciden.length === 1 ? coinciden[0] : null);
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
  const idNuevo = nuevaLlave();
  const val = (k) => document.getElementById(k).value.trim();

  const formulario = h("form", {
    onsubmit: async (ev) => {
      ev.preventDefault();
      error.classList.add("oculto");
      const mostrar = (t) => { error.textContent = t; error.classList.remove("oculto"); };
      const nombre = val("nombre");
      const precio = leerPesos(val("precio"));
      const costo = leerPesos(val("costo"));
      const textoExistencias = val("existencias");
      if (textoExistencias !== "" && !/^\d{1,9}$/.test(textoExistencias)) return mostrar("Las existencias van en números enteros, sin puntos ni letras. Déjalo vacío para no llevar control.");
      const existencias = textoExistencias === "" ? null : Number(textoExistencias);
      if (!nombre) return mostrar("Escribe el nombre del producto.");
      if (precio === null) return mostrar("Escribe el precio de venta.");
      if (!esNumero(precio)) return mostrar("El precio va en pesos enteros, por ejemplo 2.500, sin centavos ni signos.");
      if (costo !== null && !esNumero(costo)) return mostrar("El costo va en pesos enteros, por ejemplo 1.800, sin centavos ni signos.");
      if (costo !== null && costo > precio) {
        if (!(await confirmar("El costo (" + pesos(costo) + ") es mayor que el precio (" + pesos(precio) + "). ¿Guardar así?", "Guardar"))) return;
      }
      const fila = { name: nombre, code: val("codigo") || null, price: precio, cost: costo, favorite: favorito.checked, active: activo.checked };
      // Las existencias solo se envían si se cambiaron: así no se pisan las ventas que hizo otra caja.
      if (nuevo || existencias !== (p.stock ?? null)) fila.stock = existencias;
      boton.disabled = true;
      try {
        if (nuevo) {
          try {
            // El id lo pone la app: si se pierde la respuesta, el reintento no crea un producto repetido.
            await rest("product", { metodo: "POST", cuerpo: { id: idNuevo, ...fila }, encabezados: { Prefer: "return=minimal" } });
          } catch (e) {
            const yaEsta = e.codigo === "23505" && await rest("product?select=id&id=eq." + idNuevo).then((f) => f && f.length > 0).catch(() => false);
            if (!yaEsta) throw e;
          }
        } else {
          await rest("product?id=eq." + encodeURIComponent(p.id), { metodo: "PATCH", cuerpo: fila, encabezados: { Prefer: "return=minimal" } });
        }
      } catch (e) {
        mostrar(e.codigo === "23505" ? "Ya tienes otro producto con ese código." : mensajeDe(e));
        boton.disabled = false;
        return;
      }
      // Ya quedó guardado: si falla la recarga, igual se dice que quedó.
      await cargarProductos().catch(() => {});
      avisar(nuevo ? "Producto creado." : "Cambios guardados.");
      location.hash = "#/productos";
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
        if (!esNumero(valor)) { error.textContent = "Escribe la base en pesos enteros, por ejemplo 50.000."; error.classList.remove("oculto"); return; }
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
    // Gasto enviado sin respuesta clara: se guarda con su llave. Si se reenvía igual, la base no lo
    // repite; si se cambió, primero se revisa si el anterior quedó.
    const llaveGastoGuardado = "cattleya.gasto." + (estado.sesion?.user?.id || "");
    const leerGasto = () => { try { return JSON.parse(localStorage.getItem(llaveGastoGuardado) || "null"); } catch { return null; } };
    const guardarGasto = (g) => g ? localStorage.setItem(llaveGastoGuardado, JSON.stringify(g)) : localStorage.removeItem(llaveGastoGuardado);
    const botonG = h("button", { type: "submit" }, "Anotar gasto");
    contenido.push(h("details", { class: "tarjeta" },
      h("summary", { style: "font-weight:700;cursor:pointer" }, "Anotar un gasto"),
      h("form", {
        onsubmit: async (ev) => {
          ev.preventDefault();
          errorG.classList.add("oculto");
          const monto = leerPesos(valorG.value);
          const fallar = (t) => { errorG.textContent = t; errorG.classList.remove("oculto"); botonG.disabled = false; };
          if (!concepto.value.trim()) return fallar("Escribe en qué se gastó.");
          if (!monto) return fallar("Escribe el valor del gasto.");
          if (!esNumero(monto)) return fallar("El valor va en pesos enteros, por ejemplo 8.000.");
          const datos = { concept: concepto.value.trim(), amount: monto, payment: medioG.value };
          botonG.disabled = true;
          let anterior = leerGasto();
          if (anterior && (anterior.concept !== datos.concept || anterior.amount !== datos.amount || anterior.payment !== datos.payment)) {
            try {
              const f = await rest("expense?select=id&idempotency_key=eq." + encodeURIComponent(anterior.llave) + "&limit=1");
              guardarGasto(null);
              if (f && f.length) { avisar("El gasto anterior «" + anterior.concept + "» por " + pesos(anterior.amount) + " sí quedó anotado. Revisa antes de anotar otro.", 8000); pintar(); return; }
              anterior = null;
            } catch (e) { return fallar("No pude revisar el gasto anterior: " + mensajeDe(e)); }
          }
          const intento = anterior || { ...datos, llave: nuevaLlave() };
          guardarGasto(intento);
          try {
            await rest("expense", { metodo: "POST", cuerpo: { ...datos, idempotency_key: intento.llave }, encabezados: { Prefer: "return=minimal" } });
            guardarGasto(null);
            avisar("Gasto anotado: " + pesos(monto));
            pintar();
          } catch (e) {
            // 23505 con la misma llave y los mismos datos: el envío anterior ya lo había guardado.
            if (e.codigo === "23505") { guardarGasto(null); avisar("Ese gasto ya había quedado anotado."); pintar(); return; }
            if (rechazoSeguro(e)) { guardarGasto(null); return fallar(mensajeDe(e)); }
            fallar(mensajeDe(e) + " Toca «Anotar gasto» de nuevo sin cambiar nada: no se anota dos veces.");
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
      if (!esNumero(c)) { diferencia.textContent = "Solo números, por ejemplo 120.000."; diferencia.style.color = "var(--rojo)"; return; }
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
        const fallarC = (t) => { errorC.textContent = t; errorC.classList.remove("oculto"); botonC.disabled = false; };
        if (c === null) return fallarC("Cuenta el efectivo de la caja y escríbelo antes de cerrar.");
        if (!esNumero(c)) return fallarC("Escribe el efectivo en pesos enteros, por ejemplo 120.000.");
        botonC.disabled = true;
        // Lo esperado se vuelve a leer: otra caja pudo vender o anotar gastos mientras se contaba.
        let fresco;
        try { fresco = ((await rest("shift_summary?select=*&shift_id=eq." + t.shift_id)) || [])[0]; }
        catch (e) { return fallarC("No pude revisar el turno: " + mensajeDe(e)); }
        if (!fresco || fresco.status !== "open") { avisar("Este turno ya lo cerró otra caja."); pintar(); return; }
        const d = c - Number(fresco.expected_cash);
        const cambio = Number(fresco.expected_cash) !== Number(t.expected_cash)
          ? "Hubo movimientos mientras contabas: ahora deben haber " + pesos(fresco.expected_cash) + ". " : "";
        const texto = cambio + "Contaste " + pesos(c) + ". " + (d === 0 ? "Cuadra exacto." : d > 0 ? "Sobran " + pesos(d) + "." : "Faltan " + pesos(-d) + ".") + " ¿Cerrar el turno? Después no se puede cambiar.";
        if (!(await confirmar(texto, "Cerrar turno"))) { botonC.disabled = false; if (cambio) pintar(); return; }
        try {
          const filas = await rest("shift?id=eq." + t.shift_id + "&status=eq.open", { metodo: "PATCH", cuerpo: { status: "closed", counted_cash: c }, encabezados: { Prefer: "return=representation" } });
          if (!filas || !filas.length) { avisar("Este turno ya lo cerró otra caja; tu conteo no se guardó."); pintar(); return; }
          avisar("Turno cerrado.");
          pintar();
        } catch (e) {
          fallarC(mensajeDe(e));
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
    todas("sale?select=items,total&local_day=eq." + hoy + "&order=created_at.asc,id.asc"),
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
  const gen = estado.generacion;
  leerCarrito();
  await Promise.all([cargarPerfil(), cargarProductos(), cargarTurno()]);
  if (gen !== estado.generacion) return;
  estado.datosListos = true;
  await resolverPendiente().catch(() => {});
}

let pintando = 0;
async function pintar() {
  const turno = ++pintando;
  const app = document.getElementById("app");
  const ruta = location.hash || "#/vender";
  if (ruta === "#/clave-nueva") {
    if (!estado.recuperacion) { location.hash = estado.sesion ? "#/vender" : "#/ingresar"; return; }
    if (turno === pintando) document.getElementById("app").replaceChildren(...vistaClaveNueva());
    return;
  }
  const publica = ["#/ingresar", "#/crear", "#/olvide"].includes(ruta);
  if (!estado.sesion && !publica) { location.hash = "#/ingresar"; return; }
  if (estado.sesion && publica) { location.hash = "#/vender"; return; }
  let vista;
  try {
    // Si la carga del arranque falló (por ejemplo, sin internet), se reintenta aquí sin cerrar la sesión.
    if (estado.sesion && !estado.datosListos) await iniciarDatos();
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

// El enlace del correo de recuperación llega como #access_token=...&type=recovery (o #error=...).
function leerEnlaceDeCorreo() {
  const fragmento = location.hash.replace(/^#/, "");
  if (!/(^|&)(access_token|error)=/.test(fragmento)) return;
  const d = new URLSearchParams(fragmento);
  history.replaceState(null, "", location.pathname + location.search); // la llave no queda en la barra
  if (d.get("error") || d.get("error_code")) {
    estado.mensajeIngreso = "El enlace del correo venció o ya se usó. Pide otro en «Olvidé mi contraseña».";
  } else if (d.get("type") === "recovery" && d.get("access_token")) {
    const dura = Number(d.get("expires_in")) || 3600;
    estado.recuperacion = {
      access_token: d.get("access_token"), refresh_token: d.get("refresh_token"),
      expires_at: Number(d.get("expires_at")) || Math.floor(Date.now() / 1000) + dura, user: null,
    };
    location.hash = "#/clave-nueva";
  }
}

(async function arrancar() {
  leerEnlaceDeCorreo();
  try {
    const guardada = JSON.parse(localStorage.getItem(LLAVE_SESION) || "null");
    if (!estado.recuperacion && guardada && guardada.refresh_token) {
      estado.sesion = guardada;
      await iniciarDatos();
    }
  } catch {
    // Un rechazo de la sesión ya la cerró (cerrarSesionLocal). Otra falla deja la sesión y la
    // pantalla muestra el error con «Reintentar».
  }
  pintar();
})();
