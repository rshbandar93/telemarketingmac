// Simulasi chat masuk ke aplikasi, seolah-olah dari WhatsApp.
// Pakai:  npm run simulate -- "Nama" "Isi pesan #FB01" [nomor]
//         npm run simulate -- --seed      (isi 6 chat contoh)
const APP = process.env.APP_URL || `http://localhost:${process.env.PORT || 8080}`;
const TOKEN = process.env.WEBHOOK_TOKEN || 'dev';

async function send(name, body, phone) {
  const res = await fetch(`${APP}/webhook/waha?token=${encodeURIComponent(TOKEN)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      event: 'message.any',
      session: 'default',
      payload: {
        id: `sim_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        timestamp: Math.floor(Date.now() / 1000),
        from: `${phone}@c.us`, fromMe: false, body, hasMedia: false,
        _data: { pushName: name },
      },
    }),
  });
  console.log(res.ok ? `✓ ${name} (${phone}): ${body}` : `✗ gagal (${res.status}). Aplikasi sudah jalan di ${APP}?`);
}

const args = process.argv.slice(2);
if (args[0] === '--seed') {
  const seed = [
    ['Contoh Sari', 'Halo kak, mau tanya treatment facial untuk kulit berjerawat #FB01'],
    ['Contoh Mila', 'Kak, jadwal hari Sabtu masih ada? #FB02'],
    ['Contoh Dina', 'Lokasi kliniknya di mana ya kak?'],
    ['Contoh Lala', 'Permisi, mau konsultasi dulu boleh?'],
    ['Contoh Ayu', 'Harga paket peeling berapa kak? #FB01'],
    ['Contoh Nisa', 'Halo, masih buka hari Minggu?'],
  ];
  for (let i = 0; i < seed.length; i++) await send(seed[i][0], seed[i][1], `62812000000${i + 1}`);
} else if (args.length >= 2) {
  await send(args[0], args[1], args[2] || `62812${Math.floor(1e6 + Math.random() * 9e6)}`);
} else {
  console.log('Pakai: npm run simulate -- "Nama" "Isi pesan" [nomor]   atau   npm run simulate -- --seed');
}
