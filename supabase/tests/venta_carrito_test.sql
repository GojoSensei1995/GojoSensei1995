-- Pruebas del carrito. Orden: 00_stub_supabase_local.sql, todas las migraciones, y este archivo.
\set ON_ERROR_STOP 1
insert into auth.users(id) values ('11111111-1111-1111-1111-111111111111'),('22222222-2222-2222-2222-222222222222');
set role authenticated;
set request.jwt.claim.sub = '11111111-1111-1111-1111-111111111111';
insert into public.product(id,name,price,stock) values
 ('aaaaaaaa-0000-0000-0000-000000000001','Arroz',3000,10),
 ('aaaaaaaa-0000-0000-0000-000000000002','Leche',4500,null),
 ('aaaaaaaa-0000-0000-0000-000000000003','Pan',1000,2);
insert into public.product(id,name,price,active) values ('aaaaaaaa-0000-0000-0000-000000000004','Viejo',500,false);

create function pg_temp.espera_error(q text, msg text) returns text language plpgsql as $$
begin execute q; raise exception 'NO FALLÓ: %', q;
exception when others then
  if sqlerrm like 'NO FALLÓ%' then raise; end if;
  if position(msg in sqlerrm) = 0 then raise exception 'Error distinto. Esperaba "%", llegó "%"', msg, sqlerrm; end if;
  return 'ok: ' || sqlerrm; end $$;

select pg_temp.espera_error($$select public.registrar_venta_carrito('[{"product_id":"aaaaaaaa-0000-0000-0000-000000000001","qty":1}]','efectivo',0,'k0')$$,'Abre un turno');
insert into public.shift(opening_cash) values (50000);

-- 1. Venta en efectivo con 3 productos, uno repetido
select public.registrar_venta_carrito('[{"product_id":"aaaaaaaa-0000-0000-0000-000000000001","qty":2},{"product_id":"aaaaaaaa-0000-0000-0000-000000000002","qty":1},{"product_id":"aaaaaaaa-0000-0000-0000-000000000001","qty":1}]','efectivo',20000,'k1') as v1 \gset
select total, cash, nequi, received, change_given, items from public.sale where id = :'v1';
select name, stock from public.product order by name;
-- 2. Idempotencia: mismo k1 devuelve la misma venta y no descuenta de nuevo
select public.registrar_venta_carrito('[{"product_id":"aaaaaaaa-0000-0000-0000-000000000003","qty":1}]','nequi',0,'k1') = :'v1' as misma_venta;
select count(*) as ventas, (select stock from public.product where name='Arroz') as arroz from public.sale;
-- 3. Nequi
select public.registrar_venta_carrito('[{"product_id":"aaaaaaaa-0000-0000-0000-000000000003","qty":2}]','nequi',null,'k2') as v2 \gset
select total, cash, nequi, received, change_given from public.sale where id = :'v2';
-- 4. Errores
select pg_temp.espera_error($$select public.registrar_venta_carrito('[{"product_id":"aaaaaaaa-0000-0000-0000-000000000003","qty":1}]','efectivo',0,'k3')$$,'No hay existencias suficientes de Pan');
select pg_temp.espera_error($$select public.registrar_venta_carrito('[{"product_id":"aaaaaaaa-0000-0000-0000-000000000001","qty":3},{"product_id":"aaaaaaaa-0000-0000-0000-000000000002","qty":1}]','efectivo',5000,'k4')$$,'El efectivo recibido es menor');
select pg_temp.espera_error($$select public.registrar_venta_carrito('[]','efectivo',0,'k5')$$,'El carrito está vacío');
select pg_temp.espera_error($$select public.registrar_venta_carrito(null,'efectivo',0,'k5')$$,'El carrito está vacío');
select pg_temp.espera_error($$select public.registrar_venta_carrito('{"a":1}','efectivo',0,'k5')$$,'El carrito está vacío');
select pg_temp.espera_error($$select public.registrar_venta_carrito('[{"product_id":"aaaaaaaa-0000-0000-0000-000000000001","qty":0}]','efectivo',0,'k5')$$,'mayor que cero');
select pg_temp.espera_error($$select public.registrar_venta_carrito('[{"product_id":"aaaaaaaa-0000-0000-0000-000000000001","qty":-1}]','efectivo',0,'k5')$$,'sin datos válidos');
select pg_temp.espera_error($$select public.registrar_venta_carrito('[{"product_id":"aaaaaaaa-0000-0000-0000-000000000001","qty":1.5}]','efectivo',0,'k5')$$,'sin datos válidos');
select pg_temp.espera_error($$select public.registrar_venta_carrito('[{"product_id":"aaaaaaaa-0000-0000-0000-000000000001","qty":"2"}]','efectivo',0,'k5')$$,'sin datos válidos');
select pg_temp.espera_error($$select public.registrar_venta_carrito('[{"product_id":"no-es-uuid","qty":1}]','efectivo',0,'k5')$$,'sin datos válidos');
select pg_temp.espera_error($$select public.registrar_venta_carrito('[{"product_id":"aaaaaaaa-0000-0000-0000-000000000004","qty":1}]','efectivo',0,'k5')$$,'Producto no encontrado o inactivo');
select pg_temp.espera_error($$select public.registrar_venta_carrito('[{"product_id":"aaaaaaaa-0000-0000-0000-000000000099","qty":1}]','efectivo',0,'k5')$$,'Producto no encontrado o inactivo');
select pg_temp.espera_error($$select public.registrar_venta_carrito('[{"product_id":"aaaaaaaa-0000-0000-0000-000000000001","qty":1}]','tarjeta',0,'k5')$$,'Elige efectivo o Nequi');
select pg_temp.espera_error($$select public.registrar_venta_carrito('[{"product_id":"aaaaaaaa-0000-0000-0000-000000000001","qty":1}]','efectivo',0,'  ')$$,'Falta la llave de la venta');
select pg_temp.espera_error($$select public.registrar_venta_carrito((select jsonb_agg(jsonb_build_object('product_id','aaaaaaaa-0000-0000-0000-000000000002','qty',1)) from generate_series(1,101)),'nequi',0,'k5')$$,'más de 100');
-- Un error a mitad no deja inventario descontado
select name, stock from public.product order by name;

-- 5. Otro usuario no puede vender productos ajenos
set request.jwt.claim.sub = '22222222-2222-2222-2222-222222222222';
insert into public.shift(opening_cash) values (0);
select pg_temp.espera_error($$select public.registrar_venta_carrito('[{"product_id":"aaaaaaaa-0000-0000-0000-000000000001","qty":1}]','nequi',0,'x1')$$,'Producto no encontrado o inactivo');
-- 6. anon no puede ejecutar la función
reset role; set role anon;
select pg_temp.espera_error($$select public.registrar_venta_carrito('[]','nequi',0,'x2')$$,'permission denied');
-- 7. La función vieja sigue funcionando
reset role; set role authenticated; set request.jwt.claim.sub = '11111111-1111-1111-1111-111111111111';
select public.registrar_venta('aaaaaaaa-0000-0000-0000-000000000002',2,'nequi',0,'k-vieja') is not null as vieja_ok;
select sales_count, cash_sales, nequi_sales, expected_cash from public.shift_summary where uid = '11111111-1111-1111-1111-111111111111';

-- 8. Si un producto no tiene existencias, no se descuenta nada de los demás
select pg_temp.espera_error($$select public.registrar_venta_carrito('[{"product_id":"aaaaaaaa-0000-0000-0000-000000000001","qty":1},{"product_id":"aaaaaaaa-0000-0000-0000-000000000003","qty":1}]','nequi',0,'k9')$$,'No hay existencias suficientes de Pan');
select name, stock from public.product where name in ('Arroz','Pan') order by 1;
select count(*) from public.sale where idempotency_key='k9';

-- 9. Reglas de la migración de estrés: tope de 1.000 por producto y recibido no negativo
select pg_temp.espera_error($$select public.registrar_venta_carrito('[{"product_id":"aaaaaaaa-0000-0000-0000-000000000002","qty":600},{"product_id":"aaaaaaaa-0000-0000-0000-000000000002","qty":500}]','nequi',0,'k10')$$,'La cantidad máxima por producto es 1.000');
select pg_temp.espera_error($$select public.registrar_venta_carrito('[{"product_id":"aaaaaaaa-0000-0000-0000-000000000002","qty":1}]','efectivo',-1,'k11')$$,'no puede ser negativo');
select public.registrar_venta_carrito('[{"product_id":"aaaaaaaa-0000-0000-0000-000000000002","qty":1000}]','nequi',0,'k12') is not null as mil_unidades_ok;
-- El total guardado coincide con los precios de la base (sale_guard lo exige)
select total = (select sum((e->>'price')::bigint * (e->>'qty')::int) from jsonb_array_elements(items) e) as total_cuadra
  from public.sale where idempotency_key = 'k1';
