#!/usr/bin/env bash
# Menjalankan inbox-wa di Mac sebagai server.
#   bash start-local.sh            (pasang / jalankan / update)
#   bash start-local.sh backup     (simpan salinan database ke folder backups/)
#   bash start-local.sh stop       (hentikan)
set -euo pipefail
cd "$(dirname "$0")"
# Nama proyek Docker bisa dikunci di .env.local (COMPOSE_PROJECT_NAME), supaya data tetap sama walau folder pindah.
PROJECT="$(grep -E '^COMPOSE_PROJECT_NAME=' .env.local 2>/dev/null | head -1 | cut -d= -f2 || true)"
C="docker compose ${PROJECT:+-p $PROJECT} -f docker-compose.local.yml --env-file .env.local"
# Mac dengan chip Apple (M1/M2/M3/M4) butuh image WAHA versi ARM.
if [ "$(uname -m)" = "arm64" ]; then export WAHA_IMAGE="${WAHA_IMAGE:-devlikeapro/waha:gows-arm}"; fi

ok()   { echo -e "\033[32m✓ $*\033[0m"; }
warn() { echo -e "\033[33m! $*\033[0m"; }
fail() { echo -e "\033[31m✗ $*\033[0m"; exit 1; }

command -v docker >/dev/null 2>&1 || fail "Docker Desktop belum terpasang: https://www.docker.com/products/docker-desktop/"
docker info >/dev/null 2>&1 || fail "Docker Desktop belum jalan. Buka aplikasinya dulu, tunggu sampai ikon paus berhenti bergerak."

case "${1:-start}" in
  stop) $C down; ok "Dihentikan. Data tetap tersimpan."; exit 0 ;;
  backup)
    mkdir -p backups
    f="backups/inbox-$(date +%Y%m%d-%H%M).db"
    $C exec -T app node -e "const {DatabaseSync}=require('node:sqlite');require('fs').rmSync('/tmp/b.db',{force:true});new DatabaseSync('/data/inbox.db').exec(\"VACUUM INTO '/tmp/b.db'\")"
    $C cp app:/tmp/b.db "$f"
    ok "Backup: $f"; exit 0 ;;
esac

if [ ! -f .env.local ]; then
  echo "== Pemasangan pertama"
  echo "Buat akun Super Admin. Pengguna lain (CS, supervisor, dll.) ditambahkan nanti dari menu Pengguna & Role."
  read -rp "Nama Super Admin: " ADMIN_NAME
  read -rsp "Password (minimal 6 karakter): " ADMIN_PASS; echo
  umask 077
  cat > .env.local <<ENV
SUPERADMIN=${ADMIN_NAME}:${ADMIN_PASS}
APP_SECRET=$(openssl rand -hex 32)
WAHA_API_KEY=$(openssl rand -hex 24)
WEBHOOK_TOKEN=$(openssl rand -hex 24)
BLAST_PER_HOUR=10
BLAST_HOURS=8-20
BLAST_COOLDOWN_DAYS=7
ENV
  ok ".env.local dibuat"
fi

echo "== Menjalankan (pertama kali butuh beberapa menit untuk mengunduh WAHA)"
# Ambil WAHA versi terbaru: versi lama lebih sering terputus dari WhatsApp. Sesi tetap tersimpan.
$C pull waha || echo "(Lewati update WAHA: tidak bisa mengunduh, memakai versi yang ada.)"
$C up -d --build
sleep 6
$C ps

LAN_IP="$(ipconfig getifaddr en0 2>/dev/null || ipconfig getifaddr en1 2>/dev/null || true)"
cat <<MSG

Siap.
  Di Mac ini:            http://localhost:8080
  Dari HP/laptop lain
  di Wi-Fi yang sama:    http://${LAN_IP:-IP-MAC-ANDA}:8080

Supaya tetap jalan:
  - Colokkan charger, dan cegah Mac tidur:  caffeinate -dimsu &
    (atau System Settings > Battery > Options > "Prevent automatic sleeping on power adapter")
  - Docker Desktop > Settings > General > centang "Start Docker Desktop when you sign in"

Akses dari luar Wi-Fi (opsional): lihat bagian Cloudflare Tunnel di DEPLOY.md
MSG
