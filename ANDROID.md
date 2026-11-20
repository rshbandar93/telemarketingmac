# MAC Inbox untuk Android

Aplikasi Android kecil untuk CS dan Telemarketing. Isinya MAC Inbox yang sama dengan versi web, dibuka di dalam aplikasi, bukan di browser. Kelebihannya: **notifikasi tetap masuk walau aplikasi ditutup**.

- Tema terang saja. Mode gelap HP tidak berpengaruh.
- Tidak ada tombol untuk mematikan notifikasi. Kalau notifikasi dimatikan lewat Pengaturan HP, aplikasi terkunci sampai notifikasi dinyalakan lagi.
- Tanpa Firebase dan tanpa Play Store. File APK dipasang langsung ke HP.

## 1. Syarat sebelum mulai

**Server harus bisa dibuka dari HP lewat internet.** HP CS tidak selalu satu WiFi dengan server.

| Server dipasang di | Bisa? | Catatan |
|---|---|---|
| VPS (`install-vps.sh`) | Ya, paling stabil | Alamat contoh `https://inbox.klinikanda.com` |
| Mac + Cloudflare Tunnel | Ya | Mac harus menyala dan tidak tidur. Mac tidur = notifikasi berhenti |
| Mac tanpa tunnel | Hanya di WiFi yang sama | Pakai `http://IP-Mac:8080`. Untuk tes saja |

Cek dulu dari HP: buka alamat server di Chrome HP. Kalau halaman login muncul, aplikasi juga bisa.

Server juga harus versi **3.1.0** atau lebih baru (versi ini menambah fitur notifikasi Android). Deploy ulang server dulu.

## 2. Membuat file APK

Pilih salah satu cara.

### Cara A: Android Studio di Mac (paling mudah)

1. Pasang **Android Studio** dari https://developer.android.com/studio (gratis).
2. Buka Android Studio, pilih **Open**, lalu pilih folder `android` di dalam proyek ini.
3. Tunggu sampai proses *Gradle sync* selesai (pertama kali bisa 5–15 menit karena mengunduh alat Android).
4. (Opsional) Isi alamat server di file `android/gradle.properties`:
   ```
   macServerUrl=https://inbox.klinikanda.com
   ```
   Kalau dikosongkan, CS mengetik alamat server sendiri saat pertama buka aplikasi.
5. Menu **Build › Build App Bundle(s) / APK(s) › Build APK(s)**.
6. Klik **locate** di pojok kanan bawah. File ada di `android/app/build/outputs/apk/debug/MAC-Inbox-1.0-debug.apk`.

Lewat Terminal juga bisa (setelah Android Studio terpasang sekali):

```bash
cd android
./gradlew assembleDebug -PmacServerUrl=https://inbox.klinikanda.com
```

### Cara B: Otomatis lewat GitHub

1. Unggah proyek ini ke repository GitHub (boleh privat).
2. Di GitHub: **Settings › Secrets and variables › Actions › Variables**, buat `MAC_SERVER_URL` berisi alamat server.
3. Buka tab **Actions › Build APK Android › Run workflow**.
4. Setelah selesai (± 5 menit), unduh APK dari bagian **Artifacts**.

### Penting: pakai kunci yang sama untuk setiap versi

APK harus ditandatangani dengan kunci yang sama setiap kali dibuat. Kalau berbeda, HP menolak pembaruan dan aplikasi harus dihapus dulu.

- Cara termudah: selalu build dari **Mac yang sama** (kunci *debug* tersimpan di Mac itu).
- Cara rapi untuk jangka panjang: buat kunci rilis sekali (**Build › Generate Signed App Bundle / APK** di Android Studio), lalu isi `android/keystore.properties`:
  ```
  storeFile=mac-inbox.jks
  storePassword=...
  keyAlias=mac-inbox
  keyPassword=...
  ```
  Lalu build dengan `./gradlew assembleRelease`. Simpan file `.jks` dan kata sandinya di tempat aman. Jangan masukkan ke GitHub.

## 3. Memasang di HP CS

1. Kirim file APK ke HP (Google Drive, kabel USB, atau WhatsApp ke diri sendiri).
2. Ketuk file APK. Kalau muncul peringatan, izinkan **Pasang aplikasi tidak dikenal** untuk aplikasi yang dipakai membuka file (misalnya File Manager atau Drive).
3. Buka **MAC Inbox**, lalu ikuti layar pertama:
   1. **Alamat server.** Langsung terisi kalau sudah diisi saat build.
   2. **Nyalakan notifikasi.** Wajib.
   3. **Izinkan berjalan di latar.** Pilih *Izinkan*. Wajib.
   4. **Login** dengan nama dan kata sandi CS.
4. Setelah login, di panel notifikasi muncul **"MAC Inbox aktif · Menunggu lead masuk"**. Artinya HP siap menerima notifikasi.

### Pengaturan tambahan untuk merek tertentu

Beberapa merek HP mematikan aplikasi latar secara agresif. Atur sekali per HP:

| Merek | Pengaturan |
|---|---|
| Xiaomi / Redmi / POCO | Pengaturan › Aplikasi › MAC Inbox › **Mulai otomatis: ON**, Penghemat baterai: **Tidak ada batasan** |
| Oppo / Realme | Pengaturan › Baterai › MAC Inbox › **Izinkan aktivitas latar belakang** dan **Izinkan mulai otomatis** |
| Vivo | i Manager › Manajemen aplikasi › Mulai otomatis › **MAC Inbox ON**. Baterai › Konsumsi daya latar tinggi › **ON** |
| Samsung | Pengaturan › Baterai › Batas penggunaan latar › hapus MAC Inbox dari *Aplikasi tidur*. Tambahkan ke **Aplikasi yang tidak pernah tidur** |
| Infinix / Tecno | Phone Master › Pengelola mulai otomatis › **MAC Inbox ON** |

Panduan per merek yang lebih lengkap: https://dontkillmyapp.com

## 4. Notifikasi apa saja yang masuk

| Kejadian | Siapa yang menerima | Judul |
|---|---|---|
| Chat masuk dari kontak baru | Semua CS & Telemarketing | **Lead baru · Nama** |
| Pesan baru di chat yang belum diambil | Semua CS & Telemarketing | **Chat belum diambil · Nama** |
| Pesan baru di tiket milik saya | Hanya pemegang tiket | **Pesan baru · Nama** |
| Tiket dialihkan ke saya | Penerima tiket | **Tiket dialihkan ke Anda · Nama** |
| HP baru tersambung lagi dan ada lead menunggu | Semua CS & Telemarketing | **N lead belum diambil** |
| Akun dinonaktifkan Admin | HP akun tersebut | **Masuk lagi ke MAC Inbox** |

- Chat dari Instagram dan Threads diberi awalan, misalnya **Lead baru · IG · Nama** atau **Pesan baru · Threads · @akun** (aplikasi versi 1.1).
- Ketuk notifikasi: aplikasi langsung membuka chat tersebut.
- **Di layar kunci, isi chat disembunyikan.** Yang tampil hanya "Ada chat baru" (melindungi data pasien).
- Pesan yang terkirim dua kali dari WhatsApp tidak membunyikan HP dua kali.

## 5. Login, logout, dan ganti HP

- Login di aplikasi = HP terdaftar untuk akun itu. Notifikasi tetap masuk walau sesi web habis (12 jam). Kalau sesi habis, CS cukup login lagi saat membuka aplikasi. Notifikasi tidak terputus.
- **Keluar** dari aplikasi = notifikasi untuk HP itu berhenti. Pakai ini saat HP dipakai bergantian.
- Admin menonaktifkan akun = semua HP akun itu langsung berhenti menerima notifikasi.
- Pendaftaran dan keluarnya HP tercatat di menu **Riwayat**.

## 6. Batasan yang perlu diketahui

- **Notifikasi tidak bisa dijamin 100% tidak bisa dimatikan.** Android selalu memberi pemilik HP jalan untuk mematikan notifikasi atau menghentikan paksa aplikasi. Yang dilakukan aplikasi: mengunci layar sampai notifikasi dinyalakan lagi, dan otomatis hidup lagi setelah HP dinyalakan ulang. Kalau CS menekan **Paksa berhenti**, notifikasi berhenti sampai aplikasi dibuka lagi.
- **Baterai.** Aplikasi menjaga satu koneksi ke server sepanjang hari. Pemakaian baterai sedikit lebih tinggi dari aplikasi biasa. Ini wajar untuk HP kerja.
- **Server mati = tidak ada notifikasi.** Kalau server di Mac dan Mac tidur atau mati, HP tidak menerima apa-apa. Setelah server hidup lagi, HP menyambung otomatis dan memberi tahu jumlah lead yang menunggu.
- **Unduh Excel** tidak tersedia di aplikasi. Lakukan dari komputer.
- **Reminder jatuh tempo belum dikirim sebagai notifikasi.** Reminder tetap terlihat di menu *Perlu Di-reminder*.

## 7. Untuk developer

### Struktur

```
android/
├── app/src/main/java/id/mac/inbox/
│   ├── MainActivity.java   # WebView + layar wajib (server, izin notifikasi, baterai)
│   ├── NotifyService.java  # foreground service: koneksi SSE ke /api/mobile/stream
│   ├── Notifier.java       # saluran & tampilan notifikasi
│   ├── BootReceiver.java   # hidup lagi setelah restart HP / update aplikasi
│   └── Prefs.java          # alamat server, token perangkat
├── app/src/main/res/       # ikon (logo MAC), tema terang, network security config
└── gradle.properties       # macServerUrl
```

Tanpa library tambahan (tanpa AndroidX, tanpa Firebase). Java 17, minSdk 26 (Android 8), targetSdk 35.

### API server baru (v3.1)

| Endpoint | Auth | Fungsi |
|---|---|---|
| `POST /api/devices` `{name, installId}` | cookie login | Daftarkan HP, balikan `{token, user}`. Token hanya disimpan sebagai hash SHA-256 di tabel `devices` |
| `GET /api/mobile/stream` | `Authorization: Bearer <token>` | SSE: `hello`, `lead`, `message`, `transfer`. Ping tiap 25 detik |
| `POST /api/mobile/logout` | `Authorization: Bearer <token>` | Hapus token HP |

- Hak akses dicek ulang setiap notifikasi dikirim: hanya akun dengan izin `reply`.
- Menonaktifkan pengguna menghapus semua tokennya dan memutus koneksinya.
- Fungsi `mobileNotify(target, data)` di `server.js`. `target` berisi `'agents'` atau nama pengguna. Untuk notifikasi baru (misalnya reminder jatuh tempo), panggil fungsi ini lalu tambahkan `case` di `NotifyService.handle()`.

### Jembatan web ↔ aplikasi

Di dalam aplikasi, halaman web punya `window.MACApp`:

| Fungsi | Kegunaan |
|---|---|
| `registeredUser()` | Nama akun yang terdaftar di HP ini |
| `deviceName()` | Nama HP |
| `installId()` | Kode unik pemasangan |
| `register(token, user)` | Simpan token dan nyalakan layanan notifikasi |
| `logout()` | Hapus token di server dan di HP |
| `takePendingChat()` | ID chat dari notifikasi yang diketuk sebelum halaman siap |

Halaman web memanggil `registerDevice()` setelah login. Aplikasi memanggil `window.macOpenChat(chatId)` saat notifikasi diketuk. Jembatan hanya aktif untuk halaman dari alamat server sendiri. Tautan ke situs lain dibuka di aplikasi lain.

### Menaikkan versi

Ubah `versionCode` (wajib naik) dan `versionName` di `android/app/build.gradle`, build ulang dengan kunci yang sama, lalu kirim APK baru ke HP.
