// ======================================================================
// Unduh Riwayat Obrolan (.xlsx)
// ======================================================================
// Tab "Pesan": satu baris per pesan. Tab "Ringkasan": satu baris per percakapan.
// Tab "Keterangan": zona waktu, filter, pembuat. Semua waktu Asia/Jakarta (UTC+7).
// - Isi chat ditulis sebagai TEKS (tipe string + format "@"), jadi "=SUM(...)" tidak pernah jadi rumus.
// - Nomor pelanggan disamarkan kecuali admin memilih menampilkan.
// - Kolom yang datanya memang tidak ada dibiarkan kosong.
import crypto from 'node:crypto';
import ExcelJS from 'exceljs';

const TZ = 7 * 3600000;
const pad = (n) => String(n).padStart(2, '0');
export function fmtJakarta(ms) {
  if (!ms) return '';
  const d = new Date(Number(ms) + TZ);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
}
// Awal hari (YYYY-MM-DD) di Jakarta dalam ms UTC.
const dayStartJkt = (iso) => Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10))) - TZ;
export function maskPhone(p) {
  const s = String(p || '').replace(/\D/g, '');
  if (!s) return '';
  if (s.length <= 6) return '+' + s.slice(0, 2) + '****';
  return '+' + s.slice(0, 5) + '*'.repeat(Math.max(3, s.length - 8)) + s.slice(-3);
}
export const convId = (chatId) => 'C-' + crypto.createHash('sha1').update(String(chatId)).digest('hex').slice(0, 10).toUpperCase();
const SOURCE_LABEL = { customer: 'Pelanggan', inbox: 'CS inbox', wa_direct: 'WhatsApp langsung', bot: 'Bot', blast: 'Blast', auto: 'Balasan otomatis WA Business/Meta' };
const CHANNEL_LABEL = { wa: 'WhatsApp', ig: 'Instagram', th: 'Threads' };
const mins = (a, b) => (a && b && b >= a ? Math.round((b - a) / 60000) : '');
// Teks literal: string apa adanya (karakter kontrol yang tidak sah di XML dibuang).
const lit = (v) => (v === null || v === undefined ? '' : String(v).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, ''));

export function exportFilters(q, user) {
  const iso = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : null);
  const today = new Date(Date.now() + TZ).toISOString().slice(0, 10);
  const to = iso(q.to) || today;
  const from = iso(q.from) || new Date(dayStartJkt(to) + TZ - 29 * 86400000).toISOString().slice(0, 10);
  const f = {
    from, to,
    branch: Number(q.branch) || null,
    cs: q.cs ? String(q.cs).slice(0, 80) : null,
    channel: ['wa', 'ig', 'th'].includes(q.channel) ? q.channel : null,
    ad: q.ad ? String(q.ad).slice(0, 80) : null, // "iklan" = semua dari iklan, "non" = bukan iklan, selain itu ID/kode iklan
    unmask: false,
  };
  // Pembatasan di server: cabang & kepemilikan mengikuti role.
  const admin = user.perms.has('manage_settings');
  if (!admin && user.branch_id) f.branch = user.branch_id;
  if (!admin && !user.perms.has('supervise')) f.cs = user.name;
  f.unmask = admin && q.unmask === '1';
  if (dayStartJkt(f.from) > dayStartJkt(f.to)) throw new Error('Tanggal awal setelah tanggal akhir');
  if ((dayStartJkt(f.to) - dayStartJkt(f.from)) / 86400000 > 366) throw new Error('Periode maksimal 1 tahun');
  return f;
}

function whereFor(f) {
  const where = ['m.ts >= ?', 'm.ts < ?'];
  const params = [dayStartJkt(f.from), dayStartJkt(f.to) + 86400000];
  if (f.branch) { where.push('c.branch_id = ?'); params.push(f.branch); }
  if (f.cs) { where.push('c.assigned_to = ?'); params.push(f.cs); }
  if (f.channel) { where.push('c.channel = ?'); params.push(f.channel); }
  if (f.ad === 'iklan') where.push("(c.ad_at IS NOT NULL OR c.source = 'Meta Ads' OR c.ad_code IS NOT NULL)");
  else if (f.ad === 'non') where.push("(c.ad_at IS NULL AND c.ad_code IS NULL AND COALESCE(c.source, '') != 'Meta Ads')");
  else if (f.ad) { where.push('(c.ad_id = ? OR c.ad_code = ?)'); params.push(f.ad, f.ad); }
  return { sql: where.join(' AND '), params };
}

export async function buildChatExport({ db, filters: f, user, stream, clinicName }) {
  const { sql, params } = whereFor(f);
  const branches = Object.fromEntries(db.prepare('SELECT id, name FROM branches').all().map((b) => [b.id, b.name]));
  const wb = new ExcelJS.stream.xlsx.WorkbookWriter({ stream, useStyles: true, useSharedStrings: true });
  wb.creator = 'MAC Inbox';
  const head = { font: { bold: true, color: { argb: 'FFFFFFFF' } }, fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1B2A4A' } } };
  const TEXT = { numFmt: '@' };

  // --- Keterangan
  const info = wb.addWorksheet('Keterangan');
  info.columns = [{ width: 28 }, { width: 70 }];
  const infoRows = [
    ['Riwayat obrolan', clinicName || ''],
    ['Zona waktu', 'Asia/Jakarta (WIB, UTC+7). Semua kolom waktu memakai zona ini.'],
    ['Periode', `${f.from} s.d. ${f.to}`],
    ['Cabang', f.branch ? branches[f.branch] || `#${f.branch}` : 'Semua'],
    ['CS / PIC', f.cs || 'Semua'],
    ['Kanal', f.channel ? CHANNEL_LABEL[f.channel] : 'Semua'],
    ['Sumber iklan', f.ad === 'iklan' ? 'Hanya dari iklan' : f.ad === 'non' ? 'Bukan dari iklan' : f.ad || 'Semua'],
    ['Nomor pelanggan', f.unmask ? 'Ditampilkan lengkap (oleh admin)' : 'Disamarkan'],
    ['Dibuat oleh', `${user.name} · ${fmtJakarta(Date.now())}`],
    ['Catatan', 'Sel kosong = data tidak tersedia (mis. pesan versi lama tanpa info pengirim). Isi pesan disimpan sebagai teks apa adanya.'],
    ['Sumber pengirim', 'Pelanggan · CS inbox (dikirim dari MAC Inbox) · WhatsApp langsung (dibalas dari aplikasi WhatsApp) · Bot · Blast · Tidak diketahui (pesan keluar versi lama)'],
  ];
  for (const r of infoRows) { const row = info.addRow(r.map(lit)); row.getCell(1).font = { bold: true }; row.commit(); }
  info.commit();

  // --- Pesan
  const ws = wb.addWorksheet('Pesan', { views: [{ state: 'frozen', ySplit: 1 }] });
  ws.columns = [
    { header: 'ID percakapan', width: 14 }, { header: 'Waktu (WIB)', width: 19 }, { header: 'Arah', width: 8 },
    { header: 'Sumber pengirim', width: 18 }, { header: 'Pengirim', width: 20 }, { header: 'PIC', width: 14 },
    { header: 'Cabang', width: 14 }, { header: 'Kanal', width: 11 }, { header: 'Sumber lead', width: 14 },
    { header: 'Kode / ID iklan', width: 20 }, { header: 'Iklan asal', width: 26 }, { header: 'Nama pelanggan', width: 20 },
    { header: 'Nomor pelanggan', width: 17 }, { header: 'Isi pesan', width: 70, style: TEXT }, { header: 'Media', width: 7 },
  ];
  ws.getRow(1).eachCell((c) => { c.font = head.font; c.fill = head.fill; });
  ws.getRow(1).commit();
  const msgStmt = db.prepare(`SELECT m.id, m.chat_id, m.ts, m.from_me, m.body, m.has_media, m.sent_by, m.source, m.sender_device,
      c.name, c.phone, c.handle, c.assigned_to, c.branch_id, c.channel, c.source AS lead_source, c.ad_code, c.ad_id, c.ad_title, c.ad_campaign, c.ad_body, c.campaign_guess
    FROM messages m JOIN contacts c ON c.chat_id = m.chat_id WHERE ${sql} ORDER BY m.chat_id, m.ts, m.rowid`);
  let nMsg = 0;
  const convs = new Map();
  for (const m of msgStmt.iterate(...params)) {
    nMsg++;
    const src = m.from_me ? (m.source || null) : 'customer';
    const sender = !m.from_me ? 'Pelanggan' : src === 'inbox' ? (m.sent_by || '') : src === 'wa_direct' ? (m.sender_device ? `Akun WA klinik · ${m.sender_device}` : 'Akun WA klinik · pengirim tidak diketahui') : src === 'bot' ? 'Bot' : src === 'auto' ? 'Otomatis (WA Business/Meta)' : src === 'blast' ? 'Blast' : (m.sent_by || '');
    const adName = m.ad_campaign || m.ad_title || (m.ad_body ? String(m.ad_body).slice(0, 60) : '') || (m.campaign_guess ? `≈ ${m.campaign_guess} (perkiraan)` : '');
    const phone = m.phone ? (f.unmask ? '+' + m.phone : maskPhone(m.phone)) : (m.handle ? '@' + m.handle : '');
    const row = ws.addRow([convId(m.chat_id), fmtJakarta(m.ts), m.from_me ? 'Keluar' : 'Masuk', src ? SOURCE_LABEL[src] || src : 'Tidak diketahui', sender,
      m.assigned_to || '', branches[m.branch_id] || '', CHANNEL_LABEL[m.channel] || '', m.lead_source || '',
      m.ad_code || m.ad_id || '', adName, m.name || '', phone, m.body || '', m.has_media ? 'Ya' : ''].map(lit));
    row.getCell(14).numFmt = '@';
    row.commit();
    convs.set(m.chat_id, (convs.get(m.chat_id) || [0, 0]).map((v, i) => v + (i === (m.from_me ? 1 : 0) ? 1 : 0)));
  }
  ws.commit();

  // --- Ringkasan
  const rs = wb.addWorksheet('Ringkasan', { views: [{ state: 'frozen', ySplit: 1 }] });
  rs.columns = [
    { header: 'ID percakapan', width: 14 }, { header: 'Nama pelanggan', width: 20 }, { header: 'Nomor pelanggan', width: 17 },
    { header: 'Kanal', width: 11 }, { header: 'Cabang', width: 14 }, { header: 'PIC', width: 14 }, { header: 'Sumber lead', width: 14 },
    { header: 'Kode / ID iklan', width: 20 }, { header: 'Iklan asal', width: 26 }, { header: 'Status tiket', width: 11 },
    { header: 'Pesan masuk', width: 11 }, { header: 'Pesan keluar', width: 11 }, { header: 'Chat pertama (WIB)', width: 19 },
    { header: 'Jawaban bot pertama (WIB)', width: 21 }, { header: 'Menit ke jawaban bot', width: 12 },
    { header: 'Dialihkan ke CS (WIB)', width: 19 }, { header: 'Alasan pengalihan', width: 26 },
    { header: 'Respons manusia pertama (WIB)', width: 21 }, { header: 'Menit ke respons manusia', width: 12 },
    { header: 'Status booking', width: 20 }, { header: 'Booking terkonfirmasi (WIB)', width: 21 }, { header: 'Permintaan booking dari bot', width: 34, style: TEXT },
    { header: 'Catatan cek harga iklan', width: 30, style: TEXT },
  ];
  rs.getRow(1).eachCell((c) => { c.font = head.font; c.fill = head.fill; });
  rs.getRow(1).commit();
  const cStmt = db.prepare('SELECT * FROM contacts WHERE chat_id = ?');
  for (const [chatId, [nin, nout]] of convs) {
    const c = cStmt.get(chatId);
    if (!c) continue;
    let br = '';
    try { const b = c.booking_request ? JSON.parse(c.booking_request) : null; if (b) br = [b.service, b.branch, b.day, b.time].filter(Boolean).join(' · ') + (b.status === 'waiting_cs' ? ' (menunggu konfirmasi CS)' : b.status === 'confirmed' ? ' (terkonfirmasi)' : ''); } catch {}
    const row = rs.addRow([convId(chatId), c.name || '', c.phone ? (f.unmask ? '+' + c.phone : maskPhone(c.phone)) : (c.handle ? '@' + c.handle : ''),
      CHANNEL_LABEL[c.channel] || '', branches[c.branch_id] || '', c.assigned_to || '', c.source || '', c.ad_code || c.ad_id || '',
      c.ad_campaign || c.ad_title || (c.ad_body ? String(c.ad_body).slice(0, 60) : '') || (c.campaign_guess ? `≈ ${c.campaign_guess} (perkiraan)` : ''), c.status || '', nin, nout, fmtJakarta(c.first_in_at),
      fmtJakarta(c.bot_first_answer_at), mins(c.first_in_at, c.bot_first_answer_at), fmtJakarta(c.handoff_at), c.handoff_reason || '',
      fmtJakarta(c.human_first_reply_at), mins(c.first_in_at, c.human_first_reply_at), c.booking_status || '', fmtJakarta(c.booking_confirmed_at), br, c.ad_check || '']
      .map((v) => (typeof v === 'number' ? v : lit(v))));
    row.commit();
  }
  rs.commit();
  await wb.commit();
  return { messages: nMsg, conversations: convs.size };
}
