#!/usr/bin/env bash
# Backup MAC Inbox di VPS: database (konsisten walau WAL aktif) + sesi WhatsApp.
#   cd /opt/inbox-wa && bash backup-vps.sh            # simpan 14 backup terakhir
#   KEEP=30 bash backup-vps.sh                         # simpan 30
# Cron harian 02:15:  15 2 * * * cd /opt/inbox-wa && bash backup-vps.sh >> /var/log/inbox-backup.log 2>&1
# Hasil di /opt/inbox-wa/data/backups (hanya root & container). Berisi data pasien: jangan disalin keluar
# server kecuali untuk pemulihan, dan hapus salinan sementara setelah dipakai.
set -euo pipefail
cd "$(dirname "$0")"
KEEP="${KEEP:-14}"
ok()   { echo -e "\033[32m✓ $*\033[0m"; }
fail() { echo -e "\033[31m✗ $*\033[0m"; exit 1; }

docker compose ps --status running --services 2>/dev/null | grep -q '^app$' || fail "Container app tidak jalan."
STAMP="$(date +%Y%m%d-%H%M)"
mkdir -p data/backups && chown 1000:1000 data/backups && chmod 700 data/backups

DB="inbox-$STAMP.db"
docker compose exec -T -e NODE_NO_WARNINGS=1 app node -e "
const {DatabaseSync}=require('node:sqlite'); const fs=require('fs');
const out='/data/backups/$DB'; fs.rmSync(out,{force:true});
new DatabaseSync('/data/inbox.db').exec(\"VACUUM INTO '\"+out+\"'\");
const chk=new DatabaseSync(out,{readOnly:true}).prepare('PRAGMA integrity_check').get();
if(Object.values(chk)[0]!=='ok'){console.error('integrity_check gagal');process.exit(1)}
" || fail "Backup database gagal."
ok "Database: data/backups/$DB ($(du -h "data/backups/$DB" | cut -f1), integrity ok)"

if [ -d waha/sessions ]; then
  tar czf "data/backups/waha-sessions-$STAMP.tgz" -C waha sessions
  chmod 600 "data/backups/waha-sessions-$STAMP.tgz"
  ok "Sesi WhatsApp: data/backups/waha-sessions-$STAMP.tgz"
fi

# Rotasi: simpan KEEP terbaru untuk masing-masing jenis.
ls -1t data/backups/inbox-2*.db 2>/dev/null | tail -n +$((KEEP+1)) | xargs -r rm -f
ls -1t data/backups/waha-sessions-*.tgz 2>/dev/null | tail -n +$((KEEP+1)) | xargs -r rm -f
ok "Disimpan $KEEP backup terakhir"
