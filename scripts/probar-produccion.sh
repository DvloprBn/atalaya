#!/bin/sh
# Levanta la producción REAL (docker-compose.prod.yml) con secretos de un solo uso, la recorre y la borra.
#   ./scripts/preparar-ejemplos.sh && ./scripts/probar-produccion.sh
#   DEJAR=1 ./scripts/probar-produccion.sh      # no la borra (para escanearla); para borrarla: --borrar
# Usa un nombre de proyecto propio (atalaya-prueba) y se NIEGA a correr si ya hay secrets/ o .env.prod:
# al terminar borra volúmenes y secretos, y eso jamás debe tocar una instalación de verdad.
set -eu
cd "$(dirname "$0")/.."

PUERTO=3090
export MAILPIT_PORT="${MAILPIT_PORT:-8196}"
compose() { docker compose -p atalaya-prueba -f docker-compose.prod.yml -f docker-compose.prod-prueba.yml --env-file .env.prod "$@"; }
borrar() {
  [ -e .env.prod ] && grep -q '^# DESECHABLE' .env.prod || { echo "No hay un stack desechable que borrar."; return 0; }
  compose down -v --remove-orphans
  rm -rf secrets .env.prod
}

if [ "${1:-}" = "--borrar" ]; then borrar; exit 0; fi
if [ -e secrets ] || [ -e .env.prod ]; then
  echo "Ya existen secrets/ o .env.prod: este guion solo corre en limpio." >&2; exit 1
fi

cat > .env.prod <<FIN
# DESECHABLE: lo creó scripts/probar-produccion.sh
POSTGRES_USER=atalaya
POSTGRES_DB=atalaya
APP_ORIGIN=http://127.0.0.1:$PUERTO
MAIL_FROM=Atalaya <no-reply@example.com>
ATALAYA_PORT=$PUERTO
FIN
[ "${DEJAR:-}" = "1" ] || trap borrar EXIT
SMTP_URL=smtp://mailpit:1025 ./scripts/crear-secretos.sh
compose up -d --build
python3 scripts/recorrido_produccion.py "http://127.0.0.1:$PUERTO" "http://127.0.0.1:$MAILPIT_PORT"
