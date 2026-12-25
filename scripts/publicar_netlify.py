#!/usr/bin/env python3
"""Publica la tienda de Cattleya en Netlify y corrige la configuración.

Qué hace, en orden:
  1. Cambios: revisa que el repo no tenga cambios sin guardar ni sin subir (con --subir los sube).
  2. Entornos y nombres: deja el proyecto de Netlify publicando la rama correcta, con el
     netlify.toml de la raíz (solo la tienda queda pública). Con --nombre lo renombra.
  3. Actualización: pide a Netlify publicar el último commit y espera a que quede lista.
  4. Enlaces: comprueba que la página, los archivos, la redirección de la raíz y los
     encabezados de seguridad respondan bien.
  5. Supabase (opcional): si hay SUPABASE_ACCESS_TOKEN, agrega la dirección publicada a
     Redirect URLs para que «Olvidé mi contraseña» vuelva a la app. No borra las que ya hay.

Claves: se leen de variables de entorno, nunca se escriben en el código ni se muestran.
  NETLIFY_AUTH_TOKEN      (Netlify → User settings → Applications → Personal access tokens)
  SUPABASE_ACCESS_TOKEN   (opcional; supabase.com → Account → Access Tokens)
Si NETLIFY_AUTH_TOKEN no está, la pide sin mostrarla en pantalla.

Uso:
  python3 scripts/publicar_netlify.py              # publica y revisa
  python3 scripts/publicar_netlify.py --revisar    # solo revisa la página publicada (sin claves)
  python3 scripts/publicar_netlify.py --subir      # sube los commits pendientes antes de publicar
  python3 scripts/publicar_netlify.py --nombre cattleya-tienda   # cambia la dirección del proyecto
Solo usa la librería estándar de Python 3.9+.
"""
import argparse
import getpass
import json
import os
import subprocess
import sys
import time
import urllib.error
import urllib.request

PROYECTO = "gojosensei1995"
RAMA = "claude/adoring-franklin-rlaavw"
SUPABASE_REF = "qfqnjfaxvxeoartgsngg"
ARCHIVOS = ["", "app.js", "estilos.css", "manifest.webmanifest", "icono.svg"]
NETLIFY = "https://api.netlify.com/api/v1"


def ok(m): print(f"  ✔ {m}")
def aviso(m): print(f"  ⚠ {m}")
def falla(m): print(f"  ✘ {m}")
def paso(m): print(f"\n▶ {m}")


def pedir(metodo, url, token=None, datos=None, redirigir=True):
    cuerpo = json.dumps(datos).encode() if datos is not None else None
    req = urllib.request.Request(url, data=cuerpo, method=metodo)
    req.add_header("User-Agent", "cattleya-publicar")
    if token:
        req.add_header("Authorization", f"Bearer {token}")
    if cuerpo is not None:
        req.add_header("Content-Type", "application/json")
    abridor = urllib.request.build_opener() if redirigir else urllib.request.build_opener(SinRedireccion)
    try:
        with abridor.open(req, timeout=30) as r:
            texto = r.read().decode("utf-8", "replace")
            return r.status, dict(r.headers), texto
    except urllib.error.HTTPError as e:
        return e.code, dict(e.headers), e.read().decode("utf-8", "replace")


class SinRedireccion(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *a, **k):
        return None


def api(metodo, ruta, token, datos=None):
    codigo, _, texto = pedir(metodo, NETLIFY + ruta, token, datos)
    if codigo == 401:
        sys.exit("✘ Netlify rechazó la clave (401). Crea una nueva y vuelve a intentar.")
    if codigo >= 400:
        sys.exit(f"✘ Netlify respondió {codigo} en {metodo} {ruta}: {texto[:300]}")
    return json.loads(texto) if texto else {}


def git(*args):
    return subprocess.run(["git", *args], capture_output=True, text=True)


def revisar_cambios(subir):
    paso("1. Cambios en el repo")
    raiz = git("rev-parse", "--show-toplevel")
    if raiz.returncode:
        aviso("No estás dentro del repo; me salto esta revisión.")
        return
    os.chdir(raiz.stdout.strip())
    rama = git("branch", "--show-current").stdout.strip()
    if rama != RAMA:
        aviso(f"Estás en la rama «{rama}»; Netlify publica «{RAMA}».")
    sucios = git("status", "--porcelain").stdout.strip()
    if sucios:
        falla("Hay cambios sin guardar (commit). Guárdalos antes de publicar:")
        print(sucios)
        sys.exit(1)
    git("fetch", "-q", "origin", RAMA)
    pendientes = git("rev-list", "--count", f"origin/{RAMA}..{RAMA}").stdout.strip() or "0"
    if pendientes != "0":
        if not subir:
            sys.exit(f"✘ Hay {pendientes} commit(s) sin subir. Usa --subir o haz git push.")
        r = git("push", "origin", f"{RAMA}:{RAMA}")
        if r.returncode:
            sys.exit("✘ No se pudo subir:\n" + r.stderr)
        ok(f"Subí {pendientes} commit(s).")
    if not os.path.exists("netlify.toml"):
        sys.exit("✘ Falta netlify.toml en la raíz del repo; sin él Netlify publica todo el repo.")
    ok(f"Repo al día en {RAMA} ({git('rev-parse', '--short', 'HEAD').stdout.strip()}).")


def ordenar_proyecto(token, nombre_nuevo):
    paso("2. Entornos y nombres en Netlify")
    sitios = api("GET", f"/sites?name={PROYECTO}&filter=all", token)
    sitio = next((s for s in sitios if s.get("name") == PROYECTO), None)
    if not sitio:
        sys.exit(f"✘ No encontré el proyecto «{PROYECTO}» en tu cuenta de Netlify.")
    ajustes = sitio.get("build_settings") or {}
    cambios = {}
    if ajustes.get("repo_branch") != RAMA:
        cambios["repo_branch"] = RAMA
    if ajustes.get("base"):
        cambios["base"] = ""  # el netlify.toml de la raíz decide qué se publica
    datos = {}
    if cambios:
        datos["build_settings"] = cambios
    if nombre_nuevo and nombre_nuevo != PROYECTO:
        print(f"  La dirección pasará de https://{PROYECTO}.netlify.app a https://{nombre_nuevo}.netlify.app")
        if input("  ¿Cambiar el nombre? escribe SI: ").strip().upper() != "SI":
            sys.exit("Cancelado; no cambié nada.")
        datos["name"] = nombre_nuevo
    if datos:
        sitio = api("PATCH", f"/sites/{sitio['id']}", token, datos)
        ok("Ajusté: " + ", ".join(list(cambios) + (["nombre"] if "name" in datos else [])))
    else:
        ok("La rama y la carpeta ya estaban bien.")
    ok(f"Producción: rama {RAMA} → {sitio.get('ssl_url') or sitio.get('url')}")
    ramas = (sitio.get("build_settings") or {}).get("allowed_branches") or []
    if ramas and ramas != [RAMA]:
        aviso(f"Netlify también publica versiones de prueba de: {', '.join(ramas)}")
    return sitio


def publicar(token, sitio):
    paso("3. Publicar la última versión")
    build = api("POST", f"/sites/{sitio['id']}/builds", token, {"clear_cache": True})
    deploy_id = build.get("deploy_id")
    if not deploy_id:
        sys.exit("✘ Netlify no devolvió la publicación. Revisa en app.netlify.com.")
    print("  Esperando a Netlify", end="", flush=True)
    for _ in range(60):
        d = api("GET", f"/deploys/{deploy_id}", token)
        if d.get("state") == "ready":
            print()
            ok(f"Publicado el commit {str(d.get('commit_ref'))[:7]}.")
            return d
        if d.get("state") in ("error", "rejected"):
            print()
            sys.exit(f"✘ La publicación falló: {d.get('error_message')}. Registro: "
                     f"https://app.netlify.com/projects/{sitio['name']}/deploys/{deploy_id}")
        print(".", end="", flush=True)
        time.sleep(5)
    print()
    sys.exit("✘ Tardó más de 5 minutos. Mira el estado en app.netlify.com.")


def revisar_enlaces(base):
    paso("4. Enlaces de la página publicada")
    tienda = base.rstrip("/") + "/tienda/"
    bien = True
    for f in ARCHIVOS:
        codigo, encabezados, _ = pedir("GET", tienda + f)
        if codigo == 200:
            ok(f"{codigo} /tienda/{f}")
        else:
            falla(f"{codigo} /tienda/{f}")
            bien = False
    _, encabezados, _ = pedir("GET", tienda)
    enc = {k.lower(): v for k, v in encabezados.items()}
    for nombre in ("content-security-policy", "x-content-type-options", "referrer-policy"):
        if nombre in enc:
            ok(f"Encabezado {nombre}")
        else:
            falla(f"Falta el encabezado {nombre} (revisa netlify.toml de la raíz)")
            bien = False
    codigo, encabezados, _ = pedir("GET", base.rstrip("/") + "/", redirigir=False)
    destino = {k.lower(): v for k, v in encabezados.items()}.get("location", "")
    if codigo in (301, 302) and destino.rstrip("/").endswith("/tienda"):
        ok("La raíz lleva a /tienda/")
    else:
        aviso(f"La raíz respondió {codigo} sin llevar a /tienda/")
    codigo, _, _ = pedir("GET", base.rstrip("/") + "/docs/carrito-flutterflow.md")
    if codigo == 404:
        ok("Las otras carpetas del repo no quedan públicas")
    else:
        aviso(f"/docs/ respondió {codigo}: el resto del repo sigue público")
    codigo, _, _ = pedir("GET", f"https://{SUPABASE_REF}.supabase.co/auth/v1/health")
    ok("Supabase responde") if codigo in (200, 401) else falla(f"Supabase respondió {codigo}")
    return bien, tienda


def arreglar_supabase(tienda):
    paso("5. Supabase · Redirect URLs")
    token = os.environ.get("SUPABASE_ACCESS_TOKEN")
    if not token:
        aviso("Sin SUPABASE_ACCESS_TOKEN: agrega a mano en Supabase → Authentication → "
              f"URL Configuration → Redirect URLs: {tienda}")
        return
    url = f"https://api.supabase.com/v1/projects/{SUPABASE_REF}/config/auth"
    codigo, _, texto = pedir("GET", url, token)
    if codigo != 200:
        falla(f"Supabase respondió {codigo}; agrégala a mano: {tienda}")
        return
    lista = [u.strip() for u in (json.loads(texto).get("uri_allow_list") or "").split(",") if u.strip()]
    if tienda in lista:
        ok("Ya estaba en Redirect URLs.")
        return
    codigo, _, texto = pedir("PATCH", url, token, {"uri_allow_list": ",".join(lista + [tienda])})
    ok("Agregada a Redirect URLs.") if codigo == 200 else falla(f"Supabase respondió {codigo}: {texto[:200]}")


def main():
    p = argparse.ArgumentParser(description="Publica la tienda de Cattleya en Netlify.")
    p.add_argument("--revisar", action="store_true", help="solo revisa la página publicada")
    p.add_argument("--subir", action="store_true", help="hace git push de los commits pendientes")
    p.add_argument("--nombre", help="nuevo nombre del proyecto en Netlify (cambia la dirección)")
    a = p.parse_args()

    if a.revisar:
        bien, _ = revisar_enlaces(f"https://{PROYECTO}.netlify.app")
        sys.exit(0 if bien else 1)

    revisar_cambios(a.subir)
    token = os.environ.get("NETLIFY_AUTH_TOKEN") or getpass.getpass("Clave de Netlify (no se ve al escribir): ").strip()
    if not token:
        sys.exit("✘ Sin clave de Netlify no puedo publicar.")
    sitio = ordenar_proyecto(token, a.nombre)
    publicar(token, sitio)
    bien, tienda = revisar_enlaces(sitio.get("ssl_url") or f"https://{sitio['name']}.netlify.app")
    arreglar_supabase(tienda)
    print("\n" + ("✔ Listo: " if bien else "⚠ Publicado con fallas arriba: ") + tienda)
    sys.exit(0 if bien else 1)


if __name__ == "__main__":
    main()
