// Uji v3.5.1: balasan otomatis WhatsApp Business / Meta dan perkiraan campaign.
// Jalankan setelah test/v35-integration.mjs pada server yang sama (memakai akun Rizky & Dewi).
import ExcelJS from 'exceljs';
import { DatabaseSync } from 'node:sqlite';
const B = process.env.TEST_BASE || 'http://localhost:8097';
let ok = 0, fail = 0;
const check = (n, c, x = '') => { if (c) { ok++; console.log('  ✓', n); } else { fail++; console.log('  ✗', n, typeof x === 'string' ? x : JSON.stringify(x)); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const jar = {};
async function api(w, path, o = {}) {
  const r = await fetch(B + path, { ...o, headers: { 'Content-Type': 'application/json', cookie: jar[w] || '' }, body: o.body ? JSON.stringify(o.body) : undefined });
  const sc = r.headers.get('set-cookie'); if (sc) jar[w] = sc.split(';')[0];
  const t = await r.text(); try { return { s: r.status, j: JSON.parse(t) }; } catch { return { s: r.status, j: t }; }
}
let seq = 0;
const hook = (payload) => fetch(`${B}/webhook/waha?token=dev`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ event: 'message.any', payload }) }).then(() => sleep(150));
const inbound = (phone, body, data = {}) => hook({ id: `false_${phone}@c.us_AI${Date.now()}${++seq}`, from: `${phone}@c.us`, fromMe: false, body, timestamp: Math.floor(Date.now() / 1000), _data: { Info: { PushName: 'Pasien' }, ...data } });
const fromPhone = (phone, body, data = {}) => hook({ id: `true_${phone}@c.us_AR${Date.now()}${++seq}`, from: '6281200000000@c.us', to: `${phone}@c.us`, fromMe: true, body, timestamp: Math.floor(Date.now() / 1000), _data: { Info: { Sender: '6281200000000:0@s.whatsapp.net' }, ...data } });
const db = new DatabaseSync(process.env.TEST_DB || '/tmp/v35/data/t.db');
const contact = (phone) => db.prepare('SELECT * FROM contacts WHERE chat_id = ?').get(`${phone}@c.us`);
const lastOut = (phone) => db.prepare('SELECT * FROM messages WHERE chat_id = ? AND from_me = 1 ORDER BY ts DESC, rowid DESC LIMIT 1').get(`${phone}@c.us`);

await api('a', '/api/login', { method: 'POST', body: { user: 'Rizky', pass: 'admin123' } });
await api('d', '/api/login', { method: 'POST', body: { user: 'Dewi', pass: 'pass123' } });

console.log('0. Migrasi');
check('migrasi 2026.12.03-4 tercatat', !!db.prepare("SELECT 1 FROM schema_migrations WHERE version = '2026.12.03-4'").get());
check('CS tidak boleh mengatur balasan otomatis', (await api('d', '/api/auto-replies')).s === 403);

const GREET = 'Terima kasih sudah menghubungi Klinik 🙏 CS kami akan membalas dalam beberapa menit. Promo Natal: Glow Peel 499K!';
console.log('1. Sebelum didaftarkan: tercatat WhatsApp langsung, muncul sebagai usulan');
const pre = ['6282200000101', '6282200000102', '6282200000103'];
for (const ph of pre) { await inbound(ph, 'Halo kak'); await fromPhone(ph, GREET); }
check('salam otomatis dari HP tampil di chat (WhatsApp langsung)', lastOut(pre[0])?.source === 'wa_direct' && lastOut(pre[0])?.body === GREET);
check('(perilaku lama) sempat dihitung respons manusia', !!contact(pre[0]).human_first_reply_at);
check('payload contoh disimpan untuk diagnosa', db.prepare("SELECT COUNT(*) n FROM raw_events WHERE kind = 'direct_fast'").get().n >= 3);
let ar = (await api('a', '/api/auto-replies')).j;
check('teks muncul sebagai usulan (≥3 chat)', ar.candidates.some((c) => c.body === GREET && c.chats >= 3), ar.candidates);

console.log('2. Didaftarkan dengan campaign → data lama diperbaiki');
let r = await api('a', '/api/auto-replies', { method: 'PUT', body: { items: [{ text: GREET, campaign: 'Promo Natal Glow Peel' }] } });
check('tersimpan dan 3 pesan lama ditandai otomatis', r.s === 200 && r.j.reclassified.messages === 3 && r.j.reclassified.contacts === 3, r.j);
check('sumber pesan lama jadi balasan otomatis', lastOut(pre[0]).source === 'auto');
check('SLA manusia dihitung ulang (belum ada balasan manusia → kosong)', contact(pre[0]).human_first_reply_at === null && contact(pre[0]).first_reply_at === null);
ar = (await api('a', '/api/auto-replies')).j;
check('usulan hilang setelah didaftarkan', !ar.candidates.some((c) => c.body === GREET));
check('daftar berisi campaign', ar.items[0]?.campaign === 'Promo Natal Glow Peel');

console.log('3. Pesan baru: dikenali, campaign diperkirakan, bukan respons CS');
const p2 = '6282200000104';
await inbound(p2, 'Halo');
await fromPhone(p2, GREET.replace('  ', ' ') + '\n');
let c2 = contact(p2), m2 = lastOut(p2);
check('ditandai balasan otomatis (spasi/baris akhir berbeda tetap cocok)', m2.source === 'auto', m2.source);
check('tidak dihitung respons manusia / SLA lama', !c2.human_first_reply_at && !c2.first_reply_at);
check('tidak memulai rantai "belum membalas"', !c2.wait_customer_since);
check('perkiraan campaign dari balasan otomatis', c2.campaign_guess === 'Promo Natal Glow Peel' && c2.campaign_guess_via === 'balasan otomatis', [c2.campaign_guess, c2.campaign_guess_via]);
check('bot tidak dihentikan oleh balasan otomatis', c2.bot_state !== 'stopped' && c2.bot_state !== 'handoff', c2.bot_state);
const chatRes = (await api('a', `/api/chats/${p2}@c.us`)).j;
check('detail chat mengirim sumber auto + perkiraan campaign', chatRes.messages.some((m) => m.source === 'auto') && chatRes.contact.campaign_guess === 'Promo Natal Glow Peel');
await api('d', `/api/chats/${p2}@c.us/claim`, { method: 'POST' });
await api('d', `/api/chats/${p2}@c.us/send`, { method: 'POST', body: { text: 'Halo Kak, saya Dewi 😊' } });
await sleep(200);
check('balasan CS sesudahnya tetap jadi respons manusia pertama', !!contact(p2).human_first_reply_at && !!contact(p2).first_reply_at);
const lst = (await api('a', `/api/chats?filter=all&q=${encodeURIComponent('Glow Peel')}`)).j;
check('pencarian chat menemukan lewat nama campaign perkiraan', (lst.chats || lst).some?.((c) => c.chat_id === `${p2}@c.us`), Object.keys(lst));

console.log('4. Tanda "automated" dari data WhatsApp');
const p3 = '6282200000105';
await inbound(p3, 'Pagi');
await fromPhone(p3, 'Maaf kami sedang tutup, kami balas besok ya Kak.', { Message: { extendedTextMessage: { text: 'x', contextInfo: { isAutomatedMessage: true } } } });
check('teks belum terdaftar tapi bertanda automated → otomatis', lastOut(p3).source === 'auto', lastOut(p3).source);
check('tanpa campaign terdaftar & tanpa katalog cocok → tidak menebak', !contact(p3).campaign_guess);

console.log('5. Perkiraan dari pesan pertama pasien (katalog resmi)');
await api('a', '/api/bot/catalog', { method: 'POST', body: { kind: 'promo', name: 'Paket Glow Natal', price: 599000, keywords: 'glow natal' } });
const p4 = '6282200000106';
await inbound(p4, 'Halo kak mau info Glow Natal dong');
check('pesan pertama cocok satu item katalog → perkiraan', contact(p4).campaign_guess === 'Paket Glow Natal' && contact(p4).campaign_guess_via === 'pesan pertama pasien', contact(p4).campaign_guess);
const p5 = '6282200000107';
await inbound(p5, 'Halo kak mau tanya-tanya');
check('pesan umum → tidak menebak', !contact(p5).campaign_guess);
const p6 = '6282200000108';
await inbound(p6, 'Halo, mau info promo', { Message: { extendedTextMessage: { text: 'Halo, mau info promo', contextInfo: { externalAdReply: { title: 'Botox Akhir Tahun', sourceID: '120200000001', sourceType: 'ad', sourceApp: 'facebook' } } } } });
await fromPhone(p6, GREET);
check('chat dengan data iklan asli → tidak ditimpa perkiraan', contact(p6).ad_title === 'Botox Akhir Tahun' && !contact(p6).campaign_guess, [contact(p6).ad_title, contact(p6).campaign_guess]);

console.log('6. Export & laporan');
const now = new Date(); const d = now.toISOString().slice(0, 10);
const res = await fetch(`${B}/api/export/chats.xlsx?from=${d}&to=${d}`, { headers: { cookie: jar.a } });
const wb = new ExcelJS.Workbook(); await wb.xlsx.load(Buffer.from(await res.arrayBuffer()));
const pes = wb.getWorksheet('Pesan'), rin = wb.getWorksheet('Ringkasan');
const vals = (ws) => { const out = []; ws.eachRow((row) => out.push(row.values.map((v) => (v && v.richText ? v.richText.map((t) => t.text).join('') : v)).join(' | '))); return out; };
check('tab Pesan: sumber "Balasan otomatis WA Business/Meta"', vals(pes).some((l) => l.includes('Balasan otomatis WA Business/Meta')));
check('tab Ringkasan: campaign perkiraan ditandai', vals(rin).some((l) => l.includes('≈ Promo Natal Glow Peel (perkiraan)')));
const aud = db.prepare("SELECT COUNT(*) n FROM events WHERE type IN ('auto_replies', 'campaign_guess')").get().n;
check('perubahan daftar & perkiraan tercatat di riwayat aktivitas', aud >= 3, aud);

console.log(`\n${ok} lulus, ${fail} gagal`);
process.exit(fail ? 1 : 0);
