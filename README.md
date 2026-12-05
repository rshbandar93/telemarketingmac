# MAC Inbox — Customer Service & Telemarketing untuk WhatsApp Business

Aplikasi inbox bersama untuk satu nomor WhatsApp Business (lewat WAHA, login scan QR), dipakai beberapa CS sekaligus. Dibranding MAC, dengan nama dan logo klinik yang bisa diatur, sehingga bisa dipasang untuk banyak klinik (satu instalasi per klinik).

Panduan lain: **DEPLOY.md** (pasang di Mac atau VPS) · **DEVELOP.md** (mengubah kode di laptop).

## Modul

| Modul | Isi |
| --- | --- |
| Inbox & tiket | Tab Belum diambil, Tiket saya, Lewat SLA, Semua. Ambil tiket (terkunci ke satu CS), alihkan, lepas. Cari & filter label, cabang, CS |
| Nomor WhatsApp | Disimpan otomatis dari percakapan, tampil di daftar, profil, reminder, dan Excel. Nomor yang sama dari ID `@lid` digabung ke kontak yang sudah ada |
| Profil pelanggan | Nama, cabang, sumber, kode iklan, tahap funnel, status tiket, booking, treatment (jenis, tanggal, dokter/terapis), catatan, opt-out blast |
| Label + sinkron WA Business | 8 label status (Lead Baru … Selesai) + label topik. Dibuat, diubah, dihapus, dan dipasang ke chat otomatis tersinkron ke WhatsApp Business (satu arah: aplikasi → WA) |
| Notifikasi | Suara saat chat baru (sekali per pesan), banner dan angka di tab browser selama masih ada chat belum ditangani, opsi ulang tiap 2 menit, bisa dimatikan |
| Monitoring SLA | Timer sejak pesan terakhir pelanggan. Normal ≤ SLA (default 5 menit), Peringatan > SLA, Prioritas > 15 menit, Kritis > 30 menit. Tab "Lewat SLA" untuk supervisor |
| Perlu Di-reminder | Hari ini / Terlambat / Mendatang / Selesai, lingkup Saya atau Tim. Tombol Hubungi (template terisi di kolom balasan), Selesai (dengan hasil & catatan), Tunda, Jadwal ulang, Batalkan |
| Reminder otomatis | Pelanggan belum membalas: 3, 6, 24 jam (berhenti saat pelanggan membalas). Setelah treatment: H+1, H+7, H+30 pukul 09.00. Semua berupa tugas CS, tidak ada pesan yang terkirim sendiri |
| Dashboard | Chat masuk, sudah/belum direspons, rata-rata respons, lewat SLA, reminder hari ini & terlambat, berhasil dihubungi, booking dari follow-up, konversi chat → booking, performa per CS, funnel, per cabang, sumber, label, alasan berhenti |
| Laporan Excel | .xlsx dengan logo MAC: nama, nomor WA, cabang, CS, label, status tiket, tanggal chat, respons pertama, reminder berikutnya, booking, treatment, catatan follow-up, dll. |
| Pengguna & role | Tambah, ubah, hapus pengguna. Buat dan ubah role dengan 12 hak akses. Role bawaan: Super Admin, Admin, Supervisor, Customer Service, Telemarketing, Viewer |
| Riwayat aktivitas | Audit trail: login, balas chat, label, status tiket, data pelanggan, reminder, unduh laporan, pengguna & role, pengaturan |
| Blast | Maksimal 10 pesan/jam, jam 08.00–20.00, hanya ke kontak yang pernah chat, opt-out STOP |
| Pengaturan | Nama & logo klinik, cabang, label, SLA & target KPI, template reminder, koneksi WA (QR) |

## Hak akses

| Hak akses | Super Admin | Admin | Supervisor | CS | Telemarketing | Viewer |
| --- | :-: | :-: | :-: | :-: | :-: | :-: |
| Melihat percakapan | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| Membalas chat & ambil tiket | ✓ | ✓ | ✓ | ✓ | ✓ | |
| Mengubah label | ✓ | ✓ | ✓ | ✓ | ✓ | |
| Membuat & mengelola reminder | ✓ | ✓ | ✓ | ✓ | ✓ | |
| Mengelola tiket CS lain | ✓ | ✓ | ✓ | | | |
| Memantau tim (reminder tim, SLA) | ✓ | ✓ | ✓ | | | |
| Melihat dashboard | ✓ | ✓ | ✓ | | | ✓ |
| Mengunduh laporan | ✓ | ✓ | ✓ | | | |
| Blast | ✓ | ✓ | | | | |
| Pengaturan | ✓ | ✓ | | | | |
| Mengelola pengguna & role | ✓ | ✓ | | | | |
| Melihat riwayat aktivitas | ✓ | ✓ | ✓ | | | |

Semua role kecuali Super Admin bisa diubah dari halaman Pengguna & Role. Hanya Super Admin yang bisa membuat atau mengubah akun Super Admin, dan harus selalu ada minimal satu Super Admin aktif. Pengguna yang dihapus dinonaktifkan supaya riwayat tiket dan KPI tetap utuh, dan tiket aktifnya kembali ke "Belum diambil".

## Pemasangan

Lihat **DEPLOY.md**. Ringkasnya:

- Di Mac: `bash start-local.sh`
- Di VPS: `bash deploy-from-mac.sh root@IP_VPS`

Pemasangan pertama hanya menanyakan akun Super Admin. Setelah login, tambahkan cabang, CS, dan supervisor dari menu aplikasi.

**Upgrade dari versi sebelumnya:** jalankan script yang sama. Akun di baris `USERS` lama otomatis dipindah ke database (admin pertama → Super Admin, admin lain → Admin, cs → Customer Service), lalu baris itu tidak dipakai lagi. Data chat, label, dan KPI lama tetap ada.

## Aplikasi Android (v3.1)

CS dan Telemarketing bisa memakai aplikasi Android supaya tidak perlu membuka browser dan **notifikasi lead tetap masuk walau aplikasi ditutup**. Notifikasi tidak bisa dimatikan dari aplikasi. Cara build dan pasang ada di [ANDROID.md](ANDROID.md).

## Instagram DM, Threads, dan suhu lead (v3.2)

- **Satu inbox untuk tiga kanal:** WhatsApp, Instagram DM, dan Threads (balasan & mention publik). Setiap chat diberi penanda WA / IG / Threads, dan bisa difilter per kanal.
- **Suhu lead Cold / Warm / Hot** dihitung otomatis dari aktivitas chat, dan CS bisa mengoreksi di profil pelanggan. Dashboard punya **Funnel suhu lead** (semua lead → pernah warm → pernah hot → booking → datang) dan tabel **Per kanal**. Excel mendapat kolom Kanal dan Suhu lead.
- Cara menghubungkan akun Meta ada di [CHANNELS.md](CHANNELS.md). Tanpa pengaturan itu, aplikasi tetap berjalan seperti biasa dengan WhatsApp saja.

## Bot, WhatsApp langsung, dan unduh riwayat (v3.5)

- **Migrasi database berversi** dengan backup otomatis sebelum migrasi. Uji dulu pada salinan: `bash uji-migrasi.sh`. Langkah lengkap & rollback: [UPGRADE.md](UPGRADE.md#upgrade-ke-v35-bertahap).
- **Emoji** di kolom balasan (disisipkan di posisi kursor).
- **Balasan langsung dari aplikasi WhatsApp** masuk ke inbox berlabel *WhatsApp langsung* (dengan perangkat bila terbaca), dihitung respons manusia, dan menghentikan bot. **Sinkron ulang** histori setelah WA tersambung lagi.
- **Bot FAQ jam operasional & asisten malam** (bawaan mati): jawaban dari katalog resmi, booking berstatus *Menunggu konfirmasi CS*, pengalihan ke CS untuk hal medis/keluhan/admin/harga khusus. Panduan: [BOT.md](BOT.md).
- **Unduh Riwayat Obrolan** (.xlsx) di Dashboard: tab Pesan & Ringkasan, nomor tersamarkan, dibatasi role dan cabang.

## Stabilitas login & koneksi WhatsApp (v3.4.1)

- **Aplikasi Android tidak minta login tiap hari**: sesi di aplikasi berlaku 30 hari dan diperpanjang otomatis selama dipakai (browser tetap 12 jam, diperpanjang saat aktif).
- **Nama perangkat "MAC Inbox"** di HP klinik › Perangkat tertaut (bukan "Other device"), supaya tidak dikira perangkat asing lalu dikeluarkan. Berlaku setelah scan QR berikutnya.
- **Riwayat koneksi WhatsApp** di Pengaturan, dan **peringatan ke HP admin/supervisor** kalau WhatsApp terputus sendiri.
- **Sinkron label berjeda** (1,5 detik per operasi, di latar) dan label yang gagal tidak dicoba terus-menerus, supaya WhatsApp tidak melihat lonjakan perubahan.
- Upgrade otomatis mengambil **WAHA versi terbaru** (`docker compose pull waha`).

## Iklan asal di chat (v3.4)

Pelanggan yang chat dari iklan **Click-to-WhatsApp** (Instagram/Facebook) atau iklan Instagram DM sekarang membawa **kartu iklan** di pesan pertamanya:

- teks/judul iklan, thumbnail, tombol **Lihat iklan / post**, ID iklan,
- teks **salam otomatis WA Business** yang dilihat pelanggan,
- label 📣 **Iklan** di daftar chat dan judul iklan di kepala chat,
- kotak **Datang dari iklan** di Profil pelanggan; sumber otomatis "Meta Ads" (sumber yang diisi CS tidak ditimpa),
- Excel: kolom *Iklan asal* & *Link iklan*, rekap *Per iklan asal*; bisa dicari dengan ID iklan.

Opsional: isi token Meta Ads (izin `ads_read`) di **Pengaturan › Meta Ads** atau `META_ADS_TOKEN` di `.env.local` / `.env`, agar nama **campaign › ad set › iklan** dan gambar iklannya tampil di strip atas chat. Tanpa token pun, promo resmi tetap tampil bila ID iklan sudah dipasangkan di katalog bot.

Kalau kartu iklan tidak muncul untuk chat dari iklan: admin buka Detail chat tersebut › **Data diagnosa pesan (admin)**, lalu kirim file JSON-nya ke developer untuk dicek formatnya.

## Pembagian otomatis, koneksi WA, dan tampilan HP (v3.3)

- **Pembagian chat otomatis** (Pengaturan › Pembagian chat otomatis, bawaan: mati). Chat baru langsung diberikan ke satu CS.
  - *Beban paling ringan*: ke CS dengan chat aktif (24 jam terakhir) paling sedikit.
  - *Bergiliran rata*: bergantian, CS yang paling lama tidak dapat chat menerima berikutnya.
  - Opsi: batas chat aktif per CS, dan hanya CS yang sedang online (web atau aplikasi Android).
  - CS menekan **Siap / Istirahat** (sidebar web, atau header aplikasi). Admin dan supervisor bisa mengatur siapa yang ikut dibagi. Supervisor tidak ikut dibagi secara bawaan.
  - Kalau tidak ada CS yang siap, chat menunggu di "Belum diambil" dan dibagi otomatis begitu ada CS siap.
- **Reminder belum membalas**: 3, 6, dan 24 jam (sebelumnya 1, 3, 6, 30 jam).
- **Koneksi WhatsApp tanpa restart server**: Pengaturan › Koneksi WhatsApp punya tombol *Putuskan nomor ini*, *Sambungkan / tampilkan QR*, dan *Muat ulang koneksi*, plus opsi kode tautan (tanpa scan). Status "WA gagal" otomatis dibersihkan saat menekan Sambungkan.
- **Tampilan HP / aplikasi Android 1.2**: tab bawah (Chat, Reminder, Menu), chat layar penuh, tombol 📞 Telepon (tercatat di Riwayat), balasan cepat satu ketuk, tombol besar *Ambil tiket*, kartu reminder dengan tombol Telepon / Chat / Selesai, dan setelah menelepon langsung ditanya hasilnya.

Cara memasang versi baru di server yang sudah jalan (push, upgrade Mac/VPS, APK, cek, rollback): **[UPGRADE.md](UPGRADE.md)**.

## Catatan penting

- **Koneksi tidak resmi.** WAHA memakai jalur WhatsApp Web. Utamakan untuk membalas chat masuk, dan jangan menaikkan batas blast.
- **Sinkron label** bersifat satu arah. Label yang diubah langsung di HP tidak ikut masuk ke aplikasi. Kalau status sinkron gagal (WA terputus), klik "Sinkron ulang" di Pengaturan.
- **Nomor WhatsApp**: WhatsApp kadang memberi ID `@lid` alih-alih nomor. Aplikasi mencoba mengambil nomor aslinya dari data pesan atau dari WAHA. Kalau tetap tidak didapat, chat tetap bisa dibalas dan tampil sebagai "ID WA".
- **Privasi**: jangan mencatat keluhan medis atau foto di kolom catatan. Batasi akses dengan role yang sesuai.

## Cek pertama kali dengan WhatsApp sungguhan

| Cek | Cara |
| --- | --- |
| Chat masuk muncul dan nomornya terbaca | Kirim "Halo #TES01" dari nomor lain |
| Label muncul di WhatsApp Business HP | Pasang label di aplikasi, lalu lihat chat tersebut di HP |
| Suara notifikasi berbunyi | Klik sekali di halaman dulu (aturan browser), lalu kirim chat baru |
| Balasan tidak dobel | Ambil tiket, kirim balasan, cek percakapan |
| Reminder 3 jam muncul | Balas pelanggan tes, jangan dibalas balik, cek "Perlu Di-reminder" setelah 3 jam |

Kalau ada yang tidak sesuai, kirim potongan `docker compose logs app waha`.
