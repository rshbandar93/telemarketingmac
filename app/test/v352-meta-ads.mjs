// Uji v3.5.2: agent langsung tahu iklan yang ditanyakan (Meta Ads + katalog promo).
// Jalankan setelah v35-integration.mjs dan v351-autoreply.mjs. Server harus dijalankan dengan
// META_GRAPH_URL=http://localhost:4020/v23.0 (mock Graph API di bawah).
import http from 'node:http';
import { DatabaseSync } from 'node:sqlite';
const B = process.env.TEST_BASE || 'http://localhost:8097';
let ok = 0, fail = 0;
const check = (n, c, x = '') => { if (c) { ok++; console.log('  ✓', n); } else { fail++; console.log('  ✗', n, typeof x === 'string' ? x : JSON.stringify(x)); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const TOKEN = 'EAAGtestTOKEN1234567890abcdefXYZ';
const calls = {};
const graph = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const send = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
  if (u.pathname === '/img/a.jpg') { res.writeHead(200, { 'Content-Type': 'image/jpeg' }); return res.end(Buffer.alloc(1500, 7)); }
  const id = u.pathname.replace('/v23.0/', '');
  calls[id] = (calls[id] || 0) + 1;
  if (u.searchParams.get('access_token') !== TOKEN) return send(400, { error: { message: 'Invalid OAuth access token', code: 190 } });
  if (id === 'me') return send(200, { id: '999', name: 'MAC Inbox System User' });
  if (id === '120200000001') return send(200, { name: 'Botox Des - Video A', effective_status: 'ACTIVE', campaign: { name: 'Promo Botox Desember' }, adset: { name: 'Wanita 25-45 Jaksel' },
    creative: { title: 'Botox 799K', body: 'Botox mulai 799K, slot terbatas', thumbnail_url: 'http://localhost:4020/img/a.jpg' } });
  return send(400, { error: { message: 'Unsupported get request', code: 100 } });
});
await new Promise((r) => graph.listen(4020, r));

const jar = {};
async function api(w, path, o = {}) {
  const r = await fetch(B + path, { ...o, headers: { 'Content-Type': 'application/json', cookie: jar[w] || '' }, body: o.body ? JSON.stringify(o.body) : undefined });
  const sc = r.headers.get('set-cookie'); if (sc) jar[w] = sc.split(';')[0];
  const t = await r.text(); try { return { s: r.status, j: JSON.parse(t) }; } catch { return { s: r.status, j: t }; }
}
let seq = 0;
const hook = (payload) => fetch(`${B}/webhook/waha?token=dev`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ event: 'message.any', payload }) }).then(() => sleep(150));
const adMsg = (phone, text, adId, title, body) => hook({ id: `false_${phone}@c.us_MA${Date.now()}${++seq}`, from: `${phone}@c.us`, fromMe: false, body: text, timestamp: Math.floor(Date.now() / 1000),
  _data: { Info: { PushName: 'Pasien' }, Message: { extendedTextMessage: { text, contextInfo: { externalAdReply: { title, body, sourceID: adId, sourceType: 'ad', sourceApp: 'facebook' } } } } } });
const db = new DatabaseSync(process.env.TEST_DB || '/tmp/v35/data/t.db');
const detail = async (w, phone) => (await api(w, `/api/chats/${phone}@c.us`)).j.contact;

await api('a', '/api/login', { method: 'POST', body: { user: 'Rizky', pass: 'admin123' } });
await api('d', '/api/login', { method: 'POST', body: { user: 'Dewi', pass: 'pass123' } });

console.log('0. Migrasi & akses');
check('migrasi 2026.12.05-1 tercatat', !!db.prepare("SELECT 1 FROM schema_migrations WHERE version = '2026.12.05-1'").get());
check('CS tidak boleh membuka pengaturan Meta Ads', (await api('d', '/api/meta-ads')).s === 403);
let v = (await api('a', '/api/meta-ads')).j;
check('awal: belum ada token', v.source === 'none');
check('tes tanpa token ditolak dengan pesan jelas', (await api('a', '/api/meta-ads/test', { method: 'POST', body: {} })).s === 400);

console.log('1. Tanpa token: promo resmi tetap tampil dari katalog');
await api('a', '/api/bot/catalog', { method: 'POST', body: { kind: 'promo', name: 'Botox Desember', price: 799000, terms: 'Khusus pasien baru', ad_ids: '120200000001', keywords: 'botox' } });
const p0 = '6283300000100';
await adMsg(p0, 'Halo, saya mau tanya promo ini', '120200000001', 'Botox 799K', 'Botox mulai 799K');
let c0 = await detail('d', p0);
check('agent (CS) melihat promo resmi lewat ID iklan', c0.ad_info?.promo?.name === 'Botox Desember' && c0.ad_info.promo.price === 799000 && c0.ad_info.promo.via === 'ID iklan', c0.ad_info);
check('tanpa token tidak ada panggilan ke Meta', !calls['120200000001']);
check('belum ada data Meta → nama dari judul iklan', c0.ad_info.meta === null && c0.ad_title === 'Botox 799K');

console.log('2. Token disimpan aman');
check('format token aneh ditolak', (await api('a', '/api/meta-ads', { method: 'PUT', body: { token: 'abc def' } })).s === 400);
v = (await api('a', '/api/meta-ads', { method: 'PUT', body: { token: TOKEN } })).j;
check('token tersimpan, hanya 4 karakter terakhir ditampilkan', v.source === 'setting' && v.last4 === TOKEN.slice(-4) && !JSON.stringify(v).includes(TOKEN));
const stored = db.prepare("SELECT value FROM settings WHERE key = 'meta_ads_token'").get()?.value || '';
check('di database terenkripsi', stored.startsWith('v1:') && !stored.includes(TOKEN));
check('tidak bocor lewat /api/settings', !JSON.stringify((await api('a', '/api/settings')).j).includes('v1:') );
check('ID iklan lama terdeteksi belum punya data Meta', v.unresolved >= 1, v.unresolved);

console.log('3. Uji koneksi & segarkan');
let t = await api('a', '/api/meta-ads/test', { method: 'POST', body: {} });
check('tes koneksi: nama akun + contoh iklan', t.s === 200 && t.j.me.name === 'MAC Inbox System User' && t.j.ad?.campaign === 'Promo Botox Desember', t.j);
c0 = await detail('d', p0);
check('chat lama ikut diperbarui: Campaign › Iklan', c0.ad_campaign === 'Promo Botox Desember › Botox Des - Video A', c0.ad_campaign);
check('ad set, status, gambar iklan tersedia untuk agent', c0.ad_info.meta?.adset === 'Wanita 25-45 Jaksel' && c0.ad_info.meta.status === 'ACTIVE' && /^\/api\/ad-thumb\//.test(c0.ad_info.meta.thumb || ''), c0.ad_info.meta);
const img = await fetch(B + c0.ad_info.meta.thumb, { headers: { cookie: jar.d } });
check('gambar iklan disimpan lokal dan bisa dibuka agent', img.status === 200 && (await img.arrayBuffer()).byteLength === 1500);

console.log('4. Chat baru dari iklan: otomatis, dengan cache');
const before = calls['120200000001'];
const p1 = '6283300000101';
await adMsg(p1, 'Kak masih ada promonya?', '120200000001', 'Botox 799K', 'Botox mulai 799K');
await sleep(300);
const c1 = await detail('d', p1);
check('langsung tampil Campaign › Iklan + promo resmi', c1.ad_campaign === 'Promo Botox Desember › Botox Des - Video A' && c1.ad_info.promo?.name === 'Botox Desember', [c1.ad_campaign, c1.ad_info?.promo]);
check('tidak memanggil Meta lagi (cache 24 jam)', calls['120200000001'] === before, calls);

console.log('5. Harga iklan berbeda dengan katalog');
const p2 = '6283300000102';
await adMsg(p2, 'Halo kak', '120200000001', 'Botox cuma 699K!', 'Promo Botox 699K');
const c2 = await detail('d', p2);
check('agent mendapat peringatan beda harga', /699/.test(c2.ad_info?.mismatch || '') && /799/.test(c2.ad_info.mismatch), c2.ad_info?.mismatch);

console.log('6. Iklan yang ditolak Meta');
const p3 = '6283300000103';
await adMsg(p3, 'Info dong', '120299999999', 'Facial Glow', 'Facial glow');
await sleep(300);
const c3 = await detail('a', p3);
check('alasan penolakan tercatat, kartu tetap pakai judul iklan', /Unsupported/.test(c3.ad_info?.metaError || '') && c3.ad_title === 'Facial Glow', c3.ad_info);
check('ID tanpa katalog → tidak ada promo (agent diberi tahu)', !c3.ad_info?.promo);
v = (await api('a', '/api/meta-ads')).j;
check('pengaturan menampilkan penolakan terakhir', /Unsupported/.test(v.lastError?.error || ''), v.lastError);
const r = await api('a', '/api/meta-ads/refresh', { method: 'POST', body: {} });
check('segarkan: yang dikenal Meta berhasil, yang ditolak dilaporkan', r.j.ok === 1 && r.j.fail >= 1, r.j);

console.log('7. Perkiraan campaign ikut menampilkan promo');
await api('a', '/api/bot/catalog', { method: 'POST', body: { kind: 'promo', name: 'Promo Natal Glow Peel', price: 499000 } });
const c4 = await detail('d', '6282200000104');
check('chat tanpa data iklan, campaign perkiraan → promo resmi', c4.ad_info?.promo?.name === 'Promo Natal Glow Peel' && c4.ad_info.promo.via === 'perkiraan campaign', c4.ad_info);

console.log('8. Token salah');
await api('a', '/api/meta-ads', { method: 'PUT', body: { token: 'EAAGwrongTOKEN1234567890abcdef' } });
t = await api('a', '/api/meta-ads/test', { method: 'POST', body: {} });
check('tes koneksi menjelaskan penolakan Meta', t.s === 502 && /Invalid OAuth/.test(t.j.error), t.j);
await api('a', '/api/meta-ads', { method: 'PUT', body: { token: '' } });
check('token bisa dihapus', (await api('a', '/api/meta-ads')).j.source === 'none');
check('perubahan token tercatat di riwayat aktivitas', db.prepare("SELECT COUNT(*) n FROM events WHERE type = 'meta_ads_token'").get().n >= 3);

graph.close();
console.log(`\n${ok} lulus, ${fail} gagal`);
process.exit(fail ? 1 : 0);
