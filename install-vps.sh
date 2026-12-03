#!/usr/bin/env bash
# Pemasangan inbox-wa di VPS Ubuntu. Jalankan sebagai root dari folder proyek:
#   cd /opt/inbox-wa && bash install-vps.sh
# Aman dijalankan ulang: .env yang sudah ada tidak ditimpa.
set -euo pipefail
cd "$(dirname "$0")"

ok()   { echo -e "\033[32m✓ $*\033[0m"; }
warn() { echo -e "\033[33m! $*\033[0m"; }
fail() { echo -e "\033[31m✗ $*\033[0m"; exit 1; }

[ "$(id -u)" -eq 0 ] || fail "Jalankan sebagai root (atau pakai sudo)."
grep -qi ubuntu /etc/os-release 2>/dev/null || warn "Script ini diuji untuk Ubuntu 22.04/24.04."

# Update: backup dulu kalau aplikasi sedang jalan (database + sesi WhatsApp, lihat backup-vps.sh).
if command -v docker >/dev/null 2>&1 && [ -f data/inbox.db ] && docker compose ps --status running --services 2>/dev/null | grep -q '^app$'; then
  echo "== 0/6 Backup sebelum update"
  bash backup-vps.sh || fail "Backup gagal. Update dibatalkan, versi lama tetap jalan."
fi

echo "== 1/6 Docker"
if ! command -v docker >/dev/null 2>&1; then
  curl -fsSL https://get.docker.com | sh
fi
docker compose version >/dev/null 2>&1 || fail "Docker Compose tidak tersedia."
ok "Docker $(docker --version | awk '{print $3}' | tr -d ,)"

echo "== 2/6 Firewall"
if command -v ufw >/dev/null 2>&1; then
  ufw allow OpenSSH >/dev/null; ufw allow 80/tcp >/dev/null; ufw allow 443/tcp >/dev/null
  ufw --force enable >/dev/null
  ok "Port terbuka: SSH, 80, 443"
else
  warn "ufw tidak ada. Pastikan port 80 dan 443 terbuka di firewall penyedia VPS."
fi

echo "== 3/6 Konfigurasi (.env)"
if [ -f .env ]; then
  ok ".env sudah ada, dipakai apa adanya"
else
  read -rp "Domain untuk aplikasi (contoh inbox.namaklinik.id): " DOMAIN
  [ -n "$DOMAIN" ] || fail "Domain wajib diisi."
  echo "Buat akun Super Admin. Pengguna lain ditambahkan dari menu Pengguna & Role."
  read -rp "Nama Super Admin: " ADMIN_NAME
  read -rsp "Password (minimal 6 karakter): " ADMIN_PASS; echo
  umask 077
  cat > .env <<EOF
DOMAIN=${DOMAIN}
SUPERADMIN=${ADMIN_NAME}:${ADMIN_PASS}
APP_SECRET=$(openssl rand -hex 32)
WAHA_API_KEY=$(openssl rand -hex 24)
WEBHOOK_TOKEN=$(openssl rand -hex 24)
BLAST_PER_HOUR=10
BLAST_HOURS=8-20
BLAST_COOLDOWN_DAYS=7
EOF
  ok ".env dibuat (hanya bisa dibaca root)"
fi
DOMAIN="$(grep '^DOMAIN=' .env | cut -d= -f2)"

echo "== 4/6 Cek DNS"
PUBLIC_IP="$(curl -fsS https://api.ipify.org || true)"
DNS_IP="$(getent ahostsv4 "$DOMAIN" | awk 'NR==1{print $1}' || true)"
if [ -n "$PUBLIC_IP" ] && [ "$PUBLIC_IP" = "$DNS_IP" ]; then
  ok "$DOMAIN mengarah ke VPS ini ($PUBLIC_IP)"
else
  warn "$DOMAIN mengarah ke '${DNS_IP:-tidak ada}', IP VPS ini '${PUBLIC_IP:-tidak diketahui}'."
  warn "HTTPS baru jalan setelah A record domain diarahkan ke IP VPS. Aplikasi tetap dipasang."
fi

echo "== 5/6 Folder data"
mkdir -p data waha/sessions waha/media
chown 1000:1000 data
ok "data/, waha/ siap"

echo "== 6/6 Menjalankan"
if [ "$(uname -m)" = "aarch64" ]; then export WAHA_IMAGE="${WAHA_IMAGE:-devlikeapro/waha:gows-arm}"; fi
docker compose up -d --build
sleep 8
docker compose ps
if docker compose ps --status running --services | grep -q '^app$'; then
  ok "Aplikasi jalan"
else
  warn "Aplikasi belum jalan. Lihat log: docker compose logs app"
fi

cat <<MSG

Selesai. Langkah berikutnya:
  1. Buka https://${DOMAIN}  (sertifikat HTTPS bisa butuh 1-2 menit pertama kali)
  2. Login sebagai admin, klik status WA, scan QR dari WhatsApp Business di HP
  3. Kirim chat tes "Halo #TES01" dari nomor lain

Log:     docker compose logs -f app
Update:  bash install-vps.sh   (setelah file baru di-upload; backup otomatis dulu)
Backup:  bash backup-vps.sh   (pasang cron harian, lihat isi script)
MSG
