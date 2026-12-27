// WAHA tiruan untuk development tanpa WhatsApp.
// Menjawab status sesi, QR, sendText, dan label WhatsApp Business. Aktivitas dicetak di terminal.
import http from 'node:http';
import crypto from 'node:crypto';

const PORT = Number(process.env.MOCK_PORT || 3999);
let status = process.env.MOCK_STATUS || 'WORKING';
let authed = status === 'WORKING';
let n = 0;
let labelSeq = 0;
const labels = new Map();      // id -> { id, name, color }
const chatLabels = new Map();  // chatId -> [labelId]
const sent = [];
const history = [];            // pesan yang bisa dibaca lewat /chats/all/messages
// MOCK_ECHO: before = webhook fromMe dikirim SEBELUM respons sendText, after = sesudahnya, none = tidak ada.
let echo = process.env.MOCK_ECHO || 'none';
let sendDelay = Number(process.env.MOCK_SEND_DELAY || 0);
const hookUrl = process.env.MOCK_HOOK_URL || '';
const keyOf = () => crypto.randomBytes(10).toString('hex').toUpperCase();
async function fireHook(payload) {
  if (!hookUrl) return;
  try { await fetch(hookUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ event: 'message.any', session: 'default', payload }) }); } catch {}
}

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mN8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==', 'base64');
let sessionGets = 0, sessionDelayMs = 0, sessionFailEvery = 0;
const json = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };

http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', async () => {
    const url = decodeURIComponent(req.url.split('?')[0]).replace(/\/$/, '');
    const qs = new URL(req.url, 'http://x').searchParams;
    const data = body ? JSON.parse(body) : {};
    let m;
    const me = { id: '6281200000000@c.us', pushName: 'Klinik Tiruan' };
    if (url === '/mock/session-stats') return json(res, 200, { sessionGets });
    if (url === '/mock/session-delay') { sessionDelayMs = Number(data.ms || 0); sessionFailEvery = Number(data.failEvery || 0); return json(res, 200, { ok: true }); }
    if (url === '/api/sessions/default') {
      sessionGets++;
      if (sessionFailEvery && sessionGets % sessionFailEvery === 0) { req.socket.destroy(); return; }
      if (sessionDelayMs) await new Promise((r) => setTimeout(r, sessionDelayMs));
    }
    if (url === '/api/sessions/default') return json(res, 200, { name: 'default', status, me: status === 'WORKING' ? me : null });
    if (url === '/api/sessions/default/start' || url === '/api/sessions') {
      if (status !== 'STOPPED' && url.endsWith('/start')) return json(res, 422, { error: 'already started' });
      status = authed ? 'WORKING' : 'SCAN_QR_CODE'; return json(res, 201, {});
    }
    if (url === '/api/sessions/default/restart') { status = authed ? 'WORKING' : 'SCAN_QR_CODE'; return json(res, 201, {}); }
    if (url === '/api/sessions/default/logout') { authed = false; status = 'SCAN_QR_CODE'; console.log('[sesi] logout'); return json(res, 201, {}); }
    if (url === '/api/default/auth/request-code') return json(res, 200, { code: 'ABCD-EFGH' });
    if (url === '/mock/scan') { authed = true; status = 'WORKING'; return json(res, 200, { status }); }
    if (url === '/api/default/auth/qr') { res.writeHead(200, { 'Content-Type': 'image/png' }); return res.end(PNG); }
    if (url === '/api/sendText') {
      sent.push(data);
      console.log(`[kirim] ke ${data.chatId}:\n${data.text}\n`);
      const key = keyOf();
      const id = `true_${data.chatId}_${key}`;
      const payload = { id: echo === 'before-keyonly' ? key : id, from: '6281200000000@c.us', to: data.chatId, fromMe: true, body: data.text, timestamp: Math.floor(Date.now() / 1000),
        _data: { Info: { Sender: '6281200000000:12@s.whatsapp.net' } } };
      history.push(payload);
      if (echo.startsWith('before')) await fireHook(payload);
      if (sendDelay) await new Promise((r) => setTimeout(r, sendDelay));
      json(res, 200, { id });
      if (echo === 'after') setTimeout(() => fireHook(payload), 30);
      return;
    }
    if (url === '/api/default/chats/all/messages') {
      const gte = Number(qs.get('filter.timestamp.gte') || 0), limit = Number(qs.get('limit') || 100), offset = Number(qs.get('offset') || 0);
      const list = history.filter((m) => m.timestamp >= gte).sort((a, b) => b.timestamp - a.timestamp);
      return json(res, 200, list.slice(offset, offset + limit));
    }
    if (url === '/mock/history') { for (const m of data.messages || []) history.push(m); return json(res, 200, { n: history.length }); }
    if (url === '/mock/config') { if (data.echo) echo = data.echo; if (data.sendDelay !== undefined) sendDelay = data.sendDelay; return json(res, 200, { echo, sendDelay }); }
    if (url === '/api/default/labels' && req.method === 'GET') return json(res, 200, [...labels.values()]);
    if (url === '/api/default/labels' && req.method === 'POST') {
      const id = String(++labelSeq);
      labels.set(id, { id, name: data.name, color: data.color });
      console.log(`[label] dibuat #${id} ${data.name}`);
      return json(res, 200, labels.get(id));
    }
    if ((m = url.match(/^\/api\/default\/labels\/chats\/(.+)$/))) {
      if (req.method === 'PUT') {
        chatLabels.set(m[1], (data.labels || []).map((l) => l.id));
        console.log(`[label] chat ${m[1]} -> ${chatLabels.get(m[1]).map((id) => labels.get(id)?.name).join(', ') || '(kosong)'}`);
        return json(res, 200, {});
      }
      return json(res, 200, (chatLabels.get(m[1]) || []).map((id) => labels.get(id)));
    }
    if ((m = url.match(/^\/api\/default\/labels\/([^/]+)$/))) {
      if (!labels.has(m[1])) return json(res, 404, { error: 'not found' });
      if (req.method === 'PUT') { labels.set(m[1], { id: m[1], name: data.name, color: data.color }); console.log(`[label] diubah #${m[1]} ${data.name}`); return json(res, 200, labels.get(m[1])); }
      if (req.method === 'DELETE') { labels.delete(m[1]); console.log(`[label] dihapus #${m[1]}`); return json(res, 200, {}); }
    }
    if ((m = url.match(/^\/api\/default\/lids\/(.+)$/))) return json(res, 404, { error: 'unknown lid' });
    // Untuk pengujian
    if (url === '/mock/state') return json(res, 200, { labels: [...labels.values()], chatLabels: Object.fromEntries(chatLabels), sent });
    if (url === '/mock/reset-sent') { sent.length = 0; return json(res, 200, {}); }
    if (url === '/mock/status') { status = data.status || status; return json(res, 200, { status }); }
    json(res, 404, { error: 'not found' });
  });
}).listen(PORT, () => console.log(`WAHA tiruan jalan di http://localhost:${PORT} (status ${status})`));
