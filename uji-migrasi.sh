#!/usr/bin/env bash
# Uji migrasi database versi di folder ini terhadap SALINAN database yang sedang jalan.
# Tidak mengubah aplikasi yang sedang jalan maupun datanya.
#   bash uji-migrasi.sh
# Hasil: laporan di backups/uji-migrasi-<waktu>/laporan.json, baris terakhir LULUS atau GAGAL.
set -euo pipefail
cd "$(dirname "$0")"

ok()   { echo -e "\033[32m✓ $*\033[0m"; }
fail() { echo -e "\033[31m✗ $*\033[0m"; exit 1; }

docker info >/dev/null 2>&1 || fail "Docker belum jalan (Mac: buka Docker Desktop; VPS: systemctl start docker)."
CONTAINER="$(docker ps --filter "label=com.docker.compose.service=app" --format '{{.Names}}' | head -1 || true)"
[ -n "$CONTAINER" ] || fail "MAC Inbox tidak sedang jalan. Jalankan dulu supaya database bisa disalin."

STAMP="$(date +%Y%m%d-%H%M)"
DIR="backups/uji-migrasi-$STAMP"
mkdir -p "$DIR"

echo "== 1. Salin database yang sedang jalan (konsisten WAL, VACUUM INTO)"
docker exec "$CONTAINER" node -e "const {DatabaseSync}=require('node:sqlite');require('fs').rmSync('/tmp/uji.db',{force:true});new DatabaseSync('/data/inbox.db').exec(\"VACUUM INTO '/tmp/uji.db'\")"
docker cp "$CONTAINER:/tmp/uji.db" "$DIR/salinan.db"
docker exec "$CONTAINER" rm -f /tmp/uji.db
ok "Salinan: $DIR/salinan.db"

echo "== 2. Build image versi baru (tidak menggantikan yang sedang jalan)"
docker build -q -t macinbox-uji-migrasi ./app >/dev/null
ok "Image macinbox-uji-migrasi siap"

echo "== 3. Jalankan migrasi pada salinan dan bandingkan"
docker run --rm --user 0 -e NODE_NO_WARNINGS=1 -v "$PWD/$DIR:/uji" macinbox-uji-migrasi \
  node scripts/verify-migration.mjs /uji/salinan.db /uji/kerja > "$DIR/laporan.json" || true
cat "$DIR/laporan.json"

if grep -q '"hasil": *"LULUS"' "$DIR/laporan.json"; then
  ok "LULUS. Laporan: $DIR/laporan.json"
else
  fail "GAGAL. Jangan upgrade dulu. Kirim $DIR/laporan.json (tanpa salinan.db) untuk dicek."
fi
echo "Salinan database berisi data pasien. Hapus folder $DIR setelah selesai dicek."
