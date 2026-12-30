# Prueba de rendimiento local de Cattleya

`scripts/prueba_cattleya.py` mide, en una base de datos desechable, cómo responden las pantallas de resumen de la app de ventas con un año de datos simulados. No toca Supabase.

## Qué hace

1. Levanta un contenedor `postgres:16` sin red (`--network none`), sin puertos, sin carpetas montadas y sin credenciales. Confirma ese aislamiento antes de seguir y borra el contenedor al terminar.
2. Crea una réplica del esquema actual (tablas, RLS, funciones, triggers y vistas) y carga datos simulados: 60 tiendas, 365 días, 2.781.300 ventas, 120.450 gastos, 85.710 productos y 21.900 turnos.
3. Aplica la migración propuesta `20261219_cattleya_rendimiento` (columna `local_day`, índices nuevos y vistas `daily_summary`, `today_summary` y `shift_summary` reescritas). La migración va dentro del script; no se agrega a `supabase/migrations`.
4. Corre 62 controles con RLS activo: uno por tienda (60), más dos tiendas temporales que cruzan la medianoche de Bogotá y tienen días sin ventas. Si alguno falla, no mide.
5. Mide con `pgbench` cuatro consultas (1, 4 y 8 conexiones; 3 rondas de 8 s con 2 s de calentamiento previo; se reporta la mediana):
   - `historico`: últimos 31 días de `daily_summary`.
   - `join30`: variación diaria de ventas con autounión (forma anterior).
   - `lag30`: la misma variación con `lag()` (forma propuesta). Devuelve lo mismo que `join30`.
   - `control`: recuenta ventas y gastos crudos y los compara con la vista (consulta pesada de referencia).

## Cómo correrlo

Requisitos: Python 3.9+, Docker local y la imagen ya descargada (el script usa `--pull=never`).

```bash
docker pull postgres:16
python3 -X utf8 scripts/prueba_cattleya.py
```

Tarda varios minutos (carga de datos más unos 6 minutos de medición). Los resultados quedan en una carpeta nueva `cattleya-prueba-<aleatorio>/` del directorio actual: `entorno.txt`, `volumen.txt`, `controles.txt`, `plan_*.json`, `mediciones.json` y `resultado.json` (medianas y mejora porcentual de `lag30` frente a `join30` e `historico`).

## Límites

- Los datos son simulados y la máquina no es la de Supabase: sirve para comparar consultas entre sí, no para predecir tiempos de producción.
- El script se conecta solo al Docker local (`unix:///var/run/docker.sock`, o el pipe de Windows). En Mac con Docker Desktop o Colima puede hacer falta que ese socket exista.
- La migración y su reversa siguen siendo una propuesta: aplicarlas en Supabase requiere una decisión aparte.
