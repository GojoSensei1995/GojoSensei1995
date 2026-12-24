# Cattleya · Caja de la tienda (app web)

App web hecha desde cero, sin librerías ni compilación, sobre el mismo Supabase «Cattleya».

## Pantallas
- **Ingresar / Crear cuenta / Olvidé mi contraseña**: errores claros en español (contraseña débil, correo inválido, cuenta que ya existe, correo sin confirmar, clave incorrecta). Valida el NIT con su dígito de verificación.
- **Vender**: buscador (Enter agrega por código), carrito con + y −, efectivo con cambio o Nequi. Cobra con `registrar_venta_carrito`; si se pierde la respuesta, el reintento usa la misma llave y no cobra dos veces. El carrito se guarda en el aparato.
- **Productos**: tocar un producto lo abre para editar; «Activo» viene encendido en los nuevos.
- **Caja**: abrir turno con la base contada, anotar gastos, cerrar con el efectivo contado (muestra si sobra o falta), ventas del turno separadas en efectivo y Nequi, y turnos anteriores.
- **Mi día**: ventas, efectivo, Nequi, gastos, ganancia según el costo de cada producto y lo más vendido.

## Los 4 arreglos de FlutterFlow, ya incluidos
1. «Activo» encendido por defecto y edición al tocar el producto.
2. «Abrir turno» guarda la base que se escribe.
3. Mensajes de error claros al crear cuenta e ingresar.
4. Nada se pierde sin preguntar: vaciar el carrito o salir con productos pide confirmación.

## Seguridad
Solo lleva la dirección de Supabase y la clave **publicable** (hecha para el navegador). Cada tabla tiene RLS: cada cuenta solo ve lo suyo. La política de contenido solo deja hablar con Supabase.

## Publicar en Netlify
En Netlify: *Add new site → Import from GitHub →* este repositorio, rama del PR o la principal, **Base directory: `tienda`**, sin comando de compilación. `netlify.toml` pone los encabezados de seguridad.
También sirve arrastrar la carpeta `tienda` a app.netlify.com/drop.

## Probar en local
`python3 -m http.server -d tienda 8000` y abrir http://localhost:8000
