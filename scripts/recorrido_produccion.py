"""Recorrido de la producción desechable: que funcione de punta a punta y que el endurecimiento siga puesto.

Lo llama scripts/probar-produccion.sh. Solo biblioteca estándar. Las cookies se manejan a mano porque son Secure
y aquí se habla HTTP con 127.0.0.1 (el TLS llega al desplegar).
"""

import json
import re
import secrets
import subprocess
import sys
import time
import urllib.error
import urllib.request

BASE, MAIL = sys.argv[1], sys.argv[2]
cookies: dict[str, str] = {}
failures = 0


def check(name: str, ok: bool) -> None:
    global failures
    failures += 0 if ok else 1
    print(f"  {'✔' if ok else '✘'} {name}", flush=True)


def call(method: str, path: str, body=None, content_type="application/json", base=BASE):
    headers = {"Origin": BASE} if base == BASE else {}
    if cookies:
        headers["Cookie"] = "; ".join(f"{k}={v}" for k, v in cookies.items())
    if body is not None:
        headers["Content-Type"] = content_type
        if content_type == "application/json":
            body = json.dumps(body).encode()
    request = urllib.request.Request(base + path, data=body, headers=headers, method=method)
    try:
        response = urllib.request.urlopen(request, timeout=20)
    except urllib.error.HTTPError as error:
        response = error
    except OSError:
        return 0, {}, b""
    for header in response.headers.get_all("Set-Cookie") or []:
        name, _, value = header.split(";")[0].partition("=")
        cookies[name] = value
    return response.status, response.headers, response.read()


def wait(fetch, done, seconds=90):
    """Repite `fetch` hasta que `done` diga que sí o se acabe el tiempo; devuelve lo último leído."""
    deadline = time.time() + seconds
    while True:
        value = fetch()
        if done(value) or time.time() > deadline:
            return value
        time.sleep(1)


def get_json(path: str, base=BASE):
    status, _, raw = call("GET", path, base=base)
    return json.loads(raw) if status == 200 else {}


def docker(*args: str) -> str:
    return subprocess.run(["docker", *args], capture_output=True, text=True, check=False).stdout.strip()


def journey() -> None:
    health = wait(lambda: get_json("/api/health"), lambda h: h.get("status") == "ok", 180)
    check("salud: base, Redis y worker", health.get("status") == "ok")
    check("la demo está encendida", get_json("/api/demo").get("enabled") is True)

    status, headers, _ = call("GET", "/")
    check("la portada responde con CSP en BLOQUEO y con nonce", status == 200 and "'nonce-" in (headers.get("Content-Security-Policy") or ""))
    _, headers, _ = call("GET", "/api/health")
    check("la API lleva CSP «nada de nada» y no-store", "default-src 'none'" in (headers.get("Content-Security-Policy") or "") and headers.get("Cache-Control") == "no-store")
    check("no anuncia el servidor", not headers.get("Server") and not headers.get("X-Powered-By"))

    email, password = "recorrido@example.com", secrets.token_urlsafe(24)
    status, _, _ = call("POST", "/api/auth/register", {"email": email, "password": password})
    check("registro aceptado", status == 202)
    messages = wait(lambda: get_json("/api/v1/messages", MAIL).get("messages") or [], bool)
    check("llegó el correo de verificación", bool(messages))
    if not messages:
        return
    text = get_json(f"/api/v1/message/{messages[0]['ID']}", MAIL).get("Text", "")
    token = re.search(r"token=([A-Za-z0-9_-]+)", text)
    status, _, _ = call("POST", "/api/auth/verify-email", {"token": token.group(1) if token else ""})
    check("correo verificado", status == 200)
    status, _, _ = call("POST", "/api/auth/login", {"email": email, "password": password})
    check("entra y recibe sus cookies", status == 200 and len(cookies) == 2)

    boundary = secrets.token_hex(16)
    with open("datos-ejemplo/cafe-ventas.csv", "rb") as sample:
        data = sample.read()
    body = (
        f"--{boundary}\r\nContent-Disposition: form-data; name=\"noRealData\"\r\n\r\ntrue\r\n"
        f"--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"cafe.csv\"\r\nContent-Type: text/csv\r\n\r\n"
    ).encode() + data + f"\r\n--{boundary}--\r\n".encode()
    status, _, raw = call("POST", "/api/uploads", body, f"multipart/form-data; boundary={boundary}")
    check("sube el archivo de ejemplo", status == 202)
    if status != 202:
        return
    upload_id = json.loads(raw)["id"]
    upload = wait(lambda: get_json(f"/api/uploads/{upload_id}"), lambda u: u.get("status") in ("accepted", "rejected"))
    check("el worker lo acepta", upload.get("status") == "accepted")

    status, _, raw = call("POST", "/api/analyses", {"uploadId": upload_id})
    check("empieza el análisis", status == 202)
    if status != 202:
        return
    path = f"/api/analyses/{json.loads(raw)['id']}"
    analysis = wait(lambda: get_json(path), lambda a: a.get("status") in ("awaiting_mapping", "failed"))
    check("vista previa lista", analysis.get("status") == "awaiting_mapping")
    call("PUT", f"{path}/mapping", (analysis.get("preview") or {}).get("suggested"))
    analysis = wait(lambda: get_json(path), lambda a: a.get("status") in ("done", "failed"))
    check("análisis terminado", analysis.get("status") == "done")
    status, _, raw = call("GET", f"{path}/export/clean")
    check("exporta el CSV limpio", status == 200 and len(raw) > 100)
    status, _, _ = call("POST", "/api/auth/logout")
    check("cierra sesión", status == 204)


def hardening() -> None:
    ids = docker("ps", "-q", "--filter", "label=com.docker.compose.project=atalaya-prueba").split()
    for container in ids:
        info = json.loads(docker("inspect", container))[0]
        service = info["Config"]["Labels"]["com.docker.compose.service"]
        if service == "mailpit":
            continue
        check(f"{service}: disco de solo lectura", info["HostConfig"]["ReadonlyRootfs"])
        ports = info["HostConfig"]["PortBindings"] or {}
        expected = service == "caddy"
        check(f"{service}: {'solo en 127.0.0.1' if expected else 'sin puertos publicados'}",
              all(b["HostIp"] == "127.0.0.1" for v in ports.values() for b in v) and bool(ports) == expected)
        env = " ".join(info["Config"]["Env"] or [])
        check(f"{service}: ninguna contraseña en el entorno", not re.search(r"(PASSWORD|SECRET|_KEY|DATABASE_URL|REDIS_URL|SMTP_URL)=", env))


journey()
hardening()
print("Todo en orden" if not failures else f"FALLÓ: {failures} comprobación(es)")
sys.exit(1 if failures else 0)
