# Carrito en FlutterFlow (rama `claude-cattleya-v2`)

Cobra varios productos en una sola venta con la función de Supabase `registrar_venta_carrito`.
La función actual `registrar_venta` (un solo producto) no cambia: la pantalla que ya existe sigue igual.

## 1. Lo que hay en Supabase

Migración: `supabase/migrations/20261218153713_cattleya_venta_carrito.sql`

```
registrar_venta_carrito(p_items jsonb, p_payment text, p_received bigint, p_key text) -> uuid
```

| Parámetro    | Qué va                                                              |
|--------------|---------------------------------------------------------------------|
| `p_items`    | `[{"product_id": "<uuid>", "qty": 2}, ...]` (máximo 100 líneas y 1.000 unidades por producto) |
| `p_payment`  | `efectivo` o `nequi`                                                |
| `p_received` | Efectivo que entrega el cliente. Con Nequi, 0. Con 0 en efectivo se toma el valor exacto |
| `p_key`      | Llave única por venta (un UUID creado cuando se abre el carrito)    |

- Precio y nombre los pone la base; el teléfono solo manda producto y cantidad.
- Si un producto llega dos veces, se suman las cantidades.
- Turno abierto, vueltas e inventario los valida el trigger `sale_guard`, igual que hoy.
- Si algo falla (sin existencias, efectivo insuficiente, producto inactivo), no se guarda nada ni se descuenta inventario.
- Si se toca "Cobrar" dos veces con la misma llave, devuelve la misma venta: no la cobra dos veces.

Mensajes de error que puede mostrar la app tal cual:
`Abre un turno antes de vender`, `El carrito está vacío`, `El carrito tiene más de 100 líneas`,
`Hay un producto del carrito sin datos válidos`, `La cantidad debe ser mayor que cero`,
`La cantidad máxima por producto es 1.000`, `Producto no encontrado o inactivo`, `Elige efectivo o Nequi`,
`El efectivo recibido no puede ser negativo`, `Falta la llave de la venta; vuelve a intentar`,
`No hay existencias suficientes de <producto>: quedan <n>`, `El efectivo recibido es menor que el valor a pagar`.

## 2. FlutterFlow

### Tipo de dato `CartItem` (Data Types)
`product_id` (String), `name` (String), `price` (Integer), `qty` (Integer).
`name` y `price` son solo para mostrar en pantalla; la base no los usa.

### App State
- `cart`: List<CartItem>, no persistente.
- `cartKey`: String, no persistente.

### Pantalla de venta
1. Al tocar un producto (lista o código de barras): si ya está en `cart`, sumar 1 a `qty`; si no, agregarlo con `qty` = 1.
   Si `cartKey` está vacío, llenarlo con un UUID nuevo.
2. Cada línea: nombre, `−` / cantidad / `+`, subtotal (`price × qty`) y botón para quitar.
3. Total en pantalla = suma de `price × qty` (solo informativo; el que vale es el de la base).
4. Pago: efectivo o Nequi. Con efectivo, campo "Recibido" y vueltas calculadas en pantalla.

### Botón "Cobrar"
1. API Call / Supabase RPC `registrar_venta_carrito` con:
   - `p_items`: `cart` convertido a JSON con solo `product_id` y `qty` (custom function de una línea:
     `cart.map((e) => {'product_id': e.productId, 'qty': e.qty}).toList()`).
   - `p_payment`, `p_received`, `p_key` = `cartKey`.
2. Si responde bien: mostrar vueltas, vaciar `cart` y poner `cartKey` vacío.
3. Si falla: mostrar el mensaje de error y **no** borrar `cartKey`, para que el reintento no cobre doble.
4. Si el cajero cambia el carrito después de un error, crear un `cartKey` nuevo.

## 3. Pendiente
- Migración aplicada en el proyecto principal de Supabase el 2026-12-18 (no hay ramas en el plan gratuito).
- Hacer los pasos de la sección 2 en la rama `claude-cattleya-v2` de FlutterFlow.
- No se une con main ni se publica hasta que lo apruebes.
