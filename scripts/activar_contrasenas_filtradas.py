#!/usr/bin/env python3
"""Activa la protección de contraseñas filtradas (HaveIBeenPwned) en Supabase Auth de Cattleya.

Requisitos:
  - El proyecto debe estar en el plan Pro o superior. En el plan gratis Supabase responde 402
    y este script lo dice sin cambiar nada.
  - Un token personal de Supabase (https://supabase.com/dashboard/account/tokens) en la
    variable de entorno SUPABASE_ACCESS_TOKEN. El token no se escribe en este archivo.

Uso (Mac o Linux):
  export SUPABASE_ACCESS_TOKEN='...'      # pégalo solo en tu terminal
  python3 scripts/activar_contrasenas_filtradas.py            # activa
  python3 scripts/activar_contrasenas_filtradas.py --revisar  # solo muestra el estado
  python3 scripts/activar_contrasenas_filtradas.py --desactivar

Solo usa la biblioteca estándar de Python 3.8+.
"""
import json
import os
import sys
import urllib.error
import urllib.request

PROJECT_REF = os.environ.get("SUPABASE_PROJECT_REF", "qfqnjfaxvxeoartgsngg")  # Cattleya
API = os.environ.get("SUPABASE_API_URL", "https://api.supabase.com")
CAMPOS = ("password_hibp_enabled", "password_min_length", "password_required_characters")


def llamar(metodo, ruta, token, cuerpo=None):
    datos = json.dumps(cuerpo).encode() if cuerpo is not None else None
    req = urllib.request.Request(
        API + ruta,
        data=datos,
        method=metodo,
        headers={
            "Authorization": "Bearer " + token,
            "Content-Type": "application/json",
            "Accept": "application/json",
            "User-Agent": "cattleya-admin-script",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            return r.status, json.loads(r.read() or b"{}")
    except urllib.error.HTTPError as e:
        texto = e.read().decode(errors="replace")
        try:
            return e.code, json.loads(texto)
        except ValueError:
            return e.code, {"message": texto}


def mostrar(config):
    for c in CAMPOS:
        print(f"  {c}: {config.get(c)}")


def main():
    args = sys.argv[1:]
    if args and args[0] not in ("--revisar", "--desactivar"):
        print(__doc__)
        return 2
    token = os.environ.get("SUPABASE_ACCESS_TOKEN", "").strip()
    if not token:
        print("Falta SUPABASE_ACCESS_TOKEN. Crea un token en https://supabase.com/dashboard/account/tokens "
              "y ejecútalo así:  export SUPABASE_ACCESS_TOKEN='...'")
        return 2

    ruta = f"/v1/projects/{PROJECT_REF}/config/auth"
    estado, config = llamar("GET", ruta, token)
    if estado == 401:
        print("El token no es válido o venció (401).")
        return 1
    if estado != 200:
        print(f"No se pudo leer la configuración de Auth ({estado}): {config.get('message', config)}")
        return 1
    print("Configuración actual:")
    mostrar(config)

    if args[:1] == ["--revisar"]:
        return 0

    deseado = args[:1] != ["--desactivar"]
    if config.get("password_hibp_enabled") is deseado:
        print("Ya estaba " + ("activada" if deseado else "desactivada") + ". No se cambió nada.")
        return 0

    estado, resp = llamar("PATCH", ruta, token, {"password_hibp_enabled": deseado})
    if estado == 402:
        print("Supabase rechazó el cambio (402): la protección de contraseñas filtradas solo existe "
              "desde el plan Pro. No se cambió nada.")
        return 1
    if estado != 200:
        print(f"No se pudo cambiar ({estado}): {resp.get('message', resp)}")
        return 1

    estado, config = llamar("GET", ruta, token)
    if estado == 200 and config.get("password_hibp_enabled") is deseado:
        print("Listo, quedó " + ("ACTIVADA" if deseado else "DESACTIVADA") + ". Configuración ahora:")
        mostrar(config)
        return 0
    print("Supabase aceptó el cambio pero al volver a leer no aparece aplicado. Revisa en el panel: "
          "Authentication → Sign In / Providers → Email.")
    return 1


if __name__ == "__main__":
    sys.exit(main())
