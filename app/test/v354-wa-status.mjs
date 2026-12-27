// Uji v3.5.4: indikator status WhatsApp tidak lagi berkedip (putaran event ↔ cek status).
// Butuh server di 8097 dengan WAHA tiruan (dev/mock-waha.mjs) di 3995.
const B = process.env.TEST_BASE || 'http://localhost:8097', M = 'http://localhost:3995';
let ok = 0, fail = 0;
const check = (n, c, x = '') => { if (c) { ok++; console.log('  ✓', n); } else { fail++; console.log('  ✗', n, JSON.stringify(x)); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const r = await fetch(B + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ user: 'Rizky', pass: 'admin123' }) });
const ck = r.headers.get('set-cookie').split(';')[0];
const gets = async () => (await (await fetch(M + '/mock/session-stats')).json()).sessionGets;
const mock = (ms, failEvery) => fetch(M + '/mock/session-delay', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ms, failEvery }) });
const status = () => fetch(B + '/api/wa/status', { headers: { cookie: ck } }).then((x) => x.json());
// Klien yang meniru perilaku lama browser: setiap event 'wa' langsung cek status.
let events = 0; const ac = new AbortController();
fetch(B + '/api/events', { headers: { cookie: ck }, signal: ac.signal }).then(async (res) => {
  const rd = res.body.getReader(), dec = new TextDecoder(); let buf = '';
  for (;;) { const { value, done } = await rd.read().catch(() => ({ done: true })); if (done) break; buf += dec.decode(value); let k;
    while ((k = buf.indexOf('\n\n')) >= 0) { const ev = buf.slice(0, k); buf = buf.slice(k + 2); const l = ev.split('\n').find((x) => x.startsWith('data:'));
      if (l) try { if (JSON.parse(l.slice(5)).type === 'wa') { events++; status(); } } catch {} } }
}).catch(() => {});
await sleep(300);

console.log('1. Tidak ada putaran event');
let g0 = await gets(); await Promise.all(Array.from({ length: 20 }, status)); await sleep(3000);
check('20 cek status + klien yang bereaksi ke event: WAHA dihubungi ≤ 2 kali dalam 3 detik', (await gets()) - g0 <= 2, (await gets()) - g0);
check('tanpa perubahan status, tidak ada event wa beruntun', events <= 1, events);

console.log('2. WAHA lambat / sesekali gagal tidak membuat indikator berkedip');
await sleep(3100); await mock(0, 2);
const seen = []; for (let i = 0; i < 4; i++) { seen.push((await status()).status); await sleep(3100); }
check('gagal sesekali → tetap WORKING (status terakhir dipakai)', seen.every((x) => x === 'WORKING'), seen);
await mock(0, 1);
const seen2 = []; for (let i = 0; i < 4; i++) { seen2.push((await status()).status); await sleep(3100); }
check('gagal terus-menerus → baru dilaporkan WAHA_OFFLINE', seen2.at(-1) === 'WAHA_OFFLINE' && seen2[0] === 'WORKING', seen2);
await mock(0, 0); await sleep(3100);
check('WAHA pulih → kembali WORKING', (await status()).status === 'WORKING');

console.log('3. Perubahan status sungguhan tetap sampai ke browser');
events = 0;
const setMock = (st) => fetch(M + '/mock/status', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status: st }) });
await setMock('SCAN_QR_CODE');
await fetch(B + '/webhook/waha?token=dev', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ event: 'session.status', payload: { status: 'SCAN_QR_CODE' } }) });
await sleep(500);
check('webhook status berubah → 1 event wa ke browser', events === 1, events);
await fetch(B + '/webhook/waha?token=dev', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ event: 'session.status', payload: { status: 'SCAN_QR_CODE' } }) });
await sleep(3500);
check('status sama dikirim ulang → tidak ada event baru', events === 1, events);
await setMock('WORKING');
await fetch(B + '/webhook/waha?token=dev', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ event: 'session.status', payload: { status: 'WORKING' } }) });
await sleep(500);
check('kembali WORKING → event wa', events === 2, events);
ac.abort();
console.log(`\n${ok} lulus, ${fail} gagal`);
process.exit(fail ? 1 : 0);
