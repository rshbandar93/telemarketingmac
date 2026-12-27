# Cara deploy update

Panduan ini untuk memasang versi baru di server yang **sudah jalan**. Untuk pemasangan pertama kali, lihat [DEPLOY.md](DEPLOY.md).

```
Kode baru ─► 1. Push ke GitHub ─┬─► 2. Upgrade server (Mac atau VPS)  ─► 4. Cek & aktifkan fitur
                                └─► 3. APK baru dibuat GitHub Actions ─► pasang di HP CS
```

Data (chat, label, pengguna, reminder) dan sesi WhatsApp **tidak hilang** saat upgrade. Database dibackup otomatis sebelum upgrade di Mac.

---

## 1. Push ke GitHub

Di Terminal Mac:

```bash
cd "/Users/rshbandar/Documents/HAUTE/IT TELEMARKETING/telemarketingmac"
git status          # pastikan tidak ada file .env / backups yang ikut
git push
```

| Pesan error | Artinya | Solusi |
| --- | --- | --- |
| `Authentication failed` / minta password | Login GitHub kedaluwarsa | `gh auth login` → GitHub.com → HTTPS → Login with a web browser, lalu ulangi `git push` |
| `no upstream branch` | Branch belum terhubung | `git push -u origin main` |
| `rejected ... fetch first` | Ada perubahan di GitHub yang belum ada di Mac | `git pull --rebase` lalu `git push` |

File `.env.local`, `.env`, `backups/`, dan `data/` tidak ikut ter-push (sudah diabaikan git).

## 2. Upgrade server

### A. Server di Mac

1. Buka folder `telemarketingmac` di Finder.
2. Dobel-klik **Upgrade MAC Inbox.command**. Kalau macOS menolak: klik kanan › **Open** › **Open**.
3. Tunggu sampai muncul `MAC Inbox jalan di http://localhost:8080` (± 2–5 menit, karena aplikasi di-build ulang).

Yang dikerjakan skrip:

- mencari server yang sedang jalan,
- backup database ke `backups/inbox-sebelum-upgrade-TANGGAL.db`,
- mematikan versi lama tanpa menghapus data (volume Docker tetap),
- build dan menjalankan versi baru dengan data yang sama.

Lewat Terminal (sama saja): `bash upgrade-mac.sh`

### B. Server di VPS

Dari Mac:

```bash
bash deploy-from-mac.sh root@IP_VPS
```

`.env`, database, dan sesi WhatsApp di VPS tidak tertimpa. Backup manual sebelumnya (disarankan):

```bash
ssh root@IP_VPS "cd /opt/inbox-wa && cp data/inbox.db data/inbox-sebelum-upgrade-$(date +%F).db"
```

### Server sudah naik?

```bash
docker ps --format '{{.Names}}  {{.Status}}'      # app dan waha harus "Up"
docker logs --tail 20 $(docker ps -qf label=com.docker.compose.service=app)
```

Buka `http://localhost:8080/api/health` (atau `https://domain/api/health` di VPS). Harus tampil versi terbaru (mis. `"version":"3.4.0"`).
Lalu buka MAC Inbox dan tekan **Cmd + Shift + R** (muat ulang tanpa cache).

## 3. APK Android baru

GitHub Actions otomatis membuat APK setiap ada perubahan di folder `android/` yang di-push.

1. Buka repository di GitHub › tab **Actions** › **Build APK Android**. Tunggu centang hijau (± 5–8 menit).
   Kalau tidak jalan otomatis: **Run workflow** › **Run workflow**.
2. Klik run yang selesai › bagian **Artifacts** › unduh **MAC-Inbox-apk** (file zip berisi `MAC-Inbox-1.2-debug.apk`).
3. Kirim APK ke HP CS (WhatsApp ke diri sendiri / Google Drive), buka, **Install**.

> **Penting: "Aplikasi tidak terinstal" / "Paket bertentangan dengan paket yang ada"**
> APK dari GitHub Actions ditandatangani kunci yang berbeda setiap build, jadi HP menolak menimpa versi lama.
> Solusi cepat: **hapus aplikasi MAC Inbox lama** di HP, lalu pasang APK baru dan login ulang. Data chat aman (tersimpan di server).
> Solusi permanen: pakai kunci rilis tetap (lihat [ANDROID.md](ANDROID.md) › *pakai kunci yang sama*), supaya update berikutnya cukup Install di atas versi lama.

Setelah dipasang: izinkan notifikasi dan "Jangan optimalkan baterai" seperti pemasangan pertama.

Catatan: tampilan baru (tab bawah, tombol Telepon, dsb.) sudah muncul di aplikasi lama begitu server di-upgrade, karena isinya dimuat dari server. APK baru diperlukan untuk judul notifikasi "Chat baru untuk Anda", pertanyaan hasil telepon, dan tombol kembali yang baru.

## Upgrade ke v3.5 (bertahap)

v3.5 adalah upgrade pertama yang **mengubah struktur database** (3 migrasi berversi, hanya menambah kolom dan tabel, tidak ada yang dihapus atau diubah). Ikuti urutan ini, jangan dilompati.

### Tahap 0 — Uji migrasi pada salinan (aplikasi tetap jalan)

```bash
cd "/Users/rshbandar/Documents/HAUTE/IT TELEMARKETING/telemarketingmac"
git fetch && git checkout feature/v3.5      # atau folder hasil unduhan v3.5
bash uji-migrasi.sh
```

Skrip menyalin database yang sedang jalan (VACUUM INTO, konsisten walau WAL aktif), menjalankan migrasi v3.5 pada salinan itu di container terpisah, lalu membandingkan jumlah baris, ID, relasi, isi pesan, dan contoh data. Hasil harus **LULUS**. Aplikasi yang sedang jalan tidak disentuh. Setelah selesai, hapus folder `backups/uji-migrasi-*` (isinya data pasien).

### Tahap 1 — Upgrade di jam sepi

1. Umumkan ke CS: 5 menit tidak bisa kirim chat. Pesan yang masuk selama itu tetap ditampung WAHA dan masuk setelah aplikasi hidup.
2. `bash upgrade-mac.sh` (membuat backup `backups/inbox-sebelum-upgrade-*.db`).
3. Saat start, aplikasi otomatis membuat backup kedua di volume data (`/data/backups/sebelum-migrasi-*.db`), mengecek integritasnya, lalu menjalankan migrasi. Log: `docker compose logs app | grep Migrasi` → baris `Migrasi 2026.12.03-1` s.d. `2026.12.05-1` (yang belum pernah jalan saja).
4. `curl -s localhost:8080/api/health` → `"version":"3.5.4"`.

### Tahap 2 — Cek (bot masih mati)

- [ ] Chat lama, label, reminder, riwayat booking tampil seperti sebelumnya (web dan APK 1.3).
- [ ] Kirim dari inbox → tampil sekali, tidak ganda.
- [ ] Balas dari HP WhatsApp klinik → muncul di inbox berlabel **WhatsApp langsung · HP utama klinik**.
- [ ] Emoji 😊 di kolom balasan, kirim, cek di WhatsApp penerima.
- [ ] Dashboard › **Unduh Riwayat Obrolan** → file .xlsx terbuka, nomor tersamarkan.
- [ ] Pengaturan › Koneksi WhatsApp › **Sinkron ulang 24 jam** → tidak ada pesan ganda.

### Tahap 3 — Nyalakan bot (terpisah, setelah Tahap 2 bersih minimal 1 hari)

Ikuti [BOT.md](BOT.md). Mulai dengan **FAQ jam operasional** saja; asisten malam setelah katalog dan FAQ terbukti benar lewat **Coba bot**.

### Rollback v3.5

Urutan dari yang paling aman. **Jangan langsung memulihkan backup**: pesan yang masuk setelah upgrade akan hilang.

1. **Matikan bot** (Pengaturan › Bot, dua sakelar off). Kalau masalahnya di bot, cukup ini.
2. **Kembali ke kode v3.4.2, database tetap**:
   ```bash
   git checkout 49b48ed -- . && bash upgrade-mac.sh
   ```
   Sudah diuji: v3.4.2 berjalan normal di database yang sudah dimigrasi, kolom baru diabaikan, pesan baru tetap tersimpan. Saat nanti naik lagi ke v3.5, migrasi tidak diulang dan pesan yang masuk selama di v3.4.2 dilengkapi otomatis (sumber pesan, ID WhatsApp).
3. **Pulihkan backup** hanya kalau database rusak (integrity_check gagal). Pesan setelah upgrade bisa diambil lagi sebagian lewat **Sinkron ulang** (maks. 7 hari, sejauh yang tersimpan di sesi WAHA).

## 4. Setelah upgrade v3.3: aktifkan & cek

Login sebagai admin:

- [ ] **Pengaturan › Koneksi WhatsApp**: status hijau *WA terhubung* dengan nomor klinik. Kalau tidak: **Sambungkan / tampilkan QR** lalu scan.
- [ ] **Pengaturan › Pembagian chat otomatis** (bawaan *mati*): nyalakan, pilih *Beban paling ringan* atau *Bergiliran rata*, isi batas per CS (opsional).
- [ ] Di tabel CS: pastikan CS dan telemarketing yang benar **Ikut dibagi**; supervisor biasanya tidak.
- [ ] Kirim chat tes dari nomor lain → masuk ke salah satu CS yang **Siap** dan online, dan notifikasi HP-nya berbunyi.
- [ ] CS tekan **Istirahat** → chat tes berikutnya pindah ke CS lain.
- [ ] Balas pelanggan tes, jangan dibalas balik → setelah 3 jam muncul reminder "3 jam".
- [ ] Di HP: tombol 📞 membuka telepon; Riwayat mencatat *Menelepon pelanggan*.

Checklist lengkap fitur: dokumen *Checklist Uji MAC Inbox*.

## 5. Kalau ada masalah: kembali ke versi sebelumnya

```bash
cd "/Users/rshbandar/Documents/HAUTE/IT TELEMARKETING/telemarketingmac"
git log --oneline -5              # cari kode versi sebelumnya, mis. a66f230
git checkout a66f230 -- .         # kembalikan file ke versi itu
bash upgrade-mac.sh               # build ulang dengan data yang sama
```

Database tetap bisa dipakai versi lama (kolom baru diabaikan). Untuk kembali persis ke data sebelum upgrade, pulihkan file `backups/inbox-sebelum-upgrade-*.db` (minta bantuan DevOps). Setelah masalah beres: `git checkout main -- .` lalu upgrade lagi.

## Ringkasan perubahan v3.5.4

| Perubahan | Catatan |
| --- | --- |
| **Perbaikan:** indikator WhatsApp tidak lagi berkedip hijau/merah ("WA terhubung" ↔ "Server WhatsApp (WAHA) mati") | Sejak v3.4.1 setiap pengecekan status memicu event ke semua browser/APK, dan setiap event memicu pengecekan lagi. Putaran ini membanjiri WAHA (ratusan permintaan per detik per layar) sampai sebagian gagal. Sekarang event hanya dikirim saat status benar-benar berubah |
| Status WA dibagi satu pengecekan (cache 3 detik) | Semua layar memakai hasil yang sama; satu-dua kali gagal tidak langsung dianggap mati |
| Gangguan jaringan perangkat ditampilkan terpisah | "Tidak tersambung ke server" (internet HP/laptop), bukan "WAHA mati" |
| Tanpa migrasi database | Cukup `bash upgrade-mac.sh` / `bash deploy-from-mac.sh` |

## Ringkasan perubahan v3.5.2

| Perubahan | Catatan |
| --- | --- |
| **Strip "Dari iklan"** di atas setiap chat dari iklan (web & APK) | Nama campaign › ad set › iklan, gambar & teks iklan, **promo resmi** dari katalog (harga, syarat), peringatan bila harga di iklan beda dengan katalog |
| Promo resmi tampil walau tanpa token Meta | Dicocokkan lewat **ID iklan** di katalog bot, atau lewat campaign perkiraan |
| Pengaturan › **Meta Ads** | Token `ads_read` diisi di layar (terenkripsi) atau `META_ADS_TOKEN` di .env; tombol Tes koneksi, Segarkan data iklan, daftar iklan yang dikenal & alasan penolakan Meta |
| Data iklan Meta di-cache per ID iklan | Tabel `meta_ads` (tanpa data pasien), disegarkan paling cepat 24 jam; gambar iklan disimpan lokal |
| Migrasi `2026.12.05-1` | Tabel `meta_ads` baru; tidak mengubah data lama |

## Ringkasan perubahan v3.5.1

| Perubahan | Catatan |
| --- | --- |
| Balasan otomatis WhatsApp Business / Meta tampil di chat sebagai **⚙ Balasan otomatis WA/Meta** | Tidak dihitung respons CS, tidak memulai reminder "belum membalas", tidak menghentikan bot |
| Pengaturan › **Balasan otomatis WhatsApp Business / Meta** | Tempel teks salam/away/balasan iklan, isi campaign (opsional). Ada **usulan** dari teks keluar yang sama persis di ≥3 chat. Saat disimpan, pesan lama yang cocok ikut diperbaiki dan SLA-nya dihitung ulang |
| **Perkiraan campaign** (≈) bila data iklan Meta tidak ikut di chat | Dari campaign pada teks balasan otomatis, atau dari pesan pertama pasien yang cocok tepat satu item katalog bot. Ditandai "perkiraan", tidak menimpa data iklan asli |
| Migrasi `2026.12.03-4` | Tambah kolom `contacts.campaign_guess`, `campaign_guess_via`; tanpa pengisian mundur |

## Ringkasan perubahan v3.5

| Perubahan | Catatan |
| --- | --- |
| Migrasi database berversi + backup otomatis sebelum migrasi | Tabel `schema_migrations`; skrip `uji-migrasi.sh` |
| Emoji di kolom balasan | Disisipkan di posisi kursor; tersimpan utuh di riwayat dan export |
| Balasan langsung dari aplikasi WhatsApp masuk ke inbox | Label *WhatsApp langsung*, dihitung respons manusia, menghentikan bot |
| Sinkron ulang histori | Otomatis setelah WA tersambung lagi (≤72 jam), manual oleh admin (≤7 hari) |
| Bot FAQ jam operasional & asisten malam | Bawaan **mati**. Lihat [BOT.md](BOT.md) |
| SLA terpisah: jawaban bot, dialihkan, respons manusia pertama, booking terkonfirmasi | Definisi SLA manusia lama tidak berubah |
| Unduh Riwayat Obrolan (.xlsx) | Dashboard; dibatasi role & cabang di server; tercatat di Riwayat aktivitas |

## Ringkasan perubahan v3.4.1

| Perubahan | Catatan |
| --- | --- |
| Aplikasi Android: sesi 30 hari, tidak logout sendiri tiap pagi | Langsung berlaku setelah server di-upgrade; CS login sekali lagi |
| Nama perangkat "MAC Inbox" di Perangkat tertaut | Berlaku setelah scan QR berikutnya |
| Riwayat koneksi WA + peringatan HP admin saat terputus | Pengaturan › Koneksi WhatsApp › Riwayat koneksi; APK 1.3 untuk judul peringatan yang rapi |
| Sinkron label pelan & berjeda | Tombol Sinkron ulang berjalan di latar |
| Upgrade ikut memperbarui WAHA | Butuh internet saat upgrade |

## Ringkasan perubahan v3.4

| Fitur | Di mana |
| --- | --- |
| Kartu iklan asal (Click-to-WhatsApp & Instagram DM): teks iklan, thumbnail, link post, ID iklan, salam otomatis | Pesan pertama, kepala chat, Profil › Datang dari iklan |
| Label 📣 Iklan di daftar chat; cari dengan ID iklan | Inbox |
| Excel: kolom Iklan asal & Link iklan, rekap Per iklan asal | Unduh Excel |
| Nama campaign (opsional, `META_ADS_TOKEN`) | `.env.local` / `.env` |
| Perbaikan: tombol "Ambil tiket & mulai balas" versi HP tidak lagi muncul di layar komputer | Inbox |

## Ringkasan perubahan v3.3

| Fitur | Di mana |
| --- | --- |
| Pembagian chat otomatis (beban / bergiliran, Siap / Istirahat, batas per CS, hanya online) | Pengaturan; tombol Siap di sidebar dan header HP |
| Reminder belum membalas 3 / 6 / 24 jam | Otomatis |
| Putus / sambung WhatsApp tanpa restart, kode tautan tanpa scan | Pengaturan › Koneksi WhatsApp |
| Tampilan HP untuk telemarketing + tombol Telepon tercatat | Aplikasi Android / browser HP |
| Android 1.2: notifikasi "Chat baru untuk Anda", tanya hasil telepon, tombol kembali | APK baru |
