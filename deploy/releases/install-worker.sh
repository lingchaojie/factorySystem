#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
if [[ "$EUID" -ne 0 ]]; then
  echo "Run this installer as root." >&2
  exit 1
fi
if [[ ! -f "$root/deploy/production/.env.production" ]]; then
  echo "Missing the existing production environment file." >&2
  exit 1
fi

install -d -m 0700 /etc/factory-release /var/lib/factory-release
install -d -m 0755 /usr/local/lib/factory-release
install -m 0644 "$root/deploy/releases/worker.py" /usr/local/lib/factory-release/worker.py
install -m 0644 "$root/deploy/releases/factory-release.service" /etc/systemd/system/factory-release.service

if [[ ! -e /etc/factory-release/worker.env ]]; then
  umask 077
  cat > /etc/factory-release/worker.env <<EOF
FACTORY_RELEASE_ROOT="$root"
FACTORY_RELEASE_STATE=/var/lib/factory-release
FACTORY_RELEASE_REPO=lingchaojie/factorySystem
FACTORY_RELEASE_HEALTH_URL=http://127.0.0.1:18080
EOF
fi

systemctl daemon-reload
systemctl enable --now factory-release.service
