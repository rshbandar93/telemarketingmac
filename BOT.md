# Bot FAQ & Asisten Malam (v3.5)

Bot bawaan **mati** setelah upgrade. Semua diatur di **Pengaturan › Bot & asisten malam** (hanya admin).

## Cara kerja singkat

| Mode | Kapan | Yang menjawab |
| --- | --- | --- |
| Mati | — | Tidak ada; semua ke CS seperti biasa |
| FAQ jam operasional | Di dalam jam operasional | Aturan aplikasi, dari katalog resmi, info cabang, dan FAQ. Tanpa AI |
| Asisten malam | Di luar jam operasional | Aturan aplikasi dulu; AI hanya untuk merangkai jawaban dari katalog. Kalau AI gagal: jawaban FAQ, atau diantrekan ke CS shift berikutnya |

Yang **selalu diputuskan aplikasi, bukan AI**: harga (harus ada di katalog), status booking, dan pengalihan ke CS.

- Booking dari bot berstatus **Menunggu konfirmasi CS**. Baru menjadi *Booking terkonfirmasi* setelah CS mengubah status booking ke *Terjadwal* di detail pelanggan.
- Langsung dialihkan ke CS: minta admin/CS, pertanyaan kecocokan medis, keluhan setelah treatment, minta harga khusus, dan harga di iklan yang berbeda dengan katalog. Di jam operasional chat langsung dibagi ke CS (aturan pembagian yang sudah ada); di luar jam masuk reminder **Dialihkan dari bot** untuk shift berikutnya.
- Bot **berhenti** di percakapan itu begitu CS membalas (dari inbox atau langsung dari HP WhatsApp), mengambil tiket, atau memindahkan chat. Bot tidak menjawab lagi selama 12 jam setelah balasan manusia.
- Bot hanya untuk WhatsApp (tidak untuk Instagram/Threads), tidak menjawab kontak yang opt-out atau berstatus selain Aktif, maksimal 12 pesan per percakapan (bisa diubah).

## Yang perlu diisi, berurutan

1. **Jam operasional (WIB)** per hari, format `09:00-21:00`; kosong = tutup.
2. **Info cabang untuk bot**: alamat, link Google Maps (https), jam buka. Dipakai untuk pertanyaan lokasi.
3. **Katalog resmi**: setiap promo dan layanan dengan nama, harga, isi paket, cabang, syarat, kata kunci. Untuk promo dari iklan, isi **ID iklan** Meta (pisahkan koma; terlihat di kartu iklan pada chat). Lead dari iklan dengan ID itu langsung dijawab sesuai promo; kalau harga di teks iklan/salam otomatis berbeda dengan katalog (mis. iklan 699K, katalog 799K), harga tidak disebut dan chat ditandai *Cek harga iklan* untuk CS.
4. **FAQ**: pertanyaan, kata kunci, jawaban. Hanya untuk informasi umum (parkir, pembayaran, durasi), bukan saran medis.
5. **Pricelist resmi**: teks ringkas dan/atau link https.
6. **Coba bot**: ketik contoh pertanyaan pasien, lihat jawaban tanpa mengirim apa pun.
7. Nyalakan **FAQ di jam operasional**. Pantau 1–2 hari.
8. Untuk malam: pilih **Provider** (OpenAI atau Anthropic), isi **API key**, tekan **Tes koneksi AI**, lalu nyalakan **Asisten malam**.

### API key

- Disimpan terenkripsi di server (AES-256-GCM dengan `APP_SECRET`), tidak pernah dikirim ke browser; layar hanya menampilkan 4 karakter terakhir.
- Alternatif: isi di `.env.local` sebagai `OPENAI_API_KEY=` atau `ANTHROPIC_API_KEY=`, lalu upgrade/restart. Nilai di `.env.local` mengalahkan yang diisi di layar.
- Nama model bisa diubah di layar (bawaan `gpt-6-luna` / `claude-haiku-5-5`); pastikan model tersedia di akun API Anda. Model OpenAI lama (gpt-4.x) maupun baru (GPT-5 ke atas) didukung; parameter permintaan disesuaikan otomatis. `gpt-4.1-mini` dihentikan OpenAI pada 14 Januari 2027.

### Data yang dikirim ke AI

Hanya katalog publik, info cabang, dan maksimal 6 pesan terakhir dengan nomor telepon dan email disamarkan. Tidak dikirim: nama pasien, nomor, catatan, label, riwayat booking. Jawaban AI dicek aplikasi sebelum dikirim: harga harus ada di katalog, tidak boleh menyatakan booking terkonfirmasi, link hanya dari daftar resmi. Kalau tidak lolos, dipakai jawaban cadangan.

## SLA yang tercatat terpisah

Per percakapan: jawaban bot pertama, waktu dialihkan ke CS, respons manusia pertama, dan booking terkonfirmasi. Definisi SLA manusia yang lama (balasan pertama CS) tidak berubah; pesan bot dan blast tidak dihitung sebagai respons manusia. Semua kolom ini ikut di tab *Ringkasan* pada Unduh Riwayat Obrolan.
