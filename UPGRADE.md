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
