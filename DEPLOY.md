# Deploy

Ada dua pilihan tempat menjalankan aplikasi:

| | A. Di Mac Anda | B. Di VPS |
| --- | --- | --- |
| Biaya | Gratis | Sewa VPS bulanan + domain |
| Waktu pasang | ± 15 menit | ± 30 menit |
| Syarat | Mac selalu menyala, dicolok, tersambung internet | Tidak bergantung pada laptop |
| Akses CS | Wi-Fi yang sama, atau lewat Cloudflare Tunnel | Dari mana saja lewat https://domain |
| Cocok untuk | Uji coba / pilot 1–4 minggu | Pemakaian harian jangka panjang |

Sudah terpasang dan mau update ke versi baru? Lihat **[UPGRADE.md](UPGRADE.md)**.

Saran: mulai dari A untuk pilot. Pindah ke B setelah alurnya cocok. Data bisa dibawa lewat backup.

---

## A. Deploy di Mac

### Yang perlu disiapkan

1. **Docker Desktop**: unduh dari https://www.docker.com/products/docker-desktop/ (pilih Apple Silicon), pasang, lalu buka.
2. Proyek sudah diekstrak, misalnya di `~/Documents/inbox-wa`.

### Pasang dan jalankan

```bash
cd ~/Documents/inbox-wa
bash start-local.sh
```

Pertama kali, script menanyakan nama dan password admin serta daftar CS, lalu membuat `.env.local` dengan kunci acak. Setelah selesai, script menampilkan dua alamat:

- `http://localhost:8080` untuk dibuka di Mac ini.
- `http://192.168.x.x:8080` untuk HP atau laptop CS di Wi-Fi yang sama.

Lalu login sebagai admin, klik status WA, dan scan QR dari WhatsApp Business di HP.

### Supaya tetap jalan

- Colokkan charger.
- Cegah Mac tidur: System Settings → Battery → Options → aktifkan **Prevent automatic sleeping on power adapter when the display is off**. Atau jalankan `caffeinate -dimsu &` di Terminal.
- Docker Desktop → Settings → General → centang **Start Docker Desktop when you sign in**. Aplikasi akan ikut menyala sendiri setelah Mac restart.
- Jangan tutup layar MacBook kecuali tersambung ke monitor eksternal.

Kalau Mac sempat mati atau tidur, chat yang masuk selama itu tetap ada di HP, tapi bisa tidak tercatat di aplikasi. CS perlu mengecek HP untuk periode tersebut.

### Perintah harian

```bash
bash start-local.sh          # jalankan / update setelah kode diubah
bash start-local.sh backup   # simpan salinan database ke folder backups/
bash start-local.sh stop     # hentikan (data tetap aman)
docker compose -f docker-compose.local.yml --env-file .env.local logs -f app   # lihat log
```

### Akses dari luar Wi-Fi (opsional): Cloudflare Tunnel

Supaya CS bisa membuka aplikasi dari rumah atau dari HP dengan data seluler, tanpa mengubah router:

```bash
brew install cloudflared
cloudflared tunnel --url http://localhost:8080
```

Terminal akan menampilkan alamat seperti `https://kata-acak.trycloudflare.com`. Bagikan alamat itu ke CS. Alamat ini berubah setiap kali perintahnya dijalankan ulang. Untuk alamat tetap, misalnya `inbox.namaklinik.id`, domain perlu dikelola di Cloudflare dan memakai named tunnel.

Begitu tunnel aktif, aplikasi bisa diakses siapa pun yang tahu alamatnya, jadi pakai password yang kuat untuk semua akun.

---

## B. Deploy di VPS

### Yang perlu disiapkan

1. VPS Ubuntu 22.04/24.04, RAM minimal 2 GB, dengan akses `root` lewat SSH.
2. Subdomain, misalnya `inbox.namaklinik.id`, dengan A record diarahkan ke IP VPS.

### Pasang (satu perintah dari Mac)

```bash
cd ~/Documents/inbox-wa
bash deploy-from-mac.sh root@IP_VPS
```

Script mengunggah proyek ke `/opt/inbox-wa`, lalu di VPS:

1. Memasang Docker kalau belum ada.
2. Membuka port SSH, 80, dan 443.
3. Menanyakan domain, akun admin, dan daftar CS, lalu membuat `.env` dengan kunci acak.
4. Mengecek apakah domain sudah mengarah ke VPS.
5. Menjalankan WAHA, aplikasi, dan Caddy (HTTPS otomatis).

Setelah selesai, buka `https://inbox.namaklinik.id`, login sebagai admin, lalu scan QR.

### Update setelah kode diubah

Jalankan perintah yang sama. `.env`, database, dan sesi WhatsApp di VPS tidak ikut tertimpa.

```bash
bash deploy-from-mac.sh root@IP_VPS
```

### Pindah dari Mac ke VPS

Data (chat, kontak, label, reminder, pengguna) ikut pindah lewat backup. Sesi WhatsApp tidak ikut: scan QR ulang di VPS.

1. Di VPS, siapkan folder dan `.env` **sebelum** pemasangan pertama. Pakai `APP_SECRET` yang sama dengan `.env.local` di Mac, supaya API key bot yang tersimpan terenkripsi tetap terbaca:

```bash
ssh root@IP_VPS
mkdir -p /opt/inbox-wa/data && cd /opt/inbox-wa && umask 077
cat > .env <<ENV
DOMAIN=inbox.namaklinik.id
APP_SECRET=<salin dari .env.local di Mac>
WAHA_API_KEY=$(openssl rand -hex 24)
WEBHOOK_TOKEN=$(openssl rand -hex 24)
BLAST_PER_HOUR=10
BLAST_HOURS=8-20
BLAST_COOLDOWN_DAYS=7
ENV
```

2. Di Mac, di jam sepi: backup lalu hentikan. Jangan jalankan dua server dengan nomor WA yang sama.

```bash
bash start-local.sh backup
bash start-local.sh stop
scp backups/inbox-TANGGAL.db root@IP_VPS:/opt/inbox-wa/data/inbox.db
ssh root@IP_VPS "chown 1000:1000 /opt/inbox-wa/data/inbox.db"
```

3. Pasang: `bash deploy-from-mac.sh root@IP_VPS`. Migrasi database jalan otomatis saat start, dengan backup sebelum migrasi.
4. Login di `https://DOMAIN` dengan akun yang sama seperti di Mac, lalu scan QR. Di HP WhatsApp klinik, hapus perangkat tertaut lama (server Mac) dari **Perangkat tertaut**.
5. Admin: Pengaturan › Koneksi WhatsApp › **Sinkron ulang** untuk mengambil pesan selama perpindahan. Ganti alamat server di APK Android ke `https://DOMAIN`.
6. Hapus file backup sementara di Mac setelah VPS dipastikan berjalan.
