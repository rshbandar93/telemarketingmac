// WAHA tiruan untuk development tanpa WhatsApp.
// Menjawab status sesi, QR, sendText, dan label WhatsApp Business. Aktivitas dicetak di terminal.
import http from 'node:http';

const PORT = Number(process.env.MOCK_PORT || 3999);
let status = process.env.MOCK_STATUS || 'WORKING';
let authed = status === 'WORKING';
let n = 0;
let labelSeq = 0;
const labels = new Map();      // id -> { id, name, color }
const chatLabels = new Map();  // chatId -> [labelId]
const sent = [];

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mN8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==', 'base64');
const json = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };

http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    const url = decodeURIComponent(req.url.split('?')[0]).replace(/\/$/, '');
    const data = body ? JSON.parse(body) : {};
    let m;
    const me = { id: '6281200000000@c.us', pushName: 'Klinik Tiruan' };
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
      return json(res, 200, { id: `mock_${Date.now()}_${++n}` });
    }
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
    if (url === '/mock/status') { status = data.status || status; return json(res, 200, { status }); }
    json(res, 404, { error: 'not found' });
  });
}).listen(PORT, () => console.log(`WAHA tiruan jalan di http://localhost:${PORT} (status ${status})`));
