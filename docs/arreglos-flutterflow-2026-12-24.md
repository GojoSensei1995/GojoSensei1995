# Cattleya: 4 arreglos en FlutterFlow (pruebas del 24/12/2026)

Texto para pegar en una sesión de Claude Code en la Mac que pueda abrir FlutterFlow (proyecto «Cattleya»).

---

Hola. Necesito 4 arreglos en la app Cattleya en FlutterFlow. Los encontraron unas pruebas en la beta web (cattleya-piloto.flutterflow.app) el 24/12/2026. El carrito («Vender varios productos») pasó todas sus pruebas, así que no lo toques salvo en el arreglo 4.

**Reglas:**
- Trabaja en la rama `claude-cattleya-v2` de FlutterFlow.
- No unas con main ni publiques hasta que yo diga que sí.
- No cambies nada en Supabase: la base ya está bien para los 4 arreglos (revisado). Son cambios solo de la app.
- Prueba con una cuenta de prueba, nunca con datos reales. Cada arreglo trae su prueba.

## 1. Los productos nuevos quedan inactivos y no se pueden editar (el más grave)

**Qué pasa:**
- En «Datos del producto» (el + de Productos), el interruptor **Activo** arranca apagado.
- La app guarda `active = false` en la tabla `product`, aunque en la base el valor por defecto es `true`.
- El carrito luego dice «Aún no tienes productos activos».
- Además, tocar un producto en «Tus productos» no hace nada, así que no hay forma de encenderlo.

**Qué hacer:**
1. En la pantalla de producto, pon el valor inicial del interruptor **Activo** en encendido (`true`) cuando se crea un producto nuevo. **Favorito** sigue apagado.
2. En «Tus productos», que tocar una fila abra la misma pantalla en modo edición, con los datos del producto cargados.
3. Al guardar en modo edición, haz un *update* de la fila (nombre, código, stock, precio, costo, favorito, activo) por su `id`, no un *insert* nuevo.
   - La tabla `product` ya tiene permiso de actualizar sus propias filas (política `product_update`).
   - Hay un disparador `product_touch` que actualiza `updated_at` solo.
4. Opcional: en la lista, marca de algún modo los productos inactivos (por ejemplo, en gris con el texto «Inactivo»).

**Prueba:**
- Crea un producto sin tocar los interruptores: debe aparecer en el carrito.
- Ábrelo desde la lista, apaga «Activo» y guarda: debe desaparecer del carrito, sin crear un producto duplicado.
- Vuelve a encenderlo: debe reaparecer.

## 2. El turno guarda la base en $0

**Qué pasa:**
- En Caja, escribí 50000 en «Efectivo inicial» y toqué **Abrir turno**.
- La fila de `shift` quedó con `opening_cash = 0`, y el detalle del turno dice «Base $0».
- La base no tiene disparador al insertar en `shift`, así que el 0 lo manda la app.

**Qué hacer:**
1. Revisa la acción de **Abrir turno**. El campo `opening_cash` del *insert* debe tomar el valor del campo «Efectivo inicial», convertido a entero. Probablemente hoy va fijo en 0 o con una variable vacía.
2. Acepta el número con o sin puntos de miles (`50000` o `50.000`): quita los puntos y convierte a entero.
3. Si el campo está vacío, usa 0. Si no es un número válido o es negativo, muestra un mensaje y no abras el turno.
4. Después de abrir el turno, limpia el campo.

**Prueba:** abre un turno con 50.000. El detalle debe decir «Base $50.000», y la fila en `shift` debe tener `opening_cash = 50000`.

## 3. El registro y el ingreso no dicen qué salió mal

**Qué pasa:** cuando Supabase rechaza la acción, la pantalla se queda igual, sin mensaje. Lo vimos en tres casos:
- Crear cuenta con una contraseña sin símbolo. Supabase responde `weak_password`, porque Auth exige minúscula, mayúscula, número y símbolo.
- Crear cuenta con un correo que Supabase no acepta (`email_address_invalid`).
- Ingresar con el correo sin confirmar (`email_not_confirmed`). La app vuelve a la pantalla de ingreso sin decir que hay que confirmar el correo.

**Qué hacer:** en las acciones de **Crear cuenta** e **Ingresar**, si la acción falla, muestra un aviso claro en español. Por ejemplo:

| Código de Supabase | Mensaje |
|---|---|
| `weak_password` | «La contraseña debe tener al menos 8 caracteres, con mayúscula, minúscula, número y símbolo.» |
| `email_address_invalid` | «Ese correo no es válido. Revisa que esté bien escrito.» |
| `user_already_exists` | «Ya hay una cuenta con ese correo. Ingresa o usa Olvidé mi contraseña.» |
| `email_not_confirmed` | «Confirma tu correo: te enviamos un enlace. Revisa también la carpeta de spam.» |
| `invalid_credentials` | «Correo o contraseña incorrectos.» |
| cualquier otro | «No se pudo completar. Revisa tu conexión e inténtalo de nuevo.» |

Además:
- Debajo del campo de contraseña en «Crear cuenta», muestra la regla completa antes de enviar.
- Después de crear la cuenta, si Supabase pide confirmar el correo, muestra «Te enviamos un correo para confirmar tu cuenta» en vez de volver en silencio a la pantalla de ingreso.

**Prueba:** repite los tres casos de arriba y confirma que en cada uno aparece el mensaje que le corresponde.

## 4. El carrito no tiene botón para volver

**Qué pasa:** la pantalla «Carrito» no tiene flecha ni botón para regresar a Inicio. Las demás pantallas sí la tienen; por ejemplo, «Datos del producto» tiene «Atrás».

**Qué hacer:**
1. Agrega una flecha de volver en el encabezado del carrito, igual a la de las otras pantallas.
2. Si el carrito tiene productos y el cajero toca volver, pregunta «¿Salir y vaciar el carrito?» con las opciones Salir y Seguir cobrando. Si está vacío, vuelve directo.
3. No cambies nada del cobro: totales, llave para no cobrar doble, mensajes de error.

**Prueba:**
- Con el carrito vacío, volver lleva a Inicio.
- Con productos, aparece la pregunta. «Seguir cobrando» conserva el carrito; «Salir» vuelve a Inicio.

## Al terminar

- Revisa que FlutterFlow no muestre errores en el proyecto.
- Vuelve a probar el carrito una vez de punta a punta: 2 productos, efectivo con cambio.
- Avísame qué cambió en cada pantalla y qué pruebas pasaron. **No publiques** hasta que yo diga que sí.

**Dos cosas que vimos y que no son parte de estos 4 arreglos.** Solo pregúntame si las quiero:
- «Mi día» muestra en «Te quedó hoy» lo mismo que se vendió. Si debería ser la ganancia (ventas menos costo), está mal.
- El detalle del turno no distingue las ventas en efectivo de las de Nequi. Además, el botón **Abrir turno** sigue disponible aunque ya haya un turno abierto.
