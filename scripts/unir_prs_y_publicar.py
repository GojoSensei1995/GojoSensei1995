#!/usr/bin/env python3
"""Une los PR listos de cattleya-erp y publica la web con scripts/publicar.py.

Uso, desde la carpeta de cattleya-erp en el Mac (terminal de Visual Studio Code):

    python3 unir_prs_y_publicar.py --revisar      mira PR y sitio; no cambia nada
    python3 unir_prs_y_publicar.py                une los PR listos y publica
    python3 unir_prs_y_publicar.py --sin-publicar solo une los PR listos

Qué hace:
1. Lista los PR abiertos de GojoSensei1995/cattleya-erp y dice cuáles están listos.
   Listo = no es borrador, GitHub dice que se puede unir sin conflictos y todas sus
   revisiones automáticas terminaron bien.
2. Muestra la lista y pide escribir UNIR. Solo une los listos, uno por uno, y se detiene
   en el primer error. Los que no están listos los deja como están y dice por qué.
3. Pone la carpeta local igual a main de GitHub.
4. Llama a scripts/publicar.py, que ya corre la batería, pide escribir PUBLICAR, saca la
   copia de la base si hace falta, publica en Render y comprueba. Este programa no publica
   por su cuenta ni toca ninguna clave: las pide publicar.py, como siempre.

Necesita: git, Python 3.8 o más nuevo y la orden gh con sesión iniciada (gh auth login).
Solo usa la biblioteca de Python.
"""
import argparse
import json
import subprocess
import sys
from pathlib import Path
from typing import List, Optional, Tuple

REPO = "GojoSensei1995/cattleya-erp"
BIEN = {"success", "neutral", "skipped"}
# Revisiones que solo opinan (no son pruebas): se muestran como aviso y no frenan la unión.
# La revisión de Copilot falla en todos los PR mientras GitHub Actions no tenga cupo de pago.
SOLO_AVISO = {"copilot-pull-request-reviewer"}


class Alto(Exception):
    """Algo impide seguir. El mensaje dice qué hacer."""


def correr(orden: List[str], carpeta: Optional[Path] = None) -> subprocess.CompletedProcess:
    try:
        return subprocess.run(orden, cwd=str(carpeta) if carpeta else None,
                              stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                              universal_newlines=True, stdin=subprocess.DEVNULL)
    except OSError:
        return subprocess.CompletedProcess(orden, 127, "", "falta el programa %s" % orden[0])


def gh_api(ruta: str, *extra: str):
    r = correr(["gh", "api", ruta, *extra])
    if r.returncode == 127:
        raise Alto("Falta la orden gh. Instálela con: brew install gh, y luego: gh auth login")
    if r.returncode != 0:
        detalle = (r.stderr or r.stdout).strip().splitlines()
        raise Alto("GitHub respondió con un error en %s: %s" % (ruta, detalle[-1] if detalle else "sin detalle"))
    return json.loads(r.stdout) if r.stdout.strip() else None


def estado_revisiones(sha: str) -> Tuple[bool, str]:
    """True si todas las revisiones automáticas de ese commit terminaron bien."""
    pendientes, fallidas, avisos, total = [], [], [], 0
    pagina = 1
    while True:
        datos = gh_api("repos/%s/commits/%s/check-runs?per_page=100&page=%d" % (REPO, sha, pagina))
        corridas = datos.get("check_runs", [])
        for c in corridas:
            if c.get("name") in SOLO_AVISO:
                if c.get("conclusion") not in BIEN:
                    avisos.append("%s (%s)" % (c.get("name"), c.get("conclusion") or c.get("status")))
                continue
            total += 1
            if c.get("status") != "completed":
                pendientes.append(c.get("name", "?"))
            elif c.get("conclusion") not in BIEN:
                fallidas.append("%s (%s)" % (c.get("name", "?"), c.get("conclusion")))
        if len(corridas) < 100:
            break
        pagina += 1
    combinado = gh_api("repos/%s/commits/%s/status" % (REPO, sha))
    for s in combinado.get("statuses", []):
        total += 1
        if s.get("state") == "pending":
            pendientes.append(s.get("context", "?"))
        elif s.get("state") != "success":
            fallidas.append("%s (%s)" % (s.get("context", "?"), s.get("state")))
    aviso = ("; aviso, no frena: " + ", ".join(avisos)) if avisos else ""
    if fallidas:
        return False, "revisiones con fallas: " + ", ".join(fallidas) + aviso
    if pendientes:
        return False, "revisiones sin terminar: " + ", ".join(pendientes) + aviso
    base = "%d revisiones bien" % total if total else "sin pruebas automáticas en GitHub (las hace la batería al publicar)"
    return True, base + aviso


def revisar_pr(numero: int) -> Tuple[bool, str, dict]:
    pr = gh_api("repos/%s/pulls/%d" % (REPO, numero))
    if pr.get("state") != "open":
        return False, "ya no está abierto (%s)" % ("unido" if pr.get("merged") else "cerrado"), pr
    if pr.get("draft"):
        return False, "es borrador", pr
    if pr.get("base", {}).get("ref") != "main":
        return False, "no va a main (va a %s)" % pr["base"]["ref"], pr
    if pr.get("mergeable") is None:
        return False, "GitHub todavía está calculando si se puede unir; corra esto de nuevo en un minuto", pr
    if not pr.get("mergeable"):
        return False, "tiene conflictos con main", pr
    if pr.get("mergeable_state") in ("blocked", "dirty"):
        return False, "GitHub no deja unirlo (estado %s)" % pr["mergeable_state"], pr
    ok, detalle = estado_revisiones(pr["head"]["sha"])
    return ok, detalle, pr


def revisar_carpeta(carpeta: Path) -> None:
    """Antes de unir nada: la carpeta debe ser cattleya-erp, en main y sin cambios."""
    if correr(["git", "rev-parse", "--is-inside-work-tree"], carpeta).returncode != 0:
        raise Alto("%s no es una carpeta de git. Abra en VS Code la carpeta de cattleya-erp." % carpeta)
    url = correr(["git", "remote", "get-url", "origin"], carpeta).stdout.strip()
    if "cattleya-erp" not in url:
        raise Alto("Esta carpeta no es cattleya-erp (origin = %s)." % url)
    rama = correr(["git", "branch", "--show-current"], carpeta).stdout.strip()
    if rama != "main":
        raise Alto("La carpeta está en la rama %s. Cámbiela a main: git switch main" % rama)
    if correr(["git", "status", "--porcelain"], carpeta).stdout.strip():
        raise Alto("La carpeta tiene cambios sin guardar. Guárdelos o descártelos antes de publicar.")
    if not (carpeta / "scripts" / "publicar.py").exists():
        raise Alto("No encuentro scripts/publicar.py en %s." % carpeta)


def poner_carpeta_al_dia(carpeta: Path) -> None:
    r = correr(["git", "pull", "--ff-only", "origin", "main"], carpeta)
    if r.returncode != 0:
        raise Alto("No se pudo poner main al día: " + (r.stderr.strip().splitlines() or ["?"])[-1])
    print("Carpeta local al día con main:", correr(["git", "log", "-1", "--format=%h %s"], carpeta).stdout.strip())


def main() -> int:
    ap = argparse.ArgumentParser(description="Une los PR listos de cattleya-erp y publica.")
    ap.add_argument("--revisar", action="store_true", help="solo mira; no une ni publica")
    ap.add_argument("--sin-publicar", action="store_true", help="une los PR listos, sin publicar")
    ap.add_argument("--carpeta", default=".", help="carpeta de cattleya-erp (por defecto, la actual)")
    a = ap.parse_args()
    carpeta = Path(a.carpeta).expanduser().resolve()

    try:
        if correr(["gh", "auth", "status"]).returncode == 127:
            raise Alto("Falta la orden gh. Instálela con: brew install gh, y luego: gh auth login")
        if not a.revisar and not a.sin_publicar:
            revisar_carpeta(carpeta)
        abiertos = gh_api("repos/%s/pulls?state=open&per_page=100" % REPO) or []
        listos = []
        print("\nPR abiertos en %s: %d" % (REPO, len(abiertos)))
        for p in sorted(abiertos, key=lambda x: x["number"]):
            ok, detalle, pr = revisar_pr(p["number"])
            print("  %s #%d %s\n      %s" % ("LISTO   " if ok else "NO LISTO", p["number"], p["title"], detalle))
            if ok:
                listos.append(pr)

        if a.revisar:
            print("\nModo revisar: no se unió nada.")
            if (carpeta / "scripts" / "publicar.py").exists():
                print("Estado de la publicación (publicar.py --revisar):\n")
                return subprocess.run([sys.executable, "scripts/publicar.py", "--revisar"], cwd=str(carpeta)).returncode
            return 0

        if listos:
            print("\nSe van a unir a main estos %d PR:" % len(listos))
            for pr in listos:
                print("  #%d %s" % (pr["number"], pr["title"]))
            if input("\nEscriba UNIR para seguir (cualquier otra cosa cancela): ").strip() != "UNIR":
                print("Cancelado. No se unió nada.")
                return 1
            for pr in listos:
                gh_api("repos/%s/pulls/%d/merge" % (REPO, pr["number"]), "-X", "PUT",
                       "-f", "merge_method=merge", "-f", "sha=%s" % pr["head"]["sha"])
                print("  Unido #%d" % pr["number"])
        else:
            print("\nNo hay PR listos para unir.")

        if a.sin_publicar:
            print("\nListo. No se publicó (--sin-publicar).")
            return 0

        poner_carpeta_al_dia(carpeta)
        print("\nSigue scripts/publicar.py: corre la batería si falta y le pedirá escribir PUBLICAR.\n")
        return subprocess.run([sys.executable, "scripts/publicar.py"], cwd=str(carpeta)).returncode
    except Alto as e:
        print("\nAlto: %s" % e)
        return 2
    except EOFError:
        print("\nNo se recibió respuesta. No se unió nada.")
        return 1
    except KeyboardInterrupt:
        print("\nDetenido. Lo que ya se unió queda unido; no se publicó nada después de este punto.")
        return 130


if __name__ == "__main__":
    sys.exit(main())
