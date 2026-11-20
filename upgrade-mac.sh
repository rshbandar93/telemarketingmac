#!/usr/bin/env bash
# Upgrade MAC Inbox di Mac ke versi di folder ini, tanpa kehilangan data dan sesi WhatsApp.
#   bash upgrade-mac.sh
# Yang dilakukan:
#   1. Mencari MAC Inbox yang sedang jalan (boleh dari folder lain, misalnya Downloads/inbox-wa).
#   2. Backup database ke folder backups/ di sini.
#   3. Menyalin .env.local dari folder lama kalau di sini belum ada.
#   4. Menghentikan versi lama dan menjalankan versi ini dengan data (volume Docker) yang sama.
set -euo pipefail
cd "$(dirname "$0")"
HERE="$(pwd)"

ok()   { echo -e "\033[32m✓ $*\033[0m"; }
warn() { echo -e "\033[33m! $*\033[0m"; }
fail() { echo -e "\033[31m✗ $*\033[0m"; exit 1; }

command -v docker >/dev/null 2>&1 || fail "Docker Desktop belum terpasang."
docker info >/dev/null 2>&1 || fail "Docker Desktop belum jalan. Buka aplikasinya dulu, tunggu ikon paus berhenti bergerak, lalu jalankan lagi."

echo "== 1. Mencari MAC Inbox yang sedang jalan"
LINE="$(docker ps --filter "label=com.docker.compose.service=app" \
  --format '{{.Names}}|{{.Label "com.docker.compose.project"}}|{{.Label "com.docker.compose.project.working_dir"}}' | head -1 || true)"
CONTAINER="${LINE%%|*}"; REST="${LINE#*|}"; PROJ="${REST%%|*}"; OLD_DIR="${REST#*|}"
if [ -z "$LINE" ]; then
  CONTAINER=""; OLD_DIR=""
  # Tidak ada yang jalan: cari data lama dari nama volume Docker.
  PROJ="$(docker volume ls --format '{{.Name}}' | grep -E '_inbox_data$' | head -1 | sed 's/_inbox_data$//' || true)"
  if [ -n "$PROJ" ]; then warn "Tidak ada yang jalan, tapi ada data lama dengan nama proyek \"$PROJ\". Data itu yang dipakai."
  else warn "Tidak ada MAC Inbox lama. Ini akan menjadi pemasangan baru."; fi
else
  ok "Ketemu: proyek \"$PROJ\" dari folder: $OLD_DIR"
fi

mkdir -p backups
if [ -n "$CONTAINER" ]; then
  echo "== 2. Backup database"
  f="backups/inbox-sebelum-upgrade-$(date +%Y%m%d-%H%M).db"
  docker exec "$CONTAINER" node -e "const {DatabaseSync}=require('node:sqlite');require('fs').rmSync('/tmp/b.db',{force:true});new DatabaseSync('/data/inbox.db').exec(\"VACUUM INTO '/tmp/b.db'\")"
  docker cp "$CONTAINER:/tmp/b.db" "$f"
  ok "Backup: $HERE/$f"
fi

echo "== 3. Pengaturan (.env.local)"
if [ -n "$PROJ" ] && [ ! -f .env.local ] && { [ -z "$OLD_DIR" ] || [ ! -f "$OLD_DIR/.env.local" ]; }; then
  fail "Ada data lama (proyek \"$PROJ\"), tapi .env.local lamanya tidak ketemu. Salin .env.local dari folder lama ke $HERE, lalu jalankan lagi."
fi
if [ ! -f .env.local ] && [ -n "$OLD_DIR" ] && [ -f "$OLD_DIR/.env.local" ]; then
  cp "$OLD_DIR/.env.local" .env.local && chmod 600 .env.local
  ok "Disalin dari $OLD_DIR/.env.local"
elif [ -f .env.local ]; then
  ok "Memakai .env.local yang sudah ada di folder ini"
else
  warn "Belum ada .env.local. Script berikutnya akan menanyakan akun Super Admin."
fi
# Pakai nama proyek lama supaya volume data dan sesi WhatsApp yang sama dipakai lagi.
if [ -n "$PROJ" ] && [ -f .env.local ] && ! grep -q '^COMPOSE_PROJECT_NAME=' .env.local; then
  echo "COMPOSE_PROJECT_NAME=$PROJ" >> .env.local
  ok "Nama proyek Docker tetap \"$PROJ\" (data lama dipakai)"
fi

if [ -n "$CONTAINER" ] && [ -n "$OLD_DIR" ] && [ "$OLD_DIR" != "$HERE" ]; then
  echo "== 4. Menghentikan versi lama di $OLD_DIR"
  ( cd "$OLD_DIR" && docker compose -p "$PROJ" -f docker-compose.local.yml --env-file .env.local down ) \
    || docker compose -p "$PROJ" down
  ok "Versi lama dihentikan (data tetap tersimpan)"
fi

echo "== 5. Menjalankan versi baru"
bash "$HERE/start-local.sh"
echo
ok "Upgrade selesai. Buka http://localhost:8080 dan cek titik status WA hijau."
echo "Mulai sekarang jalankan / update dari folder ini: $HERE"
