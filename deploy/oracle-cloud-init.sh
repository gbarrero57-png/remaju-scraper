#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
# cloud-init para Oracle Cloud Always Free (Ubuntu 22.04/24.04, ARM o AMD)
#
# Pégalo en: Instancia → Crear → "Mostrar opciones avanzadas" → Cloud-init.
# Al terminar, entra por SSH, edita /opt/remaju-scraper/.env y ejecuta:
#   cd /opt/remaju-scraper && docker compose up -d --build
# ─────────────────────────────────────────────────────────────────────────────
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive

# 1. Docker + git
apt-get update
apt-get install -y ca-certificates curl gnupg git
install -m 0755 -d /etc/apt/keyrings
curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
chmod a+r /etc/apt/keyrings/docker.asc
. /etc/os-release
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu ${VERSION_CODENAME} stable" \
  > /etc/apt/sources.list.d/docker.list
apt-get update
apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
systemctl enable --now docker
usermod -aG docker ubuntu || true

# 2. Repositorio
mkdir -p /opt
cd /opt
if [ ! -d remaju-scraper ]; then
  git clone https://github.com/gbarrero57-png/remaju-scraper.git
fi
cd remaju-scraper
[ -f .env ] || cp .env.example .env

# 3. Firewall local (Oracle Ubuntu usa iptables; abrir 80/443)
iptables -I INPUT -p tcp --dport 80 -j ACCEPT || true
iptables -I INPUT -p tcp --dport 443 -j ACCEPT || true
if command -v netfilter-persistent >/dev/null 2>&1; then
  netfilter-persistent save || true
else
  echo "iptables-persistent iptables-persistent/autosave_v4 boolean true" | debconf-set-selections || true
  echo "iptables-persistent iptables-persistent/autosave_v6 boolean true" | debconf-set-selections || true
  apt-get install -y iptables-persistent || true
  netfilter-persistent save || true
fi

echo
echo "============================================================"
echo " Listo. Siguiente:"
echo "   1) Edita /opt/remaju-scraper/.env (secretos + DOMAIN)"
echo "   2) cd /opt/remaju-scraper && docker compose up -d --build"
echo "   3) Verifica: curl https://<DOMAIN>/health"
echo "============================================================"
