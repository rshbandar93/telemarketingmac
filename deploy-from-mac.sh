#!/usr/bin/env bash
# Upload proyek dari Mac ke VPS, lalu pasang atau update.
#   bash deploy-from-mac.sh root@IP_VPS
# Pemasangan pertama akan menanyakan domain dan akun di layar.
set -euo pipefail
TARGET="${1:-}"
[ -n "$TARGET" ] || { echo "Pakai: bash deploy-from-mac.sh root@IP_VPS"; exit 1; }
cd "$(dirname "$0")"

echo "== Upload ke $TARGET:/opt/inbox-wa"
ssh "$TARGET" "mkdir -p /opt/inbox-wa"
rsync -az --delete \
  --exclude node_modules --exclude 'app/data' --exclude data --exclude waha --exclude waha-dev \
  --exclude .env --exclude .env.local --exclude backups --exclude 'app/.env.dev' --exclude .git --exclude .DS_Store \
  ./ "$TARGET:/opt/inbox-wa/"

echo "== Pasang / update di VPS"
ssh -t "$TARGET" "cd /opt/inbox-wa && bash install-vps.sh"
