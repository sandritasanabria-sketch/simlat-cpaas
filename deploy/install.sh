#!/usr/bin/env bash
# Instala la plataforma en un servidor Ubuntu 22.04/24.04 limpio (AWS EC2, Database Mart u otro VPS).
# Uso, con el repositorio ya clonado (ver docs/DESPLIEGUE.md):
#   sudo DOMAIN=sms.tu-dominio.co bash deploy/install.sh
set -euo pipefail

: "${DOMAIN:?Indica el dominio: sudo DOMAIN=sms.tu-dominio.co bash install.sh}"
REPO_DIR="${REPO_DIR:-/opt/simlat-cpaas}"

if [ "$(id -u)" -ne 0 ]; then echo "Ejecuta con sudo"; exit 1; fi

echo "==> Memoria de intercambio (swap) de 2 GB si no existe"
if ! swapon --show | grep -q .; then
  fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
  echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

echo "==> Docker"
if ! command -v docker >/dev/null; then
  apt-get update -y
  apt-get install -y ca-certificates curl git
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
  chmod a+r /etc/apt/keyrings/docker.asc
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo "$VERSION_CODENAME") stable" \
    > /etc/apt/sources.list.d/docker.list
  apt-get update -y
  apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
fi

echo "==> Código en $REPO_DIR"
if [ ! -d "$REPO_DIR/.git" ]; then
  if [ -d "$(dirname "$0")/../.git" ]; then
    REPO_DIR="$(cd "$(dirname "$0")/.." && pwd)"
  else
    echo "Clona primero el repositorio en $REPO_DIR (es privado; ver docs/DESPLIEGUE.md)"; exit 1
  fi
fi
cd "$REPO_DIR/deploy"

if [ ! -f .env ]; then
  echo "==> Generando deploy/.env con claves aleatorias"
  rand() { openssl rand -hex 24; }
  sed -e "s|^DOMAIN=.*|DOMAIN=$DOMAIN|" \
      -e "s|^POSTGRES_PASSWORD=.*|POSTGRES_PASSWORD=$(rand)|" \
      -e "s|^RABBITMQ_PASSWORD=.*|RABBITMQ_PASSWORD=$(rand)|" \
      -e "s|^ADMIN_TOKEN=.*|ADMIN_TOKEN=$(rand)|" \
      .env.example > .env
  chmod 600 .env
fi
mkdir -p backups

echo "==> Construyendo y arrancando (con el simulador SMPP hasta tener proveedor real)"
docker compose -f docker-compose.prod.yml --profile simulador up -d --build

echo
echo "Listo. En unos minutos: https://$DOMAIN"
echo "Panel de administración: https://$DOMAIN/administracion"
echo "Token de administración (guárdalo en un lugar seguro):"
grep '^ADMIN_TOKEN=' .env | cut -d= -f2
