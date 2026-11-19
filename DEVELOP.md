# Develop di Mac

Panduan menjalankan dan mengubah aplikasi inbox di laptop sebelum dipasang ke VPS.

Ada dua mode:

| Mode | Untuk apa | Butuh |
| --- | --- | --- |
| A. Tanpa WhatsApp | Mengubah tampilan, fitur, dashboard, blast. Chat masuk disimulasikan | Node.js |
| B. WhatsApp sungguhan | Menguji koneksi QR, pesan asli, gambar | Node.js + Docker Desktop + nomor WA cadangan |

Mulai dari mode A. Pindah ke mode B hanya untuk uji akhir.

## 1. Persiapan (sekali saja)

1. Ekstrak `inbox-wa.zip`, misalnya ke `~/Documents/inbox-wa`.
2. Buka Terminal, lalu:

```bash
cd ~/Documents/inbox-wa
bash setup-mac.sh
```

Script ini mengecek Node.js (minimal 22.13, disarankan 24 LTS), memasang dependensi, dan membuat `app/.env.dev`. Kalau Node.js belum ada, script akan memasangnya lewat Homebrew atau memberi tahu cara memasangnya.

3. Buka proyek di VS Code:

```bash
code ~/Documents/inbox-wa
```

Kalau perintah `code` belum dikenal: di VS Code tekan Cmd+Shift+P, ketik "Shell Command: Install 'code' command in PATH".

## 2. Mode A — tanpa WhatsApp

Buka tiga tab Terminal (Cmd+T), semuanya di folder `app`:

```bash
# Tab 1: WAHA tiruan. Pesan yang "terkirim" muncul di sini.
cd ~/Documents/inbox-wa/app && npm run mock

# Tab 2: aplikasi. Restart otomatis setiap server.js disimpan.
cd ~/Documents/inbox-wa/app && npm run dev

# Tab 3: kirim chat contoh.
cd ~/Documents/inbox-wa/app && npm run simulate -- --seed
```

Buka http://localhost:8080 dan login:

| Nama | Password | Role |
| --- | --- | --- |
| Rizky | admin123 | Super Admin |

Setelah login, buat akun CS atau Supervisor dari menu **Pengguna & Role** untuk mencoba role lain.

Untuk mencoba dua role sekaligus, buka satu jendela biasa dan satu jendela Incognito (Cmd+Shift+N).

Kirim chat simulasi kapan saja:

```bash
npm run simulate -- "Contoh Budi" "Halo kak, mau tanya promo #IG03"
npm run simulate -- "Contoh Sari" "Oke kak, Sabtu jam 10 ya" 628120000001   # balasan dari nomor yang sudah ada
npm run simulate -- "Contoh Nisa" "STOP" 628120000006                        # uji opt-out blast
```

Akun Super Admin pertama diatur di `app/.env.dev` (baris `SUPERADMIN`). Pengguna lain dikelola dari aplikasi. Data development tersimpan di `app/data/dev.db`. Hapus file itu kalau ingin mulai dari kosong.

## 3. Mengubah kode

| Yang diubah | File | Cara melihat hasil |
| --- | --- | --- |
| Tampilan, tombol, halaman | `app/public/index.html` | Simpan, lalu refresh browser (Cmd+R) |
| API, aturan role, KPI, blast | `app/server.js` | Simpan. `npm run dev` restart sendiri, lalu refresh browser |
| Konfigurasi lokal | `app/.env.dev` | Hentikan `npm run dev` (Ctrl+C) lalu jalankan lagi |

Peta singkat `server.js`:

- **Konfigurasi**: variabel lingkungan, batas blast, daftar tahap, status, sumber, alasan.
- **Database**: tabel `contacts`, `messages`, `labels`, `events`, `blasts`, dan lainnya. Kolom baru ditambah lewat `addColumn()` supaya database lama ikut ter-update.
- **Pesan dari WAHA**: `saveIncomingEvent()` menerima webhook, membuat kontak, membaca kode iklan, dan menangani STOP.
- **Chat / tiket**: ambil, lepas, alihkan, label, kirim.
- **Dashboard KPI**: `/api/dashboard`.
- **Blast**: `audienceQuery()` memilih penerima, `blastTick()` mengirim dengan batas per jam.

Tips: kalau mau mencoba Claude untuk mengubah fitur, buka folder ini di Claude Code atau hubungkan foldernya ke percakapan Claude lewat tombol "Add folder" di aplikasi desktop.

## 4. Mode B — WhatsApp sungguhan (uji akhir)

1. Pasang dan buka Docker Desktop.
2. Di `app/.env.dev`, ubah `WAHA_URL` menjadi `http://localhost:3000`.
3. Jalankan WAHA dan aplikasi:

```bash
cd ~/Documents/inbox-wa
WAHA_IMAGE=devlikeapro/waha:gows-arm docker compose -f docker-compose.dev.yml up -d   # Mac chip Apple
cd app && npm run dev
```

4. Login sebagai admin, klik status WA, lalu scan QR dari WhatsApp Business di HP dengan **nomor cadangan**.
5. Kirim chat dari nomor lain ke nomor cadangan itu, lalu cek di http://localhost:8080.

Hentikan WAHA: `docker compose -f docker-compose.dev.yml down`. Sesi WA tersimpan di folder `waha-dev`, jadi tidak perlu scan ulang setiap kali.

Jangan uji blast ke banyak kontak sungguhan di mode ini.

## 5. Kirim perubahan ke VPS

Setelah perubahan beres di laptop:

```bash
cd ~/Documents/inbox-wa
rsync -av --exclude node_modules --exclude data --exclude waha --exclude waha-dev \
  --exclude .env --exclude app/.env.dev ./ root@IP_VPS:/opt/inbox-wa/
ssh root@IP_VPS "cd /opt/inbox-wa && docker compose up -d --build"
```

Ke depannya, lebih rapi kalau proyek disimpan di Git (repo privat GitHub), lalu VPS cukup `git pull` sebelum `docker compose up -d --build`. File `.gitignore` sudah disiapkan supaya password dan data tidak ikut ter-upload.

## Masalah umum

| Gejala | Penyebab | Solusi |
| --- | --- | --- |
| `npm run dev` error "APP_SECRET wajib diisi" | `.env.dev` belum ada | `cp .env.dev.example .env.dev` di folder `app` |
| `simulate` gagal (ECONNREFUSED) | Aplikasi belum jalan | Jalankan `npm run dev` dulu |
| Status WA "WAHA mati" | WAHA tiruan atau Docker belum jalan | Mode A: `npm run mock`. Mode B: buka Docker Desktop lalu `docker compose -f docker-compose.dev.yml up -d` |
| Port 8080 sudah dipakai | Aplikasi lain memakai port itu | Ubah `PORT` di `.env.dev`, lalu buka port tersebut di browser |
| Kirim pesan gagal di mode B | Sesi WA belum terhubung | Scan ulang QR dari menu status WA |
