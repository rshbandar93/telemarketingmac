// AI tiruan (OpenAI & Anthropic) untuk menguji asisten malam tanpa biaya.
// Isi pesan terakhir pelanggan menentukan jawaban:
//   "lambat" → jawab setelah 2,5 detik · "error" → HTTP 500 · "harga palsu" → harga di luar katalog
//   "terkonfirmasi" → mengklaim booking terkonfirmasi · "dokter" → intent handoff · selain itu → FAQ
import http from 'node:http';
const PORT = Number(process.env.MOCK_AI_PORT || 4010);
const calls = [];
function decide(last) {
  const t = String(last || '').toLowerCase();
  if (t.includes('harga palsu')) return { intent: 'faq', reply: 'Harganya cuma Rp123.000 kak' };
  if (t.includes('terkonfirmasi')) return { intent: 'faq', reply: 'Booking Kakak sudah terkonfirmasi ya' };
  if (t.includes('dokter')) return { intent: 'handoff', reply: '', handoff_reason: 'Butuh penjelasan dokter' };
  return { intent: 'faq', reply: 'Kami buka Senin–Sabtu, Kak. Ada yang bisa dibantu lagi?' };
}
http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', async () => {
    const data = body ? JSON.parse(body) : {};
    const url = req.url.split('?')[0];
    if (url === '/mock/calls') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify(calls)); }
    const msgs = data.messages || [];
    const last = [...msgs].reverse().find((m) => m.role === 'user')?.content || '';
    calls.push({ url, headers: { auth: !!(req.headers.authorization || req.headers['x-api-key']) }, system: data.system || msgs.find((m) => m.role === 'system')?.content || '', messages: msgs.filter((m) => m.role !== 'system') });
    if (/lambat/i.test(last)) await new Promise((r) => setTimeout(r, 2500));
    if (/error/i.test(last)) { res.writeHead(500); return res.end('{}'); }
    const out = JSON.stringify(decide(last));
    if (url === '/v1/chat/completions') {
      const m = String(data.model || '');
      const bad = (msg) => { res.statusCode = 400; return res.end(JSON.stringify({ error: { message: msg } })); };
      if (!/^gpt-(3|4)/.test(m) && 'max_tokens' in data) return bad("Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead.");
      if (m === 'gpt-noreason' && 'reasoning_effort' in data) return bad("Unrecognized request argument supplied: reasoning_effort");
      if (m === 'gpt-hilang') { res.statusCode = 404; return res.end(JSON.stringify({ error: { message: 'The model `gpt-hilang` does not exist or you do not have access to it.' } })); }
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    if (url === '/v1/chat/completions') return res.end(JSON.stringify({ choices: [{ message: { content: out } }] }));
    if (url === '/v1/messages') return res.end(JSON.stringify({ content: [{ type: 'text', text: out }] }));
    res.end('{}');
  });
}).listen(PORT, () => console.log(`AI tiruan di http://localhost:${PORT}`));
