#!/usr/bin/env bash
# Menyiapkan lingkungan development inbox-wa di macOS.
# Jalankan dari folder proyek:  bash setup-mac.sh
set -e
cd "$(dirname "$0")/app"

echo "== Cek Node.js"
if ! command -v node >/dev/null 2>&1; then
  echo "Node.js belum terpasang."
  if command -v brew >/dev/null 2>&1; then
    echo "Memasang Node.js lewat Homebrew..."
    brew install node
  else
    echo "Pasang dulu salah satu:"
    echo "  1) Installer resmi: https://nodejs.org (pilih versi LTS), atau"
    echo "  2) Homebrew: https://brew.sh lalu 'brew install node'"
    exit 1
  fi
fi
NODE_MAJOR=$(node -p 'process.versions.node.split(".")[0]')
NODE_MINOR=$(node -p 'process.versions.node.split(".")[1]')
if [ "$NODE_MAJOR" -lt 22 ] || { [ "$NODE_MAJOR" -eq 22 ] && [ "$NODE_MINOR" -lt 13 ]; }; then
  echo "Node.js $(node -v) terlalu lama. Butuh minimal 22.13 (disarankan 24 LTS)."
  echo "Update: 'brew upgrade node' atau unduh dari https://nodejs.org"
  exit 1
fi
echo "Node.js $(node -v) OK"

echo "== Pasang dependensi"
npm install

if [ ! -f .env.dev ]; then
  cp .env.dev.example .env.dev
  echo "== File app/.env.dev dibuat dari contoh"
fi

echo "== Cek Docker (opsional, hanya untuk mode WhatsApp sungguhan)"
if command -v docker >/dev/null 2>&1; then
  echo "Docker terpasang: $(docker --version)"
else
  echo "Docker belum terpasang. Mode A (tanpa WhatsApp) tetap bisa dipakai."
  echo "Untuk mode B, pasang Docker Desktop: https://www.docker.com/products/docker-desktop/"
fi

cat <<'MSG'

Siap. Buka 3 tab Terminal di folder app/:
  Tab 1:  npm run mock                 (WAHA tiruan)
  Tab 2:  npm run dev                  (aplikasi, restart otomatis saat kode diubah)
  Tab 3:  npm run simulate -- --seed   (isi chat contoh)

Lalu buka http://localhost:8080
  Admin: Rizky / admin123     CS: Rina / cs123, Dewi / cs123
MSG
