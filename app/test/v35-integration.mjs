// Uji integrasi v3.5: emoji, WhatsApp langsung, sinkron histori, bot FAQ & malam, ekspor riwayat.
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { DatabaseSync } from 'node:sqlite';
const B = 'http://localhost:8097', W = 'http://localhost:3995', AI = 'http://localhost:4010';
let ok = 0, fail = 0;
const check = (n, c, x = '') => { if (c) { ok++; console.log('  ✓', n); } else { fail++; console.log('  ✗', n, typeof x === 'string' ? x : JSON.stringify(x)); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const jar = {};
async function api(w, path, o = {}) {
  const r = await fetch(B + path, { ...o, headers: { 'Content-Type': 'application/json', cookie: jar[w] || '' }, body: o.body ? JSON.stringify(o.body) : undefined });
  const sc = r.headers.get('set-cookie'); if (sc) jar[w] = sc.split(';')[0];
  const t = await r.text(); try { return { s: r.status, j: JSON.parse(t) }; } catch { return { s: r.status, j: t }; }
}
const mock = (path, body) => fetch(W + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) }).then((r) => r.json());
let seq = 0;
async function inbound(phone, body, extra = {}) {
  const id = extra.id || `false_${phone}@c.us_IN${Date.now()}${++seq}`;
  await fetch(`${B}/webhook/waha?token=dev`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ event: 'message.any', payload: { id, from: `${phone}@c.us`, fromMe: false, body, timestamp: extra.ts || Math.floor(Date.now() / 1000), _data: { Info: { PushName: extra.name || 'Pelanggan' }, ...(extra.data || {}) } } }) });
  await sleep(120);
  return id;
}
async function fromPhone(phone, body, extra = {}) {
  const id = extra.id || `true_${phone}@c.us_PH${Date.now()}${++seq}`;
  await fetch(`${B}/webhook/waha?token=dev`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ event: 'message.any', payload: { id, from: '6281200000000@c.us', to: `${phone}@c.us`, fromMe: true, body, timestamp: extra.ts || Math.floor(Date.now() / 1000), _data: { Info: { Sender: extra.sender || '6281200000000:0@s.whatsapp.net' } } } }) });
  await sleep(120);
  return id;
}
const chat = async (phone) => (await api('a', `/api/chats/${phone}@c.us`)).j;
const sentTo = async (phone) => (await (await fetch(W + '/mock/state')).json()).sent.filter((x) => x.chatId === `${phone}@c.us`);
const db = new DatabaseSync(process.env.TEST_DB || '/tmp/v35/data/t.db');

await api('a', '/api/login', { method: 'POST', body: { user: 'Rizky', pass: 'admin123' } });
const roles = (await api('a', '/api/users')).j.roles;
await api('a', '/api/users', { method: 'POST', body: { name: 'Dewi', password: 'pass123', roleId: roles.find((r) => r.name === 'Customer Service').id } });
await api('a', '/api/users', { method: 'POST', body: { name: 'Budi', password: 'pass123', roleId: roles.find((r) => r.name === 'Supervisor').id } });
await api('d', '/api/login', { method: 'POST', body: { user: 'Dewi', pass: 'pass123' } });
await api('s', '/api/login', { method: 'POST', body: { user: 'Budi', pass: 'pass123' } });

console.log('0. Migrasi');
const mig = db.prepare('SELECT version FROM schema_migrations ORDER BY version').all().map((r) => r.version);
check('migrasi v3.5 tercatat', mig.join(',').startsWith('2026.12.03-1,2026.12.03-2,2026.12.03-3'), mig);
check('bot bawaan mati', (await api('a', '/api/bot')).j.now.mode === 'off');

console.log('1. Emoji');
const EMO = 'Halo Kak 👋🏽 dokter 👩‍⚕️ siap 🇮🇩 ❤️ =1+1 😊';
const p1 = '6281111000001';
await inbound(p1, 'Mau tanya 🙏🏻 👨‍👩‍👧 ✨');
await api('d', `/api/chats/${p1}@c.us/claim`, { method: 'POST' });
let r = await api('d', `/api/chats/${p1}@c.us/send`, { method: 'POST', body: { text: EMO } });
check('kirim teks + emoji berhasil', r.s === 200, r.j);
const sent1 = (await sentTo(p1)).at(-1);
check('teks ke WhatsApp sama persis (ZWJ, warna kulit, bendera)', sent1?.text === EMO, sent1?.text);
let c1 = await chat(p1);
check('riwayat inbox menyimpan emoji utuh (keluar & masuk)', c1.messages.some((m) => m.body === EMO) && c1.messages.some((m) => m.body === 'Mau tanya 🙏🏻 👨‍👩‍👧 ✨'));
check('emoji tunggal tersimpan', (await inbound(p1, '👍'), (await chat(p1)).messages.some((m) => m.body === '👍')));

console.log('2. Kiriman inbox tidak ganda (webhook balik sebelum/sesudah respons, format ID berbeda)');
for (const mode of ['before', 'before-keyonly', 'after']) {
  await mock('/mock/config', { echo: mode });
  const txt = `Tes ${mode} ✅`;
  await api('d', `/api/chats/${p1}@c.us/send`, { method: 'POST', body: { text: txt } });
  await sleep(250);
  const rows = (await chat(p1)).messages.filter((m) => m.body === txt);
  check(`echo ${mode}: satu baris, sumber CS inbox, pengirim Dewi`, rows.length === 1 && rows[0].source === 'inbox' && rows[0].sent_by === 'Dewi', rows);
}
await mock('/mock/config', { echo: 'none' });

console.log('3. Balasan langsung dari aplikasi WhatsApp');
const p2 = '6281111000002';
const tIn = Math.floor(Date.now() / 1000) - 120;
await inbound(p2, 'Halo kak', { ts: tIn });
const tOut = Math.floor(Date.now() / 1000) - 60;
const phId = await fromPhone(p2, 'Halo juga kak, dari HP 📱', { ts: tOut });
let c2 = await chat(p2);
const d1 = c2.messages.find((m) => m.body === 'Halo juga kak, dari HP 📱');
check('tampil di riwayat sebagai WhatsApp langsung', d1?.source === 'wa_direct' && !d1.sent_by, d1);
check('perangkat pengirim terverifikasi: HP utama klinik', d1?.sender_device === 'HP utama klinik', d1?.sender_device);
check('waktu kirim asli dipakai', d1?.ts === tOut * 1000, [d1?.ts, tOut * 1000]);
check('respons manusia pertama tercatat dari waktu asli', c2.contact.human_first_reply_at === tOut * 1000 && c2.contact.first_reply_at === tOut * 1000);
await fromPhone(p2, 'Halo juga kak, dari HP 📱', { id: phId, ts: tOut });
await fromPhone(p2, 'Halo juga kak, dari HP 📱', { id: phId.split('_').pop(), ts: tOut });
check('webhook berulang (ID sama / format beda) tidak menggandakan', (await chat(p2)).messages.filter((m) => m.body === 'Halo juga kak, dari HP 📱').length === 1);
await fromPhone(p2, 'Dari WhatsApp Web', { sender: '6281200000000:12@s.whatsapp.net' });
check('perangkat tertaut lain dikenali', (await chat(p2)).messages.find((m) => m.body === 'Dari WhatsApp Web')?.sender_device === 'Perangkat tertaut lain (#12)');
check('aturan assignment tetap: balasan HP tidak mengubah PIC', (await chat(p2)).contact.assigned_to === null);

console.log('4. Sinkron ulang histori');
const p3 = '6281111000003';
const hOld = Math.floor(Date.now() / 1000) - 2 * 3600;
await mock('/mock/history', { messages: [
  { id: `false_${p3}@c.us_HIST1`, from: `${p3}@c.us`, to: '6281200000000@c.us', fromMe: false, body: 'Pesan saat WA putus 😥', timestamp: hOld, _data: {} },
  { id: `true_${p3}@c.us_HIST2`, from: '6281200000000@c.us', to: `${p3}@c.us`, fromMe: true, body: 'Dibalas dari HP saat putus', timestamp: hOld + 60, _data: { Info: { Sender: '6281200000000:0@s.whatsapp.net' } } },
  { id: `false_${p3}@c.us_OLD`, from: `${p3}@c.us`, fromMe: false, body: 'Terlalu lama', timestamp: Math.floor(Date.now() / 1000) - 30 * 3600, _data: {} },
] });
r = await api('a', '/api/wa/resync', { method: 'POST', body: { hours: 6 } });
check('sinkron: pesan dalam periode dimuat, di luar periode tidak', r.j.inserted >= 2 && !(await chat(p3)).messages.some((m) => m.body === 'Terlalu lama'), r.j);
const c3 = await chat(p3);
check('urutan & waktu asli histori', c3.messages[0].ts === hOld * 1000 && c3.messages[1].source === 'wa_direct');
r = await api('a', '/api/wa/resync', { method: 'POST', body: { hours: 6 } });
check('sinkron ulang kedua tidak menggandakan', r.j.inserted === 0 && (await chat(p3)).messages.length === 2, r.j);
check('CS tidak boleh sinkron', (await api('d', '/api/wa/resync', { method: 'POST', body: {} })).s === 403);

console.log('5. Bot FAQ jam operasional');
const allDay = Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((d) => [d, '00:00-23:59']));
await api('a', '/api/branches', { method: 'POST', body: { name: 'Senopati' } });
const br = (await api('a', '/api/bot')).j.branches[0];
await api('a', `/api/branches/${br.id}/info`, { method: 'PUT', body: { address: 'Jl. Senopati No. 12, Jakarta Selatan', maps_url: 'https://maps.app.goo.gl/abc', hours_note: '09.00–21.00' } });
await api('a', '/api/bot/catalog', { method: 'POST', body: { kind: 'promo', name: 'Botox Promo Desember', price: 699000, package: 'Botox 1 area + konsultasi dokter', branch_id: br.id, terms: 'Berlaku s.d. 31 Des', ad_ids: '120000000000000001', keywords: 'botox' } });
await api('a', '/api/bot/catalog', { method: 'POST', body: { kind: 'service', name: 'Facial Acne', price: 350000, keywords: 'facial, jerawat' } });
await api('a', '/api/bot/faq', { method: 'POST', body: { question: 'Bisa bayar kartu kredit?', keywords: 'kartu kredit, cicilan, debit', answer: 'Bisa Kak, kami menerima debit dan kartu kredit.' } });
r = await api('a', '/api/bot', { method: 'PUT', body: { bot_faq_on: true, bot_hours: allDay, bot_debounce_sec: 2 } });
check('mode sekarang FAQ', r.j.now.mode === 'faq', r.j.now);

const wait = () => sleep(2900);
const adData = (greet, body) => ({ Message: { extendedTextMessage: { text: 'x', contextInfo: { externalAdReply: { sourceType: 'ad', sourceID: '120000000000000001', sourceURL: 'https://www.instagram.com/p/X/', body, greetingMessageBody: greet } } } } });
// 5a. Iklan dengan harga cocok
const a1 = '6281222000001';
await inbound(a1, 'Hello! Can I get more info on this?', { data: adData('Halo! Promo Botox 699k ya kak', 'Botox 699K khusus Desember') });
await wait();
let s1 = await sentTo(a1);
check('lead iklan dijawab sekali dengan katalog (nama, harga, isi, cabang, syarat)', s1.length === 1 && /Botox Promo Desember/.test(s1[0].text) && /Rp699\.000/.test(s1[0].text) && /Senopati/.test(s1[0].text) && /31 Des/.test(s1[0].text), s1.map((x) => x.text));
let ca1 = await chat(a1);
const botMsg = ca1.messages.find((m) => m.from_me);
check('pesan bot bersumber Bot, tidak dihitung SLA manusia', botMsg?.source === 'bot' && !ca1.contact.first_reply_at && !ca1.contact.human_first_reply_at && !!ca1.contact.bot_first_answer_at);
check('bot memperkenalkan diri sebagai asisten otomatis', /asisten otomatis/.test(s1[0].text));
// 5b. Harga iklan ≠ salam
const a2 = '6281222000002';
await inbound(a2, 'Hello! Can I get more info on this?', { data: adData('Halo! Botox 799k ada yang bisa dibantu?', 'Botox 699K') });
await wait();
const s2 = await sentTo(a2); const ca2 = await chat(a2);
check('harga tidak selaras → tidak menyebut harga, ditandai untuk CS', s2.length === 1 && !/Rp\d/.test(s2[0].text) && /dikonfirmasi/.test(s2[0].text) && /799\.000/.test(ca2.contact.ad_check || ''), [s2.map((x) => x.text), ca2.contact.ad_check]);
check('dialihkan ke CS dengan alasan harga iklan', ca2.contact.bot_state === 'handoff' && /Harga iklan/.test(ca2.contact.handoff_reason || ''));
// 5c. Lokasi & pricelist
const a3 = '6281222000003';
await inbound(a3, 'Alamat kliniknya di mana kak?');
await wait();
let s3 = await sentTo(a3);
check('lokasi: alamat + Maps cabang', s3.length === 1 && /Jl\. Senopati/.test(s3[0].text) && /maps\.app\.goo\.gl/.test(s3[0].text), s3.map((x) => x.text));
await inbound(a3, 'Harga facial berapa?');
await wait();
s3 = await sentTo(a3);
check('harga spesifik dijawab dari katalog', s3.length === 2 && /Facial Acne/.test(s3[1].text) && /Rp350\.000/.test(s3[1].text), s3.map((x) => x.text));
// 5d. Pesan beruntun digabung → satu jawaban; webhook ganda tidak menambah jawaban
const a4 = '6281222000004';
const dupId = await inbound(a4, 'Halo');
await inbound(a4, 'Mau tanya');
await inbound(a4, 'bisa bayar pakai kartu kredit?');
await inbound(a4, 'bisa bayar pakai kartu kredit?', { id: dupId.replace('IN', 'XX') && dupId });
await wait();
const s4 = await sentTo(a4);
check('3 pesan beruntun + webhook ganda → tepat 1 jawaban (FAQ)', s4.length === 1 && /kartu kredit/.test(s4[0].text), s4.map((x) => x.text));
// 5e. Booking
const a5 = '6281222000005';
await inbound(a5, 'Mau booking botox kak');
await wait();
let s5 = await sentTo(a5);
check('booking: menanyakan yang kurang (hari)', s5.length === 1 && /hari\/tanggal/.test(s5[0].text), s5.map((x) => x.text));
await inbound(a5, 'besok jam 10 ya');
await wait();
s5 = await sentTo(a5);
let ca5 = await chat(a5);
check('booking lengkap → ringkasan + "menunggu konfirmasi CS"', s5.length === 2 && /menunggu konfirmasi CS/i.test(s5[1].text) && /Botox Promo Desember/.test(s5[1].text) && /10\.00/.test(s5[1].text), s5.map((x) => x.text));
check('status booking Menunggu konfirmasi CS (belum terkonfirmasi)', ca5.contact.booking_status === 'Menunggu konfirmasi CS' && !ca5.contact.booking_confirmed_at && ca5.contact.bot_state === 'handoff');
await inbound(a5, 'oke kak ditunggu');
await wait();
check('setelah pengalihan bot diam', (await sentTo(a5)).length === 2);
await api('a', `/api/chats/${a5}@c.us`, { method: 'PATCH', body: { booking_status: 'Terjadwal', booking_date: '2026-12-20' } });
ca5 = await chat(a5);
check('CS mengunci jadwal → booking terkonfirmasi tercatat', !!ca5.contact.booking_confirmed_at && JSON.parse(ca5.contact.booking_request).status === 'confirmed');
// 5f. Pertanyaan medis → langsung CS
const a6 = '6281222000006';
await inbound(a6, 'Kak saya lagi hamil, aman gak botox?');
await wait();
const s6 = await sentTo(a6); const ca6 = await chat(a6);
check('medis → pengalihan ke CS, tanpa jawaban medis', s6.length === 1 && /CS kami/.test(s6[0].text) && ca6.contact.handoff_reason === 'Pertanyaan kecocokan medis', [s6.map((x) => x.text), ca6.contact.handoff_reason]);
// 5g. Staf membalas dari HP saat jawaban bot masih antre
const a7 = '6281222000007';
await inbound(a7, 'Lokasinya di mana?');
await sleep(500);
await fromPhone(a7, 'Halo kak, dari tim kami 🙂');
await wait();
const ca7 = await chat(a7);
check('balasan langsung WhatsApp membatalkan jawaban bot', (await sentTo(a7)).length === 0 && ca7.contact.bot_state === 'stopped', ca7.contact.bot_state);
check('jawaban bot yang antre tercatat dibatalkan', db.prepare("SELECT status FROM bot_jobs WHERE chat_id = ? ORDER BY id DESC").get(`${a7}@c.us`)?.status === 'cancelled');
await inbound(a7, 'Ok makasih');
await wait();
check('staf baru membalas → bot tidak ikut menjawab', (await sentTo(a7)).length === 0);
// 5h. Mode diubah sebelum jawaban dikirim
const a8 = '6281222000008';
await inbound(a8, 'Alamatnya di mana?');
await api('a', '/api/bot', { method: 'PUT', body: { bot_faq_on: false } });
await wait();
check('mode dimatikan → jawaban yang antre batal', (await sentTo(a8)).length === 0);
await api('a', '/api/bot', { method: 'PUT', body: { bot_faq_on: true } });
// 5i. Webhook balik dari pesan bot sendiri
await mock('/mock/config', { echo: 'before' });
const a9 = '6281222000009';
await inbound(a9, 'Harga facial berapa?');
await wait();
const ca9 = await chat(a9);
check('echo pesan bot: satu baris, sumber bot, bot tetap aktif', ca9.messages.filter((m) => m.from_me).length === 1 && ca9.messages.find((m) => m.from_me).source === 'bot' && ca9.contact.bot_state === 'active', ca9.messages);
await mock('/mock/config', { echo: 'none' });
// 5j. CS mengambil tiket di tengah proses
const a10 = '6281222000010';
await inbound(a10, 'Harga facial berapa?');
await api('d', `/api/chats/${a10}@c.us/claim`, { method: 'POST' });
await wait();
check('CS mengambil tiket → bot tidak membalas', (await sentTo(a10)).length === 0 && (await chat(a10)).contact.assigned_to === 'Dewi');

console.log('6. Asisten malam (AI)');
const jd = new Date(Date.now() + 7 * 3600000).getUTCDay();
const hoursTomorrow = Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((d) => [d, d === (jd + 1) % 7 ? '09:00-17:00' : '']));
r = await api('a', '/api/bot', { method: 'PUT', body: { bot_faq_on: true, bot_night_on: true, bot_hours: hoursTomorrow, bot_ai_provider: 'openai', key_openai: 'sk-test-0123456789abcdefghij' } });
check('mode sekarang asisten malam, AI siap', r.j.now.mode === 'night' && r.j.aiReady && r.j.keys.openai.last4 === 'ghij', r.j.now);
check('API key tidak pernah dikirim ke browser', !JSON.stringify(r.j).includes('sk-test-0123456789'));
check('API key tersimpan terenkripsi', !String(db.prepare("SELECT value FROM settings WHERE key = 'bot_ai_key_openai'").get().value).includes('sk-test'));
const n1 = '6281333000001';
await inbound(n1, 'Kak buka hari apa aja? nomor saya 0812 3456 7890 ya', { name: 'Sinta Rahma' });
await wait();
let sn = await sentTo(n1);
check('AI menjawab FAQ malam', sn.length === 1 && /Senin/.test(sn[0].text), sn.map((x) => x.text));
const calls = await (await fetch(AI + '/mock/calls')).json();
const sentToAi = JSON.stringify(calls.at(-1));
check('data ke AI dibatasi: tanpa nomor, tanpa nama pelanggan', !sentToAi.includes('0812 3456 7890') && !sentToAi.includes('Sinta') && sentToAi.includes('[nomor]'), sentToAi.slice(0, 300));
check('katalog resmi dikirim sebagai konteks', /Botox Promo Desember/.test(calls.at(-1).system));
const n2 = '6281333000002';
await inbound(n2, 'harga palsu dong');
await wait();
sn = await sentTo(n2);
check('harga di luar katalog dari AI ditolak (tidak terkirim)', !sn.some((x) => /123\.000/.test(x.text)) && db.prepare("SELECT COUNT(*) AS n FROM events WHERE type = 'bot_ai_rejected' AND chat_id = ?").get(`${n2}@c.us`).n === 1, sn.map((x) => x.text));
const n3 = '6281333000003';
await inbound(n3, 'apakah sudah terkonfirmasi?');
await wait();
check('klaim "terkonfirmasi" dari AI ditolak', !(await sentTo(n3)).some((x) => /sudah terkonfirmasi/.test(x.text)));
const n4 = '6281333000004';
await inbound(n4, 'error deh');
await wait();
const c4 = await chat(n4);
check('AI gagal → cadangan (antre ke CS) + reminder shift berikutnya', c4.contact.bot_state === 'handoff' && db.prepare("SELECT due_at FROM reminders WHERE chat_id = ? AND type = 'bot_handoff'").get(`${n4}@c.us`)?.due_at > Date.now(), c4.contact);
const n5 = '6281333000005';
await inbound(n5, 'lambat ya jawabnya?');
await sleep(2300);
await fromPhone(n5, 'Halo kak, saya CS yang piket 🙂');
await sleep(2500);
check('staf membalas saat AI masih memproses → jawaban AI dibuang', !(await sentTo(n5)).length, (await sentTo(n5)).map((x) => x.text));
await api('a', '/api/bot', { method: 'PUT', body: { bot_ai_provider: 'anthropic', key_anthropic: 'sk-ant-test-0123456789abcdef' } });
const n6 = '6281333000006';
await inbound(n6, 'Buka hari apa?');
await wait();
check('provider Anthropic juga berjalan', (await sentTo(n6)).length === 1 && (await (await fetch(AI + '/mock/calls')).json()).at(-1).url === '/v1/messages');
const n7 = '6281333000007';
await inbound(n7, 'Saya mau ngobrol sama dokter');
await wait();
check('intent handoff dari AI → antre ke CS', (await chat(n7)).contact.bot_state === 'handoff' && /CS kami online lagi besok/.test((await sentTo(n7)).at(-1)?.text || ''), (await sentTo(n7)).map((x) => x.text));
await api('a', '/api/bot', { method: 'PUT', body: { bot_faq_on: false, bot_night_on: false } });

console.log('7. Unduh Riwayat Obrolan');
const today = new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10);
async function xl(who, qs) {
  const res = await fetch(`${B}/api/export/chats.xlsx?${qs}`, { headers: { cookie: jar[who] } });
  if (res.status !== 200) return { status: res.status };
  const buf = Buffer.from(await res.arrayBuffer());
  const wb = new ExcelJS.Workbook(); await wb.xlsx.load(buf);
  return { status: 200, wb, buf };
}
let x = await xl('a', `from=${today}&to=${today}`);
check('admin mengunduh xlsx', x.status === 200);
const ws = x.wb.getWorksheet('Pesan'), rs = x.wb.getWorksheet('Ringkasan'), info = x.wb.getWorksheet('Keterangan');
check('tab Pesan, Ringkasan, Keterangan ada', !!ws && !!rs && !!info);
check('keterangan zona waktu Asia/Jakarta', info.getRow(2).getCell(2).value.includes('Asia/Jakarta'));
const rows = []; ws.eachRow((row, i) => { if (i > 1) rows.push(row.values.slice(1)); });
const hdr = ws.getRow(1).values.slice(1);
const col = (n) => hdr.indexOf(n);
check('kolom wajib ada', ['ID percakapan', 'Waktu (WIB)', 'Arah', 'Sumber pengirim', 'PIC', 'Cabang', 'Kode / ID iklan', 'Isi pesan'].every((h) => hdr.includes(h)), hdr);
check('emoji utuh di ekspor', rows.some((rw) => rw[col('Isi pesan')] === EMO));
const zip = await JSZip.loadAsync(x.buf);
const sheetXml = (await Promise.all(Object.keys(zip.files).filter((f) => f.startsWith('xl/worksheets/')).map((f) => zip.file(f).async('string')))).join('');
const sst = await zip.file('xl/sharedStrings.xml')?.async('string') || '';
check('teks "=1+1..." tersimpan sebagai teks literal, bukan rumus', !sheetXml.includes('<f>') && !/t="str"/.test(sheetXml) && sst.includes('=1+1') && rows.some((rw) => String(rw[col('Isi pesan')]).includes('=1+1')));
const srcs = new Set(rows.map((rw) => rw[col('Sumber pengirim')]));
check('sumber pengirim: Pelanggan, CS inbox, WhatsApp langsung, Bot', ['Pelanggan', 'CS inbox', 'WhatsApp langsung', 'Bot'].every((v) => srcs.has(v)), [...srcs]);
check('nomor disamarkan bawaan', rows.every((rw) => !rw[col('Nomor pelanggan')] || String(rw[col('Nomor pelanggan')]).includes('*')));
const sumRows = []; rs.eachRow((row, i) => { if (i > 1) sumRows.push(row.values.slice(1)); });
const sh = rs.getRow(1).values.slice(1);
check('ringkasan: satu baris per percakapan dengan waktu bot/manusia/pengalihan', sumRows.length === new Set(rows.map((rw) => rw[0])).size && sh.includes('Jawaban bot pertama (WIB)') && sh.includes('Respons manusia pertama (WIB)') && sh.includes('Dialihkan ke CS (WIB)'));
x = await xl('a', `from=${today}&to=${today}&unmask=1`);
const r2 = []; x.wb.getWorksheet('Pesan').eachRow((row, i) => { if (i > 1) r2.push(row.values.slice(1)); });
check('admin bisa tampilkan nomor lengkap', r2.some((rw) => /^\+62\d+$/.test(rw[col('Nomor pelanggan')])));
x = await xl('a', `from=${today}&to=${today}&ad=iklan`);
const r3 = []; x.wb.getWorksheet('Ringkasan').eachRow((row, i) => { if (i > 1) r3.push(row.values.slice(1)); });
check('filter sumber iklan', r3.length >= 2 && r3.every((rw) => String(rw[sh.indexOf('Kode / ID iklan')] || '').length > 0));
check('CS tanpa izin laporan ditolak', (await xl('d', `from=${today}&to=${today}`)).status === 403);
x = await xl('s', `from=${today}&to=${today}&unmask=1`);
const r4 = []; x.wb.getWorksheet('Pesan').eachRow((row, i) => { if (i > 1) r4.push(row.values.slice(1)); });
check('supervisor: unmask diabaikan (bukan admin)', r4.every((rw) => !rw[col('Nomor pelanggan')] || String(rw[col('Nomor pelanggan')]).includes('*')));
const ex = (await api('a', '/api/audit?type=export_chats')).j.rows;
check('aktivitas ekspor tercatat', ex.length >= 3 && ex.some((e) => e.user === 'Budi'));

console.log(`\n${ok} lulus, ${fail} gagal`);
process.exit(fail ? 1 : 0);
