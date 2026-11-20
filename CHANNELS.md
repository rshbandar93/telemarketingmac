# Kanal Instagram DM, Threads, dan suhu lead (v3.2)

MAC Inbox v3.2 menerima chat dari tiga kanal dalam satu inbox: **WhatsApp**, **Instagram DM**, dan **Threads**. Setiap lead juga diberi **suhu**: Cold, Warm, atau Hot.

| Kanal | Yang masuk inbox | Cara membalas | Batasan |
|---|---|---|---|
| WhatsApp | Chat pribadi | Pesan pribadi | Lewat WAHA (tidak resmi) |
| Instagram | DM ke akun Instagram klinik, termasuk dari iklan | DM pribadi | Balasan biasa maksimal 24 jam setelah pesan terakhir pelanggan. Dengan tag Human Agent sampai 7 hari. Setelah 7 hari, aplikasi menolak balasan |
| Threads | **Balasan publik** di post klinik dan **mention** akun klinik | **Balasan publik** di bawah komentar pelanggan | DM Threads tidak bisa: API resmi Threads tidak punya fitur pesan. Balasan maksimal 500 karakter dan terbit sekitar 30 detik |

Aturan tambahan:
- **Blast hanya lewat WhatsApp.** Instagram melarang pesan promosi di luar jendela 24 jam, dan balasan Threads selalu publik.
- **Label WA Business** hanya disinkron untuk chat WhatsApp.
- **Di Threads, jangan tulis data pribadi.** Balasan tampil publik. CS diminta mengajak pelanggan lanjut lewat DM Instagram atau WhatsApp, dan aplikasi menampilkan peringatan merah di atas kolom balasan.

## 1. Syarat

1. **Alamat server HTTPS publik**, misalnya `https://inbox.namaklinik.id`. Bisa lewat VPS (jalur B) atau Mac + Cloudflare named tunnel (jalur A). Meta hanya mengirim webhook ke HTTPS.
2. **Akun Instagram Profesional** (Bisnis atau Kreator) milik klinik.
3. **Akun Threads** klinik (terhubung ke Instagram klinik).
4. **Akun Meta for Developers** di https://developers.facebook.com, sebaiknya atas nama bisnis MAC atau klinik.

## 2. Instagram DM

### 2.1 Buat aplikasi Meta

1. developers.facebook.com › **My Apps › Create App**.
2. Pilih use case **Manage messaging & content on Instagram**, lalu **API setup with Instagram login**.
3. Di **Instagram › API setup with Instagram login › Business login settings**, catat **Instagram app secret**. Isinya masuk ke `IG_APP_SECRET`.
4. Permission yang dipakai: `instagram_business_basic` dan `instagram_business_manage_messages`.

### 2.2 Token akses

1. Di halaman yang sama, bagian **Generate access tokens**, klik **Add account**, lalu login dengan akun Instagram klinik.
2. Salin token yang muncul (berlaku 60 hari). Isinya masuk ke `IG_ACCESS_TOKEN`.
3. Di aplikasi Instagram klinik: **Pengaturan › Pesan dan balasan cerita › Kontrol pesan › Alat yang terhubung**, lalu aktifkan **Izinkan akses ke pesan**. Tanpa ini, DM tidak masuk ke webhook.

### 2.3 Webhook

Di **Instagram › API setup with Instagram login › Configure webhooks**:

| Isian | Nilai |
|---|---|
| Callback URL | `https://inbox.namaklinik.id/webhook/instagram` |
| Verify token | Isi bebas, sama persis dengan `META_VERIFY_TOKEN` di `.env` |
| Field | `messages`, `messaging_referral` (`messaging_seen` boleh dibiarkan mati) |

Setelah tersimpan, aktifkan **webhook subscription** untuk akun Instagram klinik di daftar akun.

## 3. Threads (balasan dan mention publik)

1. Di aplikasi Meta yang sama (atau aplikasi baru), tambahkan use case **Access the Threads API**.
2. Permission: `threads_basic`, `threads_content_publish`, `threads_read_replies`, `threads_manage_replies`, `threads_manage_mentions`.
3. **Roles › Threads testers**: tambahkan akun Threads klinik. Lalu terima undangannya di aplikasi Threads: **Pengaturan › Akun › Izin situs web**.
4. Catat **Threads app secret**. Isinya masuk ke `THREADS_APP_SECRET`.
5. Buat token akses jangka panjang (60 hari) untuk akun klinik, misalnya lewat Graph API Explorer atau alur login Threads. Isinya masuk ke `THREADS_ACCESS_TOKEN`.
6. **Webhooks** untuk Threads:

| Isian | Nilai |
|---|---|
| Callback URL | `https://inbox.namaklinik.id/webhook/threads` |
| Verify token | Sama dengan `META_VERIFY_TOKEN` |
| Field | `replies` dan `mentions`. **Jangan** pilih `publish`, supaya balasan klinik sendiri tidak masuk sebagai chat baru |

## 4. Isi `.env` dan jalankan ulang

```bash
META_VERIFY_TOKEN=isi-teks-acak-panjang
IG_APP_SECRET=...
IG_ACCESS_TOKEN=...
THREADS_APP_SECRET=...
THREADS_ACCESS_TOKEN=...
# Opsional
IG_USER_ID=me
IG_API_VERSION=v23.0
THREADS_USERNAME=namaakunklinik
```

- **Mac (jalur A):** tambahkan baris di atas ke `.env.local`, lalu jalankan `bash start-local.sh`.
- **VPS (jalur B):** tambahkan ke `/opt/inbox-wa/.env`, lalu jalankan `docker compose up -d`.

Daftarkan webhook di Meta **setelah** server jalan dengan `META_VERIFY_TOKEN`, karena Meta langsung mengetes alamatnya.

Cek hasilnya di **Pengaturan › Kanal Instagram & Threads**. Kedua kanal harus berstatus **Terhubung**. Halaman ini juga menampilkan alamat webhook (tombol **Salin**), waktu event terakhir, dan error terakhir.

## 5. Mode Live dan App Review

- Selama aplikasi Meta masih **Development**, hanya akun yang punya peran di aplikasi (admin, developer, tester) yang bisa dipakai. Untuk satu klinik yang akun Instagram/Threads-nya ditambahkan sebagai tester, ini biasanya cukup untuk pilot.
- Untuk melayani **banyak klinik klien** (MAC sebagai produk), aplikasi perlu **App Review** untuk tiap permission dan **Business Verification**. Siapkan video demo alur CS membalas DM dari MAC Inbox.
- Kebijakan Meta bisa berubah. Cek ulang syaratnya di dokumentasi Meta saat mengajukan review.

## 6. Token

- Token Instagram dan Threads berlaku 60 hari. **Server memperpanjangnya otomatis setiap 7 hari** dan menyimpan token baru di database.
- Kalau server mati lebih dari 60 hari, atau token dicabut, buat token baru, ganti di `.env`, lalu jalankan ulang. Server otomatis memakai token baru dari `.env`.
- Token tidak pernah dikirim ke browser, dan tidak ditampilkan di halaman Pengaturan.

## 7. Suhu lead (Cold / Warm / Hot)

Suhu dihitung otomatis setiap ada pesan masuk dan setiap data pelanggan diubah. Hitungan ulang juga berjalan setiap 30 menit untuk lead yang lama diam.

| Suhu | Aturan otomatis |
|---|---|
| **Hot** | Sudah booking (status Terjadwal/Datang atau tahap Booking ke atas), **atau** dalam 3 hari terakhir pelanggan menyebut kata seperti *booking, reservasi, daftar, jadwal, slot, besok, lusa, jam berapa, mau datang, DP, transfer, bayar* |
| **Warm** | Tahap Konsultasi, **atau** pelanggan membalas lagi setelah dijawab CS, **atau** berlabel *Tanya harga*, **atau** dalam 7 hari terakhir menyebut *harga, berapa, biaya, promo, diskon, paket, konsultasi* |
| **Cold** | Selain itu, termasuk lead yang diam lebih dari 7 hari dan tiket berstatus Berhenti |

- **CS bisa mengoreksi** suhu di Profil pelanggan › **Suhu lead**. Koreksi CS tidak ditimpa pesan berikutnya, sampai CS memilih **Otomatis** lagi. Pengecualian: lead yang booking selalu menjadi Hot.
- Setiap koreksi tercatat di **Riwayat** (aktivitas *Mengubah suhu lead*).
- **Dashboard › Funnel suhu lead** menghitung **suhu tertinggi yang pernah dicapai** lead yang masuk di periode itu: semua lead, pernah warm, pernah hot, booking, lalu datang. Funnel ini selalu menyempit ke bawah, dan persentase "lanjut" menunjukkan di tahap mana lead paling banyak berhenti.
- Kata kunci ada di `server.js` (`HOT_RE` dan `WARM_RE`) dan bisa disesuaikan dengan bahasa pelanggan klinik.

## 8. Masalah umum

| Gejala | Cek |
|---|---|
| Meta menolak menyimpan webhook | Server belum jalan, `META_VERIFY_TOKEN` beda, atau alamat bukan HTTPS publik |
| Status kanal "Webhook ditolak: tanda tangan tidak cocok" | `IG_APP_SECRET` / `THREADS_APP_SECRET` salah. Pakai app secret dari halaman Instagram/Threads, bukan App Secret umum kalau berbeda |
| DM Instagram tidak masuk | Toggle **Izinkan akses ke pesan** di aplikasi Instagram belum aktif, atau akun belum di-subscribe webhook |
| Balas Instagram ditolak "7 hari" | Aturan Meta. Tunggu pelanggan menghubungi lagi, atau pindah ke WhatsApp |
| Balasan Threads "GAGAL terkirim" | Lihat error di Pengaturan › Kanal. Biasanya permission `threads_manage_replies` atau token kedaluwarsa |
| Status Terhubung tapi event terakhir "–" | Normal setelah server dijalankan ulang (dicatat di memori). Kirim DM tes |

## 9. Uji lokal tanpa akun Meta

```bash
cd app
node dev/mock-meta.mjs        # Graph API tiruan di port 4001
# Jalankan server dengan IG_GRAPH_URL=http://localhost:4001 dan THREADS_GRAPH_URL=http://localhost:4001,
# lalu kirim webhook bertanda tangan HMAC-SHA256 (header X-Hub-Signature-256) ke /webhook/instagram dan /webhook/threads.
```
