// Tiruan Graph API Instagram & Threads untuk uji lokal (tanpa akun Meta).
// Jalankan: node dev/mock-meta.mjs   (port 4001)
// Lalu isi IG_GRAPH_URL=http://localhost:4001 dan THREADS_GRAPH_URL=http://localhost:4001
import http from 'node:http';

const PORT = Number(process.env.MOCK_META_PORT || 4001);
const state = { igSent: [], thContainers: [], thPublished: [], refreshed: [] };
let n = 0;

function send(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(obj));
}
async function readBody(req) {
  let b = '';
  for await (const c of req) b += c;
  return b;
}

http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  const p = u.pathname;
  const body = await readBody(req);
  if (p === '/mock/state') return send(res, 200, state);
  if (p === '/refresh_access_token') {
    state.refreshed.push(u.searchParams.get('grant_type'));
    return send(res, 200, { access_token: `refreshed-${u.searchParams.get('grant_type')}-${++n}`, token_type: 'bearer', expires_in: 5184000 });
  }
  // Threads
  if (p === '/v1.0/me' && req.method === 'GET') return send(res, 200, { id: '999', username: 'klinik_mac' });
  if (/^\/v1\.0\/[^/]+\/threads$/.test(p) && req.method === 'POST') {
    const f = new URLSearchParams(body);
    if (!f.get('reply_to_id')) return send(res, 400, { error: { message: 'reply_to_id wajib (mock)' } });
    const id = `cont_${++n}`;
    state.thContainers.push({ id, text: f.get('text'), reply_to_id: f.get('reply_to_id'), media_type: f.get('media_type') });
    return send(res, 200, { id });
  }
  if (/^\/v1\.0\/[^/]+\/threads_publish$/.test(p) && req.method === 'POST') {
    const id = `pub_${++n}`;
    state.thPublished.push({ id, creation_id: u.searchParams.get('creation_id') });
    return send(res, 200, { id });
  }
  // Instagram
  if (/^\/v[\d.]+\/[^/]+\/messages$/.test(p) && req.method === 'POST') {
    const j = JSON.parse(body || '{}');
    if (!(req.headers.authorization || '').startsWith('Bearer ')) return send(res, 401, { error: { message: 'no token' } });
    const message_id = `mid_${++n}`;
    state.igSent.push({ ...j, message_id });
    return send(res, 200, { recipient_id: j.recipient?.id, message_id });
  }
  const prof = p.match(/^\/v[\d.]+\/(\d+)$/);
  if (prof && req.method === 'GET') return send(res, 200, { id: prof[1], name: `Pelanggan IG ${prof[1].slice(-3)}`, username: `user${prof[1].slice(-3)}` });
  send(res, 404, { error: { message: `mock: ${req.method} ${p} tidak dikenal` } });
}).listen(PORT, () => console.log(`Mock Meta di http://localhost:${PORT}`));
