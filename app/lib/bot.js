// ======================================================================
// Bot awal: FAQ jam operasional & Asisten malam
// ======================================================================
// Prinsip:
//  - Bawaan MATI. Admin menyalakan "FAQ jam operasional" dan/atau "Asisten malam" (Asia/Jakarta).
//  - Jawaban berasal dari KATALOG RESMI (promo/layanan, cabang, FAQ, pricelist). Harga, status booking,
//    dan pengalihan selalu diputuskan/divalidasi oleh aplikasi, bukan oleh AI.
//  - AI (OpenAI atau Anthropic) hanya dipakai di mode malam untuk memahami pertanyaan bebas dan
//    merangkai kalimat. Yang dikirim ke AI: katalog publik + maksimal 6 pesan terakhir tanpa nama,
//    nomor, email, catatan klinis, atau riwayat lengkap. Gagal/kosong → jawaban FAQ atau antre ke CS.
//  - Satu percakapan = paling banyak satu jawaban bot yang sedang diproses (antrean bot_jobs dengan jeda
//    gabung pesan beruntun). Sebelum mengirim, semua kondisi dicek ulang: ada pesan baru, staf sudah
//    membalas/mengambil alih, mode berubah, jam kerja berganti → jawaban dibatalkan.
//  - Pengalihan ke CS: minta admin, kecocokan medis, keluhan pascatreatment, minta harga khusus,
//    booking lengkap, harga iklan tidak cocok, pertanyaan di luar cakupan. Setelah itu bot diam.
import crypto from 'node:crypto';

export const BOT_DEFAULTS = {
  bot_faq_on: '0',
  bot_night_on: '0',
  // Jam operasional per hari (0 = Minggu ... 6 = Sabtu), "HH:MM-HH:MM", kosong = tutup.
  bot_hours: JSON.stringify({ 0: '', 1: '09:00-21:00', 2: '09:00-21:00', 3: '09:00-21:00', 4: '09:00-21:00', 5: '09:00-21:00', 6: '09:00-18:00' }),
  bot_ai_provider: 'none',            // none | openai | anthropic
  bot_ai_model_openai: 'gpt-6-luna',
  bot_ai_model_anthropic: 'claude-haiku-5-5',
  bot_debounce_sec: '6',
  bot_max_msgs: '12',
  bot_pricelist_text: '',
  bot_pricelist_url: '',
};

const TZ_OFFSET = 7 * 3600000; // Asia/Jakarta, tanpa DST
const DAY_NAMES = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
const rupiah = (n) => 'Rp' + Number(n).toLocaleString('id-ID');

// ---------- Kata kunci (bahasa Indonesia sehari-hari) ----------
const RX = {
  admin: /\b(admin|cs|customer service|operator|manusia|orang(nya)?|staf|staff|telp|telepon|telfon|hubungi saya|bicara langsung|chat langsung)\b/i,
  medical: /\b(aman (gak|nggak|ga|tidak|ngga)|cocok (gak|nggak|ga|untuk|buat|di|sama)|hamil|menyusui|busui|alergi|sensitif|kulit (berminyak|kering|sensitif)|efek samping|kontraindikasi|penyakit|obat|diabetes|darah tinggi|hipertensi|keloid|autoimun|kanker|jerawat parah|bekas operasi|umur \d+|usia \d+)\b/i,
  complaint: /\b(komplain|kecewa|keluhan|bengkak|memar|merah[- ]merah|perih|gatal|iritasi|breakout|bruntusan|melepuh|luka|infeksi|nyeri|sakit setelah|setelah (treatment|perawatan|facial|laser|botox|filler|suntik)|habis (treatment|perawatan|facial|laser|botox|filler)|abis (treatment|facial|laser))\b/i,
  priceException: /\b(nego|negosiasi|kurang(in|i)?( harga)?|lebih murah|harga khusus|diskon (lagi|tambahan|khusus)|potongan (lagi|tambahan)|cicil(an)?|bisa (di)?kurang)\b/i,
  location: /\b(alamat|lokasi|maps|map|gmaps|di ?mana|dimana|cabang|tempat(nya)?|share ?loc|arah)\b/i,
  price: /\b(price ?list|pricelist|daftar harga|harga|berapa|biaya|tarif|cost|price)\b/i,
  booking: /\b(booking|book|reservasi|reserve|jadwal(in|kan)?|janji|appointment|daftar|mau (datang|ke klinik|treatment|perawatan)|bisa (datang|ke sana)|slot)\b/i,
  hours: /\b(jam (buka|operasional|berapa)|buka (jam|sampai|hari)|tutup jam|hari (minggu|libur)|libur)\b/i,
  info: /\b(info|informasi|more info|detail|penjelasan|tanya|promo(nya)?|get more|this)\b/i,
  greet: /^\s*(hai|halo|hallo|hello|hi|pagi|siang|sore|malam|assalamu|selamat|permisi|p+)\b/i,
};

// ---------- Harga di teks iklan / salam ----------
// "699K", "699 rb", "Rp699.000", "799 ribu", "1,2jt" → angka rupiah.
export function parsePrices(text) {
  const out = [];
  const s = String(text || '').toLowerCase();
  const re = /(rp\.?\s*)?(\d{1,3}(?:[.,]\d{3})+|\d+(?:[.,]\d+)?)\s*(k|rb|ribu|jt|juta)?\b/g;
  let m;
  while ((m = re.exec(s))) {
    const [, rp, num, unit] = m;
    if (!rp && !unit) continue; // angka biasa (jam, tanggal, jumlah sesi) bukan harga
    let v;
    if (/[.,]\d{3}/.test(num) && !unit) v = Number(num.replace(/[.,]/g, ''));
    else v = Number(num.replace(',', '.'));
    if (unit === 'k' || unit === 'rb' || unit === 'ribu') v *= 1000;
    if (unit === 'jt' || unit === 'juta') v *= 1000000;
    if (v >= 10000 && v <= 200000000) out.push(Math.round(v));
  }
  return [...new Set(out)];
}

// ---------- Hari & jam dari teks ----------
function parseWhen(text, nowMs) {
  const s = String(text || '').toLowerCase();
  let day = null, time = null;
  const j = new Date(nowMs + TZ_OFFSET);
  const fmt = (d) => `${DAY_NAMES[d.getUTCDay()]}, ${d.getUTCDate()}/${d.getUTCMonth() + 1}`;
  if (/\bhari ini\b|\bnanti\b/.test(s)) day = fmt(j);
  else if (/\blusa\b/.test(s)) day = fmt(new Date(j.getTime() + 2 * 86400000));
  else if (/\bbesok\b|\bbsk\b/.test(s)) day = fmt(new Date(j.getTime() + 86400000));
  else {
    const dn = DAY_NAMES.findIndex((n) => new RegExp(`\\b${n.toLowerCase()}\\b`).test(s) || (n === 'Jumat' && /\bjum'?at\b/.test(s)));
    if (dn >= 0) { let add = (dn - j.getUTCDay() + 7) % 7; if (add === 0) add = 7; day = fmt(new Date(j.getTime() + add * 86400000)); }
    const dm = s.match(/\b(?:tgl|tanggal)?\s*(\d{1,2})\s*(?:\/|-|\s)(\d{1,2}|jan|feb|mar|apr|mei|jun|jul|agu|agt|sep|okt|nov|des)\w*\b/);
    if (!day && dm) day = `${dm[1]} ${dm[2]}`;
    const tg = s.match(/\b(?:tgl|tanggal)\s*(\d{1,2})\b/);
    if (!day && tg) day = `tanggal ${tg[1]}`;
  }
  const tm = s.match(/\b(?:jam|pukul|pk\.?)\s*(\d{1,2})(?:[.:](\d{2}))?\b/) || s.match(/\b(\d{1,2})[.:](\d{2})\b/);
  if (tm) { const h = Number(tm[1]); if (h >= 6 && h <= 22) time = `${String(h).padStart(2, '0')}.${tm[2] || '00'}`; }
  else if (/\bpagi\b/.test(s)) time = 'pagi';
  else if (/\bsiang\b/.test(s)) time = 'siang';
  else if (/\bsore\b/.test(s)) time = 'sore';
  return { day, time };
}

// Data yang boleh dikirim ke AI: teks pesan tanpa nomor, email, dan tautan pribadi.
export function scrub(text) {
  return String(text || '')
    .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, '[email]')
    .replace(/(\+?\d[\d\s-]{7,}\d)/g, '[nomor]')
    .slice(0, 500);
}

export function createBot(deps) {
  const { db, getSettings, setSetting, sendText, expectOwn, recordOutgoing, broadcast, audit, autoAssign,
    notifyAssigned, mobileNotify, contactLabel, now, secretBox, log = console } = deps;
  const S = () => ({ ...BOT_DEFAULTS, ...getSettings() });
  const fetchFn = deps.fetch || fetch;

  // ---------- Jadwal ----------
  function hoursFor(day) {
    let h = {};
    try { h = JSON.parse(S().bot_hours || '{}'); } catch {}
    const v = String(h[day] ?? '').trim();
    const m = v.match(/^(\d{1,2})[.:](\d{2})\s*-\s*(\d{1,2})[.:](\d{2})$/);
    return m ? { open: Number(m[1]) * 60 + Number(m[2]), close: Number(m[3]) * 60 + Number(m[4]), text: v } : null;
  }
  function isOpen(t = now()) {
    const j = new Date(t + TZ_OFFSET);
    const h = hoursFor(j.getUTCDay());
    const mins = j.getUTCHours() * 60 + j.getUTCMinutes();
    return !!h && mins >= h.open && mins < h.close;
  }
  // Waktu buka berikutnya (ms UTC) dan teksnya.
  function nextOpen(t = now()) {
    const j0 = new Date(t + TZ_OFFSET);
    for (let add = 0; add <= 7; add++) {
      const d = new Date(Date.UTC(j0.getUTCFullYear(), j0.getUTCMonth(), j0.getUTCDate() + add));
      const h = hoursFor(d.getUTCDay());
      if (!h) continue;
      const openAt = d.getTime() + h.open * 60000 - TZ_OFFSET;
      if (openAt > t) {
        const label = add === 0 ? 'hari ini' : add === 1 ? 'besok' : DAY_NAMES[d.getUTCDay()];
        return { at: openAt, text: `${label} jam ${String(Math.floor(h.open / 60)).padStart(2, '0')}.${String(h.open % 60).padStart(2, '0')}` };
      }
    }
    return { at: t + 12 * 3600000, text: 'segera' };
  }
  function modeAt(t = now()) {
    const s = S();
    if (isOpen(t)) return s.bot_faq_on === '1' ? 'faq' : 'off';
    return s.bot_night_on === '1' ? 'night' : 'off';
  }
  function hoursText() {
    const rows = [];
    for (let d = 1; d <= 7; d++) { const k = d % 7; const h = hoursFor(k); rows.push(`${DAY_NAMES[k]}: ${h ? h.text.replace(/:/g, '.') : 'tutup'}`); }
    return rows.join('\n');
  }

  // ---------- Katalog ----------
  const catalog = () => db.prepare('SELECT c.*, b.name AS branch_name FROM bot_catalog c LEFT JOIN branches b ON b.id = c.branch_id WHERE c.active = 1 ORDER BY c.kind DESC, c.name').all();
  const branches = () => db.prepare('SELECT id, name, address, maps_url, hours_note FROM branches ORDER BY name').all();
  const faqs = () => db.prepare('SELECT * FROM bot_faq WHERE active = 1').all();
  const words = (s) => String(s || '').toLowerCase().split(/[,;\n]/).map((w) => w.trim()).filter((w) => w.length >= 3);
  function findItems(text) {
    const t = String(text || '').toLowerCase();
    return catalog().filter((it) => [it.name, ...words(it.keywords)].some((k) => k && t.includes(String(k).toLowerCase())));
  }
  function findBranch(text) {
    const t = String(text || '').toLowerCase();
    return branches().find((b) => t.includes(b.name.toLowerCase())) || null;
  }
  const adItem = (c) => (c.ad_id ? catalog().find((it) => words(it.ad_ids).includes(String(c.ad_id).toLowerCase()) || String(it.ad_ids || '').split(/[,\s]+/).includes(String(c.ad_id))) : null);
  function itemText(it, { withPrice = true } = {}) {
    const lines = [`*${it.name}*`];
    if (withPrice && it.price) lines.push(`Harga: ${rupiah(it.price)}${it.price_note ? ` (${it.price_note})` : ''}`);
    else if (withPrice && it.price_note) lines.push(`Harga: ${it.price_note}`);
    if (it.package) lines.push(`Isi paket: ${it.package}`);
    if (it.branch_name) lines.push(`Cabang: ${it.branch_name}`);
    if (it.terms) lines.push(`Syarat: ${it.terms}`);
    return lines.join('\n');
  }
  function branchText(b) {
    return [`*${b.name}*`, b.address, b.maps_url ? `Maps: ${b.maps_url}` : null, b.hours_note ? `Jam: ${b.hours_note}` : null].filter(Boolean).join('\n');
  }
  // Harga di materi iklan/salam yang tidak sama dengan katalog → tandai untuk CS.
  function adMismatch(c, it) {
    if (!it?.price) return null;
    const found = [];
    for (const [label, txt] of [['iklan', `${c.ad_title || ''} ${c.ad_body || ''}`], ['salam otomatis', c.ad_greeting || '']]) {
      for (const p of parsePrices(txt)) if (p !== it.price) found.push(`${label} menyebut ${rupiah(p)}`);
    }
    return found.length ? `Harga tidak cocok: ${found.join(', ')}; katalog ${it.name} ${rupiah(it.price)}` : null;
  }

  // ---------- Kelayakan ----------
  function lastHumanOut(chatId) {
    return db.prepare(`SELECT MAX(ts) AS t FROM messages WHERE chat_id = ? AND from_me = 1 AND (source IN ('inbox', 'wa_direct') OR source IS NULL)`).get(chatId).t || 0;
  }
  function eligible(c, t = now()) {
    if (!c || (c.channel || 'wa') !== 'wa') return 'bukan WhatsApp';
    if (c.opted_out) return 'opt-out';
    if (c.status !== 'Aktif') return 'tiket tidak aktif';
    if (c.bot_state === 'handoff' || c.bot_state === 'stopped') return `bot ${c.bot_state}`;
    if (t - lastHumanOut(c.chat_id) < 12 * 3600000) return 'staf sedang menangani';
    if (Number(c.bot_msgs || 0) >= Number(S().bot_max_msgs || 12)) return 'batas pesan bot';
    if (modeAt(t) === 'off') return 'mode mati';
    return null;
  }

  // ---------- Masuk: antre jawaban (gabung pesan beruntun) ----------
  function onInbound(chatId, msgId, ts) {
    try {
      if (now() - ts > 10 * 60000) return; // pesan lama (mis. tertunda) tidak dijawab bot
      let c = db.prepare('SELECT * FROM contacts WHERE chat_id = ?').get(chatId);
      if (!c) return;
      // Percakapan baru setelah 24 jam sepi: status bot sebelumnya tidak berlaku lagi.
      const prevMsg = db.prepare('SELECT MAX(ts) AS t FROM messages WHERE chat_id = ? AND id != ?').get(chatId, msgId).t || 0;
      if (c.bot_state && ts - prevMsg > 24 * 3600000) {
        db.prepare('UPDATE contacts SET bot_state = NULL, bot_msgs = 0, booking_request = NULL WHERE chat_id = ?').run(chatId);
        c = db.prepare('SELECT * FROM contacts WHERE chat_id = ?').get(chatId);
      }
      if (eligible(c)) return;
      const due = now() + Math.max(1, Number(S().bot_debounce_sec || 6)) * 1000;
      const pend = db.prepare("SELECT id FROM bot_jobs WHERE chat_id = ? AND status = 'pending'").get(chatId);
      if (pend) db.prepare('UPDATE bot_jobs SET due_at = ?, trigger_msg_id = ? WHERE id = ?').run(due, msgId, pend.id);
      else db.prepare("INSERT INTO bot_jobs (chat_id, due_at, status, trigger_msg_id, mode, created_at) VALUES (?, ?, 'pending', ?, ?, ?)").run(chatId, due, msgId, modeAt(), now());
    } catch (e) { log.error('Bot onInbound:', e.message); }
  }

  // Staf membalas (inbox / WhatsApp langsung) atau mengambil tiket: bot berhenti di percakapan ini.
  function humanTookOver(chatId, ts, how) {
    const r = db.prepare("UPDATE bot_jobs SET status = 'cancelled', done_at = ?, result = ? WHERE chat_id = ? AND status IN ('pending', 'running')")
      .run(now(), JSON.stringify({ reason: `staf mengambil alih (${how})` }), chatId);
    const c = db.prepare('SELECT bot_state, bot_msgs FROM contacts WHERE chat_id = ?').get(chatId);
    if (c && (c.bot_state === 'active' || c.bot_state === 'handoff' || r.changes || c.bot_msgs)) {
      db.prepare("UPDATE contacts SET bot_state = 'stopped' WHERE chat_id = ?").run(chatId);
      if (r.changes || c.bot_state === 'active') audit(null, 'bot_stop', chatId, how === 'wa_direct' ? 'Staf membalas dari WhatsApp langsung' : how === 'inbox' ? 'Staf membalas dari inbox' : 'Staf mengambil tiket');
    }
  }

  // ---------- Keputusan jawaban ----------
  function recentMessages(chatId, limit = 8) {
    return db.prepare('SELECT * FROM (SELECT * FROM messages WHERE chat_id = ? ORDER BY ts DESC LIMIT ?) ORDER BY ts ASC').all(chatId, limit);
  }
  function pendingCustomerText(chatId) {
    const lastOut = db.prepare('SELECT MAX(ts) AS t FROM messages WHERE chat_id = ? AND from_me = 1').get(chatId).t || 0;
    return db.prepare('SELECT body FROM messages WHERE chat_id = ? AND from_me = 0 AND ts > ? ORDER BY ts').all(chatId, lastOut).map((m) => m.body || '').join('\n');
  }

  function handoffDecision(text) {
    if (RX.complaint.test(text)) return 'Keluhan setelah treatment';
    if (RX.medical.test(text)) return 'Pertanyaan kecocokan medis';
    if (RX.priceException.test(text)) return 'Minta harga khusus / pengecualian';
    if (RX.admin.test(text)) return 'Pelanggan minta bicara dengan CS';
    return null;
  }

  function bookingStep(c, text) {
    let br = {};
    try { br = JSON.parse(c.booking_request || '{}'); } catch {}
    if (br.status === 'waiting_cs') return null;
    const items = findItems(text);
    if (!br.service && items.length) br.service = items[0].name;
    if (!br.service) { const it = adItem(c); if (it) br.service = it.name; }
    const bs = branches();
    if (!br.branch) { const b = findBranch(text) || (bs.length === 1 ? bs[0] : null); if (b) { br.branch = b.name; br.branch_id = b.id; } }
    const w = parseWhen(text, now());
    if (w.day) br.day = w.day;
    if (w.time) br.time = w.time;
    br.status = 'collecting';
    let ask = null;
    if (!br.service) {
      const list = catalog().slice(0, 8).map((it) => `• ${it.name}`).join('\n');
      ask = `Boleh tahu treatment yang ingin dibooking, Kak?${list ? `\n${list}` : ''}`;
    } else if (!br.branch && bs.length > 1) ask = `Mau di cabang mana, Kak?\n${bs.map((b) => `• ${b.name}`).join('\n')}`;
    else if (!br.day) ask = 'Rencananya mau datang hari/tanggal berapa, Kak?';
    else if (!br.time) ask = 'Jam berapa yang Kakak inginkan?';
    if (ask) return { br, text: ask, complete: false };
    br.status = 'waiting_cs';
    const sum = `Layanan: ${br.service}${br.branch ? `\nCabang: ${br.branch}` : ''}\nWaktu: ${br.day}, ${br.time}`;
    return { br, complete: true, summary: sum,
      text: `Terima kasih Kak, permintaan booking sudah kami catat:\n${sum}\n\nStatus: *menunggu konfirmasi CS*. Jadwal belum terkunci sampai CS kami mengonfirmasi ketersediaan ya 🙏` };
  }

  // Jawaban berbasis aturan + katalog (dipakai di mode FAQ dan sebagai cadangan mode malam).
  function decideRules(c, text, first) {
    const s = S();
    const ho = handoffDecision(text);
    if (ho) return { handoff: ho };
    let br = {};
    try { br = JSON.parse(c.booking_request || '{}'); } catch {}
    if (RX.booking.test(text) || br.status === 'collecting') {
      const step = bookingStep(c, text);
      if (step) return { text: step.text, intent: 'booking', booking: step.br, handoff: step.complete ? 'Permintaan booking (menunggu konfirmasi CS)' : null, summary: step.summary, substantive: true };
    }
    const parts = [];
    let intent = null, flag = null;
    if (RX.location.test(text)) {
      const b = findBranch(text);
      const list = b ? [b] : branches().filter((x) => x.address || x.maps_url);
      if (list.length) { parts.push(list.map(branchText).join('\n\n')); intent = 'location'; }
    }
    if (RX.price.test(text)) {
      const items = findItems(text);
      if (items.length) parts.push(items.slice(0, 3).map((it) => itemText(it)).join('\n\n'));
      else if (s.bot_pricelist_text || s.bot_pricelist_url) parts.push(`Daftar harga resmi kami:\n${s.bot_pricelist_text || ''}${s.bot_pricelist_url ? `\n${s.bot_pricelist_url}` : ''}`.trim());
      else { const all = catalog().filter((it) => it.price).slice(0, 10); if (all.length) parts.push(all.map((it) => `• ${it.name}: ${rupiah(it.price)}`).join('\n')); }
      if (parts.length) intent = intent || 'pricelist';
    }
    if (!parts.length && c.ad_at && (first || RX.info.test(text))) {
      const it = adItem(c);
      if (!it) return { handoff: 'Iklan belum ada di katalog resmi', note: `ID iklan ${c.ad_id || '-'}` };
      flag = adMismatch(c, it);
      parts.push(flag ? `${itemText(it, { withPrice: false })}\nHarga promo akan dikonfirmasi langsung oleh CS kami ya, Kak.` : itemText(it));
      intent = 'ad_info';
    }
    if (!parts.length && RX.hours.test(text)) { parts.push(`Jam operasional kami:\n${hoursText()}`); intent = 'hours'; }
    if (!parts.length) {
      const t = text.toLowerCase();
      const f = faqs().find((x) => words(x.keywords || x.question).some((k) => t.includes(k)));
      if (f) { parts.push(f.answer); intent = 'faq'; }
    }
    if (parts.length) {
      const tail = !flag && (intent === 'ad_info' || intent === 'pricelist') ? '\n\nMau sekalian dibantu booking, Kak? Balas *booking* ya.' : '';
      return { text: parts.join('\n\n') + tail, intent, substantive: true, flag, handoff: flag ? 'Harga iklan/salam berbeda dengan katalog' : null };
    }
    if (RX.greet.test(text) && first) {
      return { text: `Halo Kak 😊 Ada yang bisa kami bantu? Kakak bisa tanya:\n• *harga* / pricelist\n• *lokasi* cabang\n• *booking* treatment`, intent: 'greeting', substantive: false };
    }
    return { handoff: 'Pertanyaan di luar cakupan bot' };
  }

  // ---------- AI (mode malam) ----------
  function aiConfig() {
    const s = S();
    const provider = s.bot_ai_provider;
    if (provider !== 'openai' && provider !== 'anthropic') return null;
    const key = (provider === 'openai' ? process.env.OPENAI_API_KEY : process.env.ANTHROPIC_API_KEY) || secretBox.open(s[`bot_ai_key_${provider}`]);
    if (!key) return null;
    return { provider, key, model: s[`bot_ai_model_${provider}`] || BOT_DEFAULTS[`bot_ai_model_${provider}`] };
  }
  function aiCatalogText() {
    const items = catalog().map((it) => `- ${it.name}${it.price ? ` | harga ${it.price}` : ''}${it.price_note ? ` (${it.price_note})` : ''}${it.package ? ` | isi: ${it.package}` : ''}${it.branch_name ? ` | cabang: ${it.branch_name}` : ''}${it.terms ? ` | syarat: ${it.terms}` : ''}`);
    const bs = branches().map((b) => `- ${b.name}${b.address ? ` | ${b.address}` : ''}${b.maps_url ? ` | ${b.maps_url}` : ''}`);
    const fq = faqs().map((f) => `- T: ${f.question} | J: ${f.answer}`);
    return `KATALOG LAYANAN/PROMO:\n${items.join('\n') || '-'}\n\nCABANG:\n${bs.join('\n') || '-'}\n\nFAQ:\n${fq.join('\n') || '-'}\n\nJAM OPERASIONAL:\n${hoursText()}`;
  }
  const openaiErr = (t) => { try { return JSON.parse(t).error?.message?.slice(0, 200) || 'ditolak'; } catch { return String(t || 'ditolak').slice(0, 200); } };
  async function callAI(cfg, system, msgs) {
    const ctl = AbortSignal.timeout(Number(process.env.BOT_AI_TIMEOUT_MS || 20000));
    if (cfg.provider === 'openai') {
      const base = process.env.OPENAI_BASE_URL || 'https://api.openai.com';
      // Model lama (gpt-4.x/3.5) memakai max_tokens + temperature; model baru (GPT-5 ke atas, penalaran)
      // memakai max_completion_tokens dan menolak temperature selain bawaan. Bila server menolak
      // parameter opsional, coba sekali lagi tanpa parameter itu.
      const legacy = /^gpt-(3|4)/i.test(cfg.model);
      const body = { model: cfg.model, response_format: { type: 'json_object' }, messages: [{ role: 'system', content: system }, ...msgs],
        ...(legacy ? { temperature: 0.2, max_tokens: 500 } : { max_completion_tokens: 2000, reasoning_effort: 'low' }) };
      const post = (b) => fetchFn(`${base}/v1/chat/completions`, { method: 'POST', signal: ctl,
        headers: { Authorization: `Bearer ${cfg.key}`, 'Content-Type': 'application/json' }, body: JSON.stringify(b) });
      let r = await post(body);
      if (r.status === 400) {
        const t = await r.text();
        const optional = ['reasoning_effort', 'temperature'].filter((k) => k in body && t.includes(k));
        if (!optional.length) throw new Error(`OpenAI 400: ${openaiErr(t)}`);
        for (const k of optional) delete body[k];
        r = await post(body);
      }
      if (!r.ok) throw new Error(`OpenAI ${r.status}: ${openaiErr(await r.text().catch(() => ''))}`);
      const j = await r.json();
      return j.choices?.[0]?.message?.content || '';
    }
    const base = process.env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com';
    const r = await fetchFn(`${base}/v1/messages`, { method: 'POST', signal: ctl,
      headers: { 'x-api-key': cfg.key, 'anthropic-version': '2023-06-01', 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: cfg.model, max_tokens: 500, temperature: 0.2, system, messages: msgs.length ? msgs : [{ role: 'user', content: '-' }] }) });
    if (!r.ok) throw new Error(`Anthropic ${r.status}`);
    const j = await r.json();
    return (j.content || []).map((x) => x.text || '').join('');
  }
  const CONFIRM_CLAIM = /(terkonfirmasi|sudah (kami )?(booking|jadwalkan|konfirmasi|kunci)|reservasi (kakak |anda )?(berhasil|sudah)|booking (kakak |anda )?(berhasil|sudah (masuk|fix)))/i;
  // Jawaban AI diterima hanya bila lolos validasi aplikasi.
  function validateAI(reply, c) {
    const text = String(reply || '').trim();
    if (!text || text.length > 900) return 'kosong/terlalu panjang';
    if (CONFIRM_CLAIM.test(text)) return 'mengklaim booking terkonfirmasi';
    const allowed = new Set(catalog().map((it) => it.price).filter(Boolean));
    for (const p of parsePrices(text)) if (!allowed.has(p)) return `harga ${p} tidak ada di katalog`;
    const urls = text.match(/https?:\/\/\S+/g) || [];
    const okUrls = new Set([...branches().map((b) => b.maps_url), S().bot_pricelist_url].filter(Boolean));
    for (const u of urls) if (![...okUrls].some((k) => u.startsWith(k))) return 'tautan tidak resmi';
    return null;
  }
  async function decideNight(c, text, first) {
    const ho = handoffDecision(text); // aturan keselamatan tetap di aplikasi
    if (ho) return { handoff: ho };
    const rules = decideRules(c, text, first);
    // Booking, info iklan, dan harga spesifik tetap memakai aturan (data pasti dari katalog).
    if (rules.intent === 'booking' || rules.intent === 'ad_info' || rules.flag) return rules;
    const cfg = aiConfig();
    if (!cfg) return rules;
    const system = `Kamu asisten otomatis WhatsApp untuk klinik kecantikan "${S().clinic_name}". Saat ini di luar jam kerja CS.
Aturan: jawab singkat (maks 5 kalimat), sopan, bahasa Indonesia, panggil "Kak". HANYA pakai data dari DATA RESMI di bawah; jangan mengarang harga, promo, alamat, atau tautan.
Jangan memberi saran medis atau menilai kecocokan treatment; jangan menjanjikan atau mengonfirmasi booking (booking selalu menunggu konfirmasi CS).
Jika pertanyaan tidak bisa dijawab dari data, set intent "handoff".
Balas HANYA JSON: {"intent":"faq|location|pricelist|booking|handoff|greeting","reply":"teks untuk pelanggan","handoff_reason":"..."}

DATA RESMI:
${aiCatalogText()}`;
    const msgs = recentMessages(c.chat_id, 6).filter((m) => m.body).map((m) => ({ role: m.from_me ? 'assistant' : 'user', content: scrub(m.body) }));
    // Pesan berurutan dengan peran sama digabung (syarat API).
    const merged = [];
    for (const m of msgs) { if (merged.length && merged[merged.length - 1].role === m.role) merged[merged.length - 1].content += `\n${m.content}`; else merged.push({ ...m }); }
    while (merged.length && merged[0].role !== 'user') merged.shift();
    try {
      const raw = await callAI(cfg, system, merged);
      const j = JSON.parse(String(raw).slice(String(raw).indexOf('{'), String(raw).lastIndexOf('}') + 1));
      if (j.intent === 'handoff') return { handoff: String(j.handoff_reason || 'Pertanyaan di luar cakupan').slice(0, 120), ai: cfg.provider };
      if (j.intent === 'booking') return rules.intent ? rules : decideRules(c, `${text}\nbooking`, first);
      const bad = validateAI(j.reply, c);
      if (bad) { audit(null, 'bot_ai_rejected', c.chat_id, bad); return rules; }
      return { text: String(j.reply).trim(), intent: j.intent || 'faq', substantive: j.intent !== 'greeting', ai: cfg.provider };
    } catch (e) {
      audit(null, 'bot_ai_error', c.chat_id, `${cfg.provider}: ${e.message}`.slice(0, 200));
      return rules;
    }
  }

  // ---------- Kirim & alihkan ----------
  async function send(c, text) {
    const first = !Number(c.bot_msgs || 0);
    const intro = first ? `Halo Kak, saya asisten otomatis ${S().clinic_name} 🤖\n\n` : '';
    const body = intro + text;
    expectOwn(c.chat_id, body, 'bot', 'Bot');
    const id = await sendText(c.chat_id, body);
    const ts = now();
    recordOutgoing(id, c.chat_id, body, 'Bot', ts, 'bot');
    return { id, ts, body };
  }
  async function handoff(c, reason, summary, { reply = true } = {}) {
    const open = isOpen();
    const nx = nextOpen();
    const custText = pendingCustomerText(c.chat_id).slice(-300);
    const sum = [`Alasan: ${reason}`, summary, custText ? `Pesan terakhir: "${custText}"` : null].filter(Boolean).join('\n');
    db.prepare("UPDATE contacts SET bot_state = 'handoff', handoff_at = COALESCE(handoff_at, ?), handoff_reason = ?, handoff_summary = ? WHERE chat_id = ?")
      .run(now(), reason, sum, c.chat_id);
    audit(null, 'bot_handoff', c.chat_id, reason, { open });
    let sent = null;
    if (reply) {
      const msg = open
        ? 'Baik Kak, pertanyaan ini akan dibantu langsung oleh CS kami. Mohon ditunggu sebentar ya 🙏'
        : `CS kami online lagi ${nx.text}. Pesan Kakak sudah kami catat dan akan dibalas lebih dulu begitu CS online ya 🙏`;
      sent = await send(c, msg);
    }
    const fresh = db.prepare('SELECT * FROM contacts WHERE chat_id = ?').get(c.chat_id);
    if (open) {
      const who = fresh.assigned_to || autoAssign(c.chat_id);
      if (who) mobileNotify(who, { type: 'transfer', kind: 'alert', chatId: c.chat_id, channel: 'wa', name: `Perlu CS · ${contactLabel(fresh)}`, text: reason, ts: now() });
      else mobileNotify('agents', { type: 'lead', chatId: c.chat_id, channel: 'wa', name: contactLabel(fresh), text: `Dialihkan bot: ${reason}`, ts: now() });
    } else {
      // Antre untuk shift berikutnya: reminder jatuh tempo saat jam buka.
      db.prepare(`INSERT INTO reminders (chat_id, type, reason, due_at, status, assigned_to, created_by, created_at)
                  VALUES (?, 'bot_handoff', ?, ?, 'pending', ?, 'Bot', ?)`).run(c.chat_id, `${reason}${summary ? ` — ${summary.replace(/\n/g, '; ')}` : ''}`.slice(0, 400), nx.at, fresh.assigned_to, now());
      broadcast({ type: 'reminder' });
    }
    return sent;
  }

  async function processJob(job) {
    const fail = (reason, status = 'cancelled') => db.prepare('UPDATE bot_jobs SET status = ?, done_at = ?, result = ? WHERE id = ?').run(status, now(), JSON.stringify({ reason }), job.id);
    let c = db.prepare('SELECT * FROM contacts WHERE chat_id = ?').get(job.chat_id);
    const why = eligible(c);
    if (why) return fail(why);
    const text = pendingCustomerText(c.chat_id);
    if (!text.trim()) return fail('tidak ada pesan pelanggan baru');
    const first = !Number(c.bot_msgs || 0);
    const mode = modeAt();
    const d = mode === 'night' ? await decideNight(c, text, first) : decideRules(c, text, first);
    // Cek ulang setelah proses (AI bisa beberapa detik): status job, pesan baru, staf, mode, jam kerja.
    const cur = db.prepare('SELECT status FROM bot_jobs WHERE id = ?').get(job.id);
    if (cur.status !== 'running') return; // dibatalkan (staf mengambil alih)
    const latest = db.prepare('SELECT id FROM messages WHERE chat_id = ? AND from_me = 0 ORDER BY ts DESC, rowid DESC LIMIT 1').get(c.chat_id);
    if (latest && latest.id !== job.trigger_msg_id) return fail('ada pesan baru; dijawab oleh antrean berikutnya', 'superseded');
    c = db.prepare('SELECT * FROM contacts WHERE chat_id = ?').get(job.chat_id);
    const why2 = eligible(c);
    if (why2) return fail(why2);
    if (modeAt() !== mode) return fail('mode berubah (pergantian jam kerja)');
    if (lastHumanOut(c.chat_id) > (job.started_at || job.created_at)) return fail('staf sudah membalas');

    const result = { intent: d.intent || null, handoff: d.handoff || null, ai: d.ai || null };
    if (d.booking) {
      const waiting = d.booking.status === 'waiting_cs';
      db.prepare(`UPDATE contacts SET booking_request = ?, booking_status = CASE WHEN ? AND booking_status IN ('Belum', 'Batal') THEN 'Menunggu konfirmasi CS' ELSE booking_status END,
                  branch_id = COALESCE(branch_id, ?) WHERE chat_id = ?`).run(JSON.stringify(d.booking), waiting ? 1 : 0, d.booking.branch_id || null, c.chat_id);
      if (waiting) audit(null, 'bot_booking_request', c.chat_id, `${d.booking.service} · ${d.booking.day} ${d.booking.time}`);
    }
    if (d.flag) {
      db.prepare('UPDATE contacts SET ad_check = ? WHERE chat_id = ?').run(d.flag, c.chat_id);
      audit(null, 'ad_mismatch', c.chat_id, d.flag);
    }
    try {
      if (d.text) {
        await send(c, d.text);
        db.prepare(`UPDATE contacts SET bot_msgs = bot_msgs + 1, bot_state = CASE WHEN bot_state IS NULL THEN 'active' ELSE bot_state END,
                    bot_first_answer_at = CASE WHEN ? AND bot_first_answer_at IS NULL THEN ? ELSE bot_first_answer_at END WHERE chat_id = ?`)
          .run(d.substantive ? 1 : 0, now(), c.chat_id);
      }
      // Bila sudah ada jawaban (mis. ringkasan booking), pengalihan tidak menambah kalimat lagi.
      if (d.handoff) await handoff(db.prepare('SELECT * FROM contacts WHERE chat_id = ?').get(c.chat_id), d.handoff, d.summary || d.note || null, { reply: !d.text });
      db.prepare("UPDATE bot_jobs SET status = 'sent', done_at = ?, result = ? WHERE id = ?").run(now(), JSON.stringify(result), job.id);
      db.prepare('UPDATE contacts SET bot_msgs = bot_msgs + ? WHERE chat_id = ?').run(d.handoff && !d.text ? 1 : 0, c.chat_id);
      broadcast({ type: 'chat', chatId: c.chat_id, source: 'bot' });
    } catch (e) {
      fail(`gagal kirim: ${e.message}`.slice(0, 200), 'failed');
      // Gagal kirim → antre ke CS supaya pelanggan tidak terlantar.
      try { await handoff(c, 'Bot gagal mengirim jawaban', null, { reply: false }); } catch {}
    }
  }

  // Satu percakapan tidak pernah diproses dua job sekaligus.
  let ticking = false;
  async function tick() {
    if (ticking) return;
    ticking = true;
    try {
      const due = db.prepare(`SELECT * FROM bot_jobs j WHERE j.status = 'pending' AND j.due_at <= ?
                              AND NOT EXISTS (SELECT 1 FROM bot_jobs r WHERE r.chat_id = j.chat_id AND r.status = 'running') ORDER BY due_at LIMIT 10`).all(now());
      await Promise.all(due.map(async (job) => {
        const claim = db.prepare("UPDATE bot_jobs SET status = 'running', started_at = ? WHERE id = ? AND status = 'pending'").run(now(), job.id);
        if (!claim.changes) return;
        try { await processJob({ ...job, started_at: now() }); } catch (e) {
          db.prepare("UPDATE bot_jobs SET status = 'failed', done_at = ?, result = ? WHERE id = ?").run(now(), JSON.stringify({ reason: e.message }), job.id);
          log.error('Bot job:', e.message);
        }
      }));
      // Job "running" yatim (server restart di tengah proses) dibatalkan.
      db.prepare("UPDATE bot_jobs SET status = 'failed', done_at = ?, result = '{\"reason\":\"terhenti\"}' WHERE status = 'running' AND started_at < ?").run(now(), now() - 120000);
    } finally { ticking = false; }
  }

  async function testAI() {
    const cfg = aiConfig();
    if (!cfg) throw new Error('Provider AI belum dipilih atau API key belum diisi');
    const raw = await callAI(cfg, 'Balas HANYA JSON {"ok":true}', [{ role: 'user', content: 'tes' }]);
    return { provider: cfg.provider, model: cfg.model, reply: String(raw).slice(0, 100) };
  }

  // Uji coba dari Pengaturan: memperlihatkan jawaban aturan tanpa mengirim apa pun.
  function preview(text, adId) {
    const c = { chat_id: '__preview__', channel: 'wa', status: 'Aktif', bot_msgs: 0, booking_request: null,
      ad_at: adId ? now() : null, ad_id: adId || null, ad_title: null, ad_body: null, ad_greeting: null };
    const d = decideRules(c, String(text || ''), true);
    return { mode: modeAt(), open: isOpen(), reply: d.text || null, intent: d.intent || null, handoff: d.handoff || null, flag: d.flag || null, booking: d.booking || null };
  }
  return { preview, onInbound, humanTookOver, tick, modeAt, isOpen, nextOpen, hoursText, testAI, aiConfig, parsePrices, adMismatch, adItem, catalog };
}

// Penyimpanan API key di server: AES-256-GCM dengan kunci turunan APP_SECRET. Tidak pernah dikirim ke browser.
export function makeSecretBox(appSecret) {
  const key = crypto.createHash('sha256').update(`mac-inbox-ai:${appSecret}`).digest();
  return {
    seal(plain) {
      if (!plain) return '';
      const iv = crypto.randomBytes(12);
      const c = crypto.createCipheriv('aes-256-gcm', key, iv);
      const enc = Buffer.concat([c.update(String(plain), 'utf8'), c.final()]);
      return `v1:${iv.toString('base64')}:${c.getAuthTag().toString('base64')}:${enc.toString('base64')}`;
    },
    open(sealed) {
      if (!sealed || !String(sealed).startsWith('v1:')) return '';
      try {
        const [, iv, tag, enc] = String(sealed).split(':');
        const d = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64'));
        d.setAuthTag(Buffer.from(tag, 'base64'));
        return Buffer.concat([d.update(Buffer.from(enc, 'base64')), d.final()]).toString('utf8');
      } catch { return ''; }
    },
    last4(sealed) { const v = this.open(sealed); return v ? v.slice(-4) : ''; },
  };
}
