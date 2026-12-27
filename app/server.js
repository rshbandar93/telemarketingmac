// MAC Inbox — modul Customer Service / Telemarketing untuk WhatsApp Business lewat WAHA.
import express from 'express';
import { initSchema, runMigrations, reconcile, addColumn as addColumnTo, waKeyOf, backupDatabase, appliedMigrations } from './lib/schema.js';
import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ExcelJS from 'exceljs';
import { createBot, makeSecretBox, BOT_DEFAULTS } from './lib/bot.js';
import { buildChatExport, exportFilters } from './lib/export-chats.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// ======================================================================
// Konfigurasi
// ======================================================================
const PORT = Number(process.env.PORT || 8080);
const WAHA_URL = (process.env.WAHA_URL || 'http://waha:3000').replace(/\/$/, '');
const WAHA_API_KEY = process.env.WAHA_API_KEY || '';
const WAHA_SESSION = process.env.WAHA_SESSION || 'default';
const APP_SECRET = process.env.APP_SECRET || '';
const WEBHOOK_TOKEN = process.env.WEBHOOK_TOKEN || '';
const DB_PATH = process.env.DB_PATH || path.join(__dirname, 'data', 'inbox.db');
const DATA_DIR = path.dirname(DB_PATH);
const COOKIE_SECURE = process.env.COOKIE_SECURE === '1';
const TZ = 'Asia/Jakarta';
const TZ_OFFSET = '+07:00';

const BLAST_PER_HOUR = Math.min(10, Math.max(1, Number(process.env.BLAST_PER_HOUR || 10)));
const BLAST_MIN_GAP_MS = Math.floor(3600000 / BLAST_PER_HOUR);
const [BLAST_START_HOUR, BLAST_END_HOUR] = (process.env.BLAST_HOURS || '8-20').split('-').map(Number);
const BLAST_COOLDOWN_DAYS = Number(process.env.BLAST_COOLDOWN_DAYS || 7);
const BLAST_FOOTER = '\n\nBalas STOP jika tidak ingin menerima info lagi.';
const JOB_TICK_MS = Number(process.env.JOB_TICK_MS || 60000);

// Kanal Meta (opsional). Kosongkan kalau klinik hanya memakai WhatsApp.
const META_VERIFY_TOKEN = process.env.META_VERIFY_TOKEN || '';
const IG = {
  appSecret: process.env.IG_APP_SECRET || '',
  envToken: process.env.IG_ACCESS_TOKEN || '',
  userId: process.env.IG_USER_ID || 'me',
  version: process.env.IG_API_VERSION || 'v23.0',
  base: (process.env.IG_GRAPH_URL || 'https://graph.instagram.com').replace(/\/$/, ''),
};
const TH = {
  appSecret: process.env.THREADS_APP_SECRET || '',
  envToken: process.env.THREADS_ACCESS_TOKEN || '',
  userId: process.env.THREADS_USER_ID || 'me',
  username: (process.env.THREADS_USERNAME || '').replace(/^@/, '').toLowerCase(),
  base: (process.env.THREADS_GRAPH_URL || 'https://graph.threads.net').replace(/\/$/, ''),
  publishDelayMs: Number(process.env.THREADS_PUBLISH_DELAY_MS || 30000),
};

if (APP_SECRET.length < 16) {
  console.error('APP_SECRET wajib diisi, minimal 16 karakter.');
  process.exit(1);
}

// ======================================================================
// Konstanta
// ======================================================================
const PERMS = {
  view_chats: 'Melihat percakapan',
  reply: 'Membalas chat dan mengambil tiket',
  edit_labels: 'Mengubah label',
  manage_reminders: 'Membuat dan mengelola reminder',
  manage_tickets: 'Mengelola tiket CS lain (alihkan, ubah status dan data)',
  supervise: 'Memantau tim (semua reminder, SLA)',
  view_dashboard: 'Melihat dashboard',
  download_reports: 'Mengunduh laporan',
  blast: 'Mengirim blast',
  manage_settings: 'Pengaturan (klinik, cabang, label, template, koneksi WA)',
  manage_users: 'Mengelola pengguna dan role',
  view_audit: 'Melihat riwayat aktivitas',
};
const ALL_PERMS = Object.keys(PERMS);
const DEFAULT_ROLES = [
  ['Super Admin', ALL_PERMS, 1],
  ['Admin', ALL_PERMS, 0],
  ['Supervisor', ['view_chats', 'reply', 'edit_labels', 'manage_reminders', 'manage_tickets', 'supervise', 'view_dashboard', 'download_reports', 'view_audit'], 0],
  ['Customer Service', ['view_chats', 'reply', 'edit_labels', 'manage_reminders'], 0],
  ['Telemarketing', ['view_chats', 'reply', 'edit_labels', 'manage_reminders'], 0],
  ['Viewer', ['view_chats', 'view_dashboard'], 0],
];

const STAGES = { 1: '1. Chat masuk', 2: '2. Direspons', 3: '3. Konsultasi', 4: '4. Booking', 5: '5. Datang' };
const STATUSES = ['Aktif', 'Berhenti', 'Selesai'];
const SOURCES = ['Meta Ads', 'Instagram organik', 'Threads', 'Referral', 'Lainnya'];
const CHANNELS = { wa: 'WhatsApp', ig: 'Instagram', th: 'Threads' };
const channelOf = (chatId) => (String(chatId).startsWith('ig:') ? 'ig' : String(chatId).startsWith('th:') ? 'th' : 'wa');
// Suhu lead. Otomatis dari aktivitas chat, CS boleh mengoreksi.
const TEMPS = { cold: 'Cold', warm: 'Warm', hot: 'Hot' };
const TEMP_RANK = { cold: 1, warm: 2, hot: 3 };
const HOT_RE = /\b(booking|book|reservasi|reserve|daftar|jadwal|slot|besok|lusa|jam berapa|bisa jam|mau datang|bisa datang|ke klinik|dp|transfer|bayar)\b/i;
const WARM_RE = /\b(harga|berapa|biaya|price|pricelist|promo|diskon|paket|konsultasi|cocok|hasilnya|efek)\b/i;
const REASONS = ['Harga', 'Jadwal tidak cocok', 'Lokasi jauh', 'Hanya tanya-tanya', 'Tidak membalas', 'Lainnya'];
const BOOKING_STATUSES = ['Belum', 'Menunggu konfirmasi CS', 'Terjadwal', 'Datang', 'Batal'];
const TREATMENT_STATUSES = ['Belum', 'Sudah'];
const LABEL_COLORS = ['gray', 'blue', 'green', 'yellow', 'orange', 'red', 'purple', 'teal'];
// Indeks warna label WhatsApp Business (0–19). Pemetaan perkiraan ke warna aplikasi.
const WA_COLOR = { gray: 0, blue: 1, red: 2, teal: 3, purple: 4, orange: 6, green: 10, yellow: 13 };
const STATUS_LABELS = [
  ['Lead Baru', 'blue'], ['Sudah Dihubungi', 'teal'], ['Menunggu Balasan', 'yellow'], ['Perlu Follow-up', 'orange'],
  ['Sudah Booking', 'green'], ['Sudah Treatment', 'purple'], ['Tidak Tertarik', 'red'], ['Selesai', 'gray'],
];
const REMINDER_TYPES = { manual: 'Manual CS', customer_request: 'Permintaan pelanggan', no_reply: 'Belum membalas', post_treatment: 'Setelah treatment', bot_handoff: 'Dialihkan dari bot' };
const NO_REPLY_STEPS = [['3 jam', 3], ['6 jam', 6], ['24 jam', 24]];
// Tahap lama (v3.2 ke bawah) yang setara, supaya reminder yang sudah dikerjakan tidak muncul lagi.
const NO_REPLY_LEGACY = { '24 jam': '30 jam' };
const POST_TREATMENT_STEPS = [['H+1', 1], ['H+7', 7], ['H+30', 30]];
const REMINDER_OUTCOMES = ['Berhasil dihubungi', 'Tidak ada respons', 'Minta dihubungi lagi', 'Tidak tertarik'];

const DEFAULT_SETTINGS = {
  ...BOT_DEFAULTS,
  auto_replies: '[]',        // balasan otomatis WA Business/Meta: [{ text, campaign }]
  clinic_name: 'Klinik',
  sla_minutes: '5',
  auto_assign: '0',          // pembagian chat otomatis: 1 aktif, 0 mati
  auto_assign_mode: 'load',  // load = beban paling ringan, rr = bergiliran rata
  auto_assign_max: '0',      // batas chat aktif per CS (0 = tanpa batas)
  auto_assign_online: '1',   // hanya CS yang sedang online (web atau aplikasi)
  target_response_min: '10',
  target_booking_pct: '20',
  tpl_no_reply: 'Halo {nama}, kami ingin menindaklanjuti pertanyaan sebelumnya. Apakah masih ada yang bisa kami bantu?',
  tpl_h1: 'Halo {nama}, terima kasih sudah melakukan {treatment} di {klinik} kemarin. Bagaimana kondisi kulitnya hari ini? Kalau ada keluhan, kabari kami ya.',
  tpl_h7: 'Halo {nama}, sudah satu minggu sejak {treatment} pada {tanggal}. Bagaimana hasilnya? Kami siap membantu kalau ada pertanyaan.',
  tpl_h30: 'Halo {nama}, sudah sebulan sejak {treatment}. Mau kami bantu jadwalkan perawatan lanjutan bersama {terapis}?',
};

// ======================================================================
// Database
// ======================================================================
fs.mkdirSync(DATA_DIR, { recursive: true });
const db = new DatabaseSync(DB_PATH);
initSchema(db);
// Migrasi berversi (v3.5+). Backup otomatis ke DATA_DIR/backups sebelum ada migrasi tertunda.
const MIGRATION_RESULT = runMigrations(db, { backupDir: path.join(DATA_DIR, 'backups'), DatabaseSync });
reconcile(db);
const addColumn = (table, column, def) => addColumnTo(db, table, column, def);

// Role bawaan
if (db.prepare('SELECT COUNT(*) AS n FROM roles').get().n === 0) {
  const ins = db.prepare('INSERT INTO roles (name, perms, locked) VALUES (?, ?, ?)');
  for (const [n, p, l] of DEFAULT_ROLES) ins.run(n, JSON.stringify(p), l);
}
// Label bawaan: label topik (v2) + 8 label status.
{
  const ins = db.prepare('INSERT OR IGNORE INTO labels (name, color) VALUES (?, ?)');
  if (db.prepare('SELECT COUNT(*) AS n FROM labels').get().n === 0) {
    for (const [n, c] of [['Tanya harga', 'blue'], ['Promo', 'green'], ['Komplain', 'red'], ['Pasien lama', 'purple']]) ins.run(n, c);
  }
  if (!db.prepare("SELECT value FROM settings WHERE key = 'status_labels_seeded'").get()) {
    for (const [n, c] of STATUS_LABELS) ins.run(n, c);
    db.prepare("INSERT INTO settings (key, value) VALUES ('status_labels_seeded', '1')").run();
  }
}

// ---------- Password ----------
function hashPassword(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(pw), salt, 32).toString('hex');
  return `scrypt$${salt}$${hash}`;
}
function verifyPassword(pw, stored) {
  const [, salt, hash] = String(stored).split('$');
  if (!salt || !hash) return false;
  const test = crypto.scryptSync(String(pw), salt, 32);
  const ref = Buffer.from(hash, 'hex');
  return ref.length === test.length && crypto.timingSafeEqual(ref, test);
}

// Pengguna pertama: dari USERS versi lama, atau SUPERADMIN="Nama:password".
if (db.prepare('SELECT COUNT(*) AS n FROM users').get().n === 0) {
  const roleId = (name) => db.prepare('SELECT id FROM roles WHERE name = ?').get(name).id;
  const ins = db.prepare('INSERT INTO users (name, password_hash, role_id, created_at) VALUES (?, ?, ?, ?)');
  let firstAdmin = true;
  for (const part of (process.env.USERS || '').split(',')) {
    const s = part.trim();
    if (!s) continue;
    const [name, role, ...pw] = s.split(':');
    if (!name || !pw.length) continue;
    const r = role === 'admin' ? (firstAdmin ? 'Super Admin' : 'Admin') : 'Customer Service';
    if (role === 'admin') firstAdmin = false;
    ins.run(name.trim(), hashPassword(pw.join(':')), roleId(r), Date.now());
  }
  if (process.env.SUPERADMIN && firstAdmin) {
    const [name, ...pw] = process.env.SUPERADMIN.split(':');
    ins.run(name.trim(), hashPassword(pw.join(':')), roleId('Super Admin'), Date.now());
    firstAdmin = false;
  }
  if (firstAdmin) {
    console.error('Belum ada Super Admin. Isi SUPERADMIN="Nama:password" (atau USERS versi lama) untuk pemasangan pertama.');
    process.exit(1);
  }
  console.log('Pengguna awal dibuat. Selanjutnya kelola pengguna dari halaman Pengguna & Role.');
}

function rawSettings() {
  const out = { ...DEFAULT_SETTINGS };
  for (const r of db.prepare('SELECT key, value FROM settings').all()) out[r.key] = r.value;
  return out;
}
function getSettings() {
  const out = rawSettings();
  return {
    clinic_name: out.clinic_name,
    sla_minutes: Number(out.sla_minutes) || 5,
    target_response_min: Number(out.target_response_min),
    target_booking_pct: Number(out.target_booking_pct),
    tpl_no_reply: out.tpl_no_reply, tpl_h1: out.tpl_h1, tpl_h7: out.tpl_h7, tpl_h30: out.tpl_h30,
    auto_assign: out.auto_assign === '1' ? 1 : 0,
    auto_assign_mode: out.auto_assign_mode === 'rr' ? 'rr' : 'load',
    auto_assign_max: Math.max(0, Number(out.auto_assign_max) || 0),
    auto_assign_online: out.auto_assign_online === '0' ? 0 : 1,
    has_logo: fs.existsSync(path.join(DATA_DIR, 'clinic-logo')) ? 1 : 0,
    bot_faq_on: out.bot_faq_on === '1' ? 1 : 0, bot_night_on: out.bot_night_on === '1' ? 1 : 0,
  };
}
const setSetting = (k, v) => db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, String(v));

const q = {
  getContact: db.prepare('SELECT * FROM contacts WHERE chat_id = ?'),
  insertContact: db.prepare(`INSERT INTO contacts (chat_id, name, phone, source, ad_code, first_in_at, last_msg_at, last_preview, unread, last_in_at, last_out_at, channel, handle)
                             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
  insertMsg: db.prepare(`INSERT OR IGNORE INTO messages (id, chat_id, from_me, body, has_media, media_url, media_type, ts, sent_by, ext_ref, context, source, wa_key, sender_device)
                         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
  byWaKey: db.prepare('SELECT id, source, sent_by FROM messages WHERE wa_key = ? AND chat_id = ? LIMIT 1'),
  recentOwnDup: db.prepare(`SELECT id FROM messages WHERE chat_id = ? AND from_me = 1 AND sent_by IS NOT NULL
                            AND body = ? AND ABS(ts - ?) < 120000 LIMIT 1`),
  messages: db.prepare('SELECT * FROM (SELECT * FROM messages WHERE chat_id = ? ORDER BY ts DESC LIMIT 300) ORDER BY ts ASC'),
  getMsg: db.prepare('SELECT * FROM messages WHERE id = ?'),
  labelIds: db.prepare('SELECT label_id FROM contact_labels WHERE chat_id = ?'),
  logEvent: db.prepare('INSERT INTO events (chat_id, type, user, ts, value, detail) VALUES (?, ?, ?, ?, ?, ?)'),
  alias: db.prepare('SELECT chat_id FROM chat_aliases WHERE alias = ?'),
};
const now = () => Date.now();
// Audit trail: setiap aktivitas penting dicatat di tabel events.
function audit(user, type, chatId = null, value = null, detail = null) {
  q.logEvent.run(chatId, type, user, now(), value === null ? null : String(value), detail ? JSON.stringify(detail) : null);
}

// ---------- Realtime ----------
const clients = new Set();
function broadcast(data) {
  const line = `data: ${JSON.stringify(data)}\n\n`;
  for (const c of clients) c.res.write(line);
}

// ---------- Notifikasi aplikasi Android ----------
// Setiap HP yang login memegang token perangkat (bukan cookie 12 jam), supaya notifikasi
// tetap masuk walau sesi web sudah habis. Hak akses dicek ulang setiap kali notifikasi dikirim.
const mobileClients = new Set();
const hashDeviceToken = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');
function deviceFromReq(req) {
  const h = req.headers.authorization || '';
  const t = h.startsWith('Bearer ') ? h.slice(7).trim() : '';
  if (!t) return null;
  const d = db.prepare('SELECT * FROM devices WHERE token_hash = ?').get(hashDeviceToken(t));
  if (!d) return null;
  const u = loadUser(d.user_id);
  if (!u) return null;
  return { device: d, user: u };
}
// target: 'agents' = semua yang boleh membalas; atau nama satu pengguna.
function mobileNotify(target, data) {
  const line = `data: ${JSON.stringify(data)}\n\n`;
  for (const c of mobileClients) {
    const u = loadUser(c.userId);
    if (!u || !u.perms.has('reply')) continue;
    if (target !== 'agents' && u.name.toLowerCase() !== String(target).toLowerCase()) continue;
    c.res.write(line);
  }
}
function closeMobileStreams(userId) {
  for (const c of mobileClients) if (c.userId === userId) { try { c.res.end(); } catch {} mobileClients.delete(c); }
}
const contactLabel = (c) => c.name || (c.handle ? `@${c.handle}` : c.phone ? `+${c.phone}` : 'Pelanggan');

// ---------- Helper ----------
const toMs = (t) => (!t ? now() : t > 1e12 ? t : t * 1000);
const preview = (body, hasMedia) => (body ? body.slice(0, 120) : hasMedia ? '[media]' : '');
const fmtDateId = new Intl.DateTimeFormat('id-ID', { timeZone: TZ, day: 'numeric', month: 'long', year: 'numeric' });
const isoDay = (ms) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(ms);
const jakartaHour = (ms) => Number(new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', hour12: false }).format(ms)) % 24;
const dayStart = (iso) => Date.parse(`${iso}T00:00:00${TZ_OFFSET}`);
const isIsoDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s || '');

function phoneFromChatId(chatId) {
  const [user, server] = chatId.split('@');
  return server === 'c.us' || server === 's.whatsapp.net' ? user : null;
}
function isPrivateChat(chatId) {
  if (!chatId || chatId === 'status@broadcast') return false;
  return !/@(g\.us|newsletter|broadcast)$/.test(chatId);
}
const resolveAlias = (chatId) => q.alias.get(chatId)?.chat_id || chatId;

async function waha(method, pathname, body, accept = 'application/json', timeoutMs = 0) {
  return fetch(WAHA_URL + pathname, {
    method,
    ...(timeoutMs ? { signal: AbortSignal.timeout(timeoutMs) } : {}),
    headers: { 'X-Api-Key': WAHA_API_KEY, Accept: accept, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
}
async function sendText(chatId, text) {
  const r = await waha('POST', '/api/sendText', { session: WAHA_SESSION, chatId, text });
  if (!r.ok) throw new Error(`WAHA ${r.status}: ${(await r.text()).slice(0, 300)}`);
  const sent = await r.json().catch(() => ({}));
  return (typeof sent.id === 'string' ? sent.id : sent.id?._serialized || sent.key?.id) || `local_${crypto.randomUUID()}`;
}

function renderTemplate(text, c) {
  const s = getSettings();
  const branch = c.branch_id ? db.prepare('SELECT name FROM branches WHERE id = ?').get(c.branch_id)?.name : '';
  const vars = {
    nama: (c.name || '').trim() || 'Kak', treatment: c.treatment_type || 'perawatan',
    tanggal: c.treatment_date ? fmtDateId.format(dayStart(c.treatment_date)) : '',
    terapis: c.therapist || 'tim kami', cabang: branch || s.clinic_name, klinik: s.clinic_name,
  };
  return String(text || '').replace(/\{(nama|treatment|tanggal|terapis|cabang|klinik)\}/gi, (_, k) => vars[k.toLowerCase()]);
}

// ======================================================================
// Pesan masuk & keluar
// ======================================================================
async function resolveLidPhone(chatId) {
  if (!chatId.endsWith('@lid')) return null;
  try {
    const r = await waha('GET', `/api/${WAHA_SESSION}/lids/${encodeURIComponent(chatId)}`);
    if (!r.ok) return null;
    const j = await r.json();
    const pn = j.pn || j.phoneNumber || j.phone || '';
    return pn ? String(pn).split('@')[0] : null;
  } catch { return null; }
}

// ---------- Asal pesan keluar ----------
// Pesan yang dikirim MAC Inbox (CS, bot, blast) juga kembali lewat webhook "message.any" milik
// WhatsApp, kadang SEBELUM respons kirim diterima. Supaya tidak tercatat dua kali atau salah
// dianggap "WhatsApp langsung", setiap kiriman didaftarkan dulu di sini (chat + isi, 2 menit).
const expectedOwn = new Map();
const ownKey = (chatId, body) => `${chatId}|${String(body || '').trim()}`;
function expectOwn(chatId, body, source, user) {
  expectedOwn.set(ownKey(chatId, body), { source, user, at: now() });
  for (const [k, v] of expectedOwn) if (now() - v.at > 120000) expectedOwn.delete(k);
}
function takeExpectedOwn(chatId, body) {
  const k = ownKey(chatId, body), v = expectedOwn.get(k);
  if (!v || now() - v.at > 120000) return null;
  expectedOwn.delete(k);
  return v;
}
// Perangkat pengirim pesan keluar: ":0" = HP utama yang memegang nomor klinik, angka lain = perangkat
// tertaut lain (WhatsApp Web/Desktop). Identitas orangnya tidak dikirim WhatsApp.
function senderDevice(p) {
  const raw = String(p._data?.Info?.Sender || p._data?.key?.participant || '');
  const m = raw.match(/:(\d+)@/);
  if (!m) return null;
  return m[1] === '0' ? 'HP utama klinik' : `Perangkat tertaut lain (#${m[1]})`;
}
const HUMAN_SOURCES = new Set(['inbox', 'wa_direct']);

// ----------------------------------------------------------------------
// Balasan otomatis WhatsApp Business / Meta (salam, pesan di luar jam, balasan iklan)
// ----------------------------------------------------------------------
// Pesan ini dikirim oleh akun WA klinik sendiri, jadi sampai ke inbox sebagai "keluar" tanpa
// pengirim inbox. Tanpa penanda ia terlihat seperti balasan manusia dari HP (WhatsApp langsung),
// merusak SLA dan menghentikan bot. Dikenali dari:
//   1. teks yang didaftarkan admin (Pengaturan › Balasan otomatis), dicocokkan setelah dinormalkan;
//   2. tanda "automated" bila ada di data WhatsApp. Nama field ini tidak didokumentasikan WAHA,
//      jadi dicari secara umum dan payload contohnya disimpan di raw_events untuk dicek.
const normText = (t) => String(t || '').normalize('NFC').toLowerCase().replace(/\*|_|~/g, '').replace(/\s+/g, ' ').trim();
function autoReplyList() {
  try {
    const v = JSON.parse(rawSettings().auto_replies || '[]');
    return Array.isArray(v) ? v.filter((x) => x && typeof x.text === 'string' && x.text.trim()) : [];
  } catch { return []; }
}
function matchAutoReply(body, list = autoReplyList()) {
  const b = normText(body);
  if (!b) return null;
  for (const it of list) {
    const t = normText(it.text);
    if (!t) continue;
    // Sama persis, atau salah satu memuat yang lain (WA kadang menambah/mengurangi baris akhir).
    if (b === t || (t.length >= 30 && b.length >= 30 && (b.includes(t) || t.includes(b)))) return it;
  }
  return null;
}
const AUTO_KEY = /automat|autoreply|auto_reply|awaymessage|away_message/i;
function autoFlagKey(obj, depth = 0) {
  if (!obj || typeof obj !== 'object' || depth > 6) return null;
  for (const [k, v] of Object.entries(obj)) {
    if (AUTO_KEY.test(k) && (v === true || v === 1 || v === 'true' || (v && typeof v === 'object' && !Array.isArray(v)))) return k;
    if (v && typeof v === 'object') { const f = autoFlagKey(v, depth + 1); if (f) return f; }
  }
  return null;
}
// Perkiraan campaign bila chat tidak membawa data iklan: dari campaign yang dipasangkan admin pada
// teks balasan otomatis, atau dari katalog resmi (nama/kata kunci) yang cocok TEPAT satu item.
function guessCampaign(chatId, text, via, direct = null) {
  const c = db.prepare('SELECT ad_id, ad_title, ad_campaign, campaign_guess FROM contacts WHERE chat_id = ?').get(chatId);
  if (!c || c.ad_id || c.ad_title || c.ad_campaign || c.campaign_guess) return null;
  let name = direct ? String(direct).trim().slice(0, 200) : null;
  if (!name) {
    const t = normText(text);
    if (!t) return null;
    const hits = db.prepare('SELECT name, keywords FROM bot_catalog WHERE active = 1').all().filter((it) => {
      const keys = [it.name, ...String(it.keywords || '').split(',')].map(normText).filter((k) => k.length >= 4);
      return keys.some((k) => t.includes(k));
    });
    if (hits.length !== 1) return null;
    name = hits[0].name;
  }
  db.prepare('UPDATE contacts SET campaign_guess = ?, campaign_guess_via = ? WHERE chat_id = ?').run(name, via, chatId);
  audit(null, 'campaign_guess', chatId, `${name} (dari ${via})`);
  return name;
}
// Pesan "WhatsApp langsung" yang mungkin balasan otomatis: teks keluar yang sama persis di banyak chat.
function autoReplyCandidates() {
  const known = autoReplyList();
  return db.prepare(`SELECT body, COUNT(*) AS n, COUNT(DISTINCT chat_id) AS chats, MAX(ts) AS last_ts FROM messages
      WHERE from_me = 1 AND source = 'wa_direct' AND length(body) >= 15 AND ts > ?
      GROUP BY body HAVING chats >= 3 ORDER BY chats DESC LIMIT 10`).all(now() - 60 * 86400000)
    .filter((r) => !matchAutoReply(r.body, known));
}
// Setelah daftar berubah: pesan WhatsApp langsung yang ternyata otomatis dipindah ke sumber "auto",
// dan waktu respons manusia pertama yang tercatat dari pesan itu dihitung ulang dari balasan manusia berikutnya.
function reclassifyAutoReplies() {
  const list = autoReplyList();
  if (!list.length) return { messages: 0, contacts: 0 };
  const rows = db.prepare("SELECT id, chat_id, body, ts FROM messages WHERE from_me = 1 AND source = 'wa_direct'").all()
    .filter((m) => matchAutoReply(m.body, list));
  const chats = new Set();
  db.exec('BEGIN');
  try {
    for (const m of rows) {
      db.prepare("UPDATE messages SET source = 'auto' WHERE id = ?").run(m.id);
      chats.add(m.chat_id);
    }
    for (const chatId of chats) {
      const c = db.prepare('SELECT first_in_at, first_reply_at, human_first_reply_at FROM contacts WHERE chat_id = ?').get(chatId);
      if (!c) continue;
      const next = db.prepare(`SELECT MIN(ts) AS t FROM messages WHERE chat_id = ? AND from_me = 1 AND ts >= ?
          AND (source IN ('inbox', 'wa_direct') OR (source IS NULL AND COALESCE(sent_by, '') != 'Blast'))`).get(chatId, c.first_in_at || 0).t || null;
      const autoTs = new Set(db.prepare("SELECT ts FROM messages WHERE chat_id = ? AND source = 'auto'").all(chatId).map((r) => r.ts));
      if (c.first_reply_at && autoTs.has(c.first_reply_at)) db.prepare('UPDATE contacts SET first_reply_at = ? WHERE chat_id = ?').run(next, chatId);
      if (c.human_first_reply_at && autoTs.has(c.human_first_reply_at)) db.prepare('UPDATE contacts SET human_first_reply_at = ? WHERE chat_id = ?').run(next, chatId);
    }
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  return { messages: rows.length, contacts: chats.size };
}
const secretBox = makeSecretBox(APP_SECRET);
// Dibuat di sini; fungsi yang dipakai bot (autoAssign, mobileNotify, dll.) adalah deklarasi fungsi.
let bot = null;
function initBot() {
  bot = createBot({ db, getSettings: rawSettings, setSetting, sendText, expectOwn, recordOutgoing, broadcast, audit,
    autoAssign, notifyAssigned, mobileNotify, contactLabel, now, secretBox });
}

async function saveIncomingEvent(evt, opts = {}) {
  const p = evt.payload || {};
  const fromMe = !!p.fromMe;
  let chatId = fromMe ? p.to : p.from;
  if (!isPrivateChat(chatId)) return;
  chatId = resolveAlias(chatId);

  // WAHA memberi detik. Untuk pesan yang baru masuk (live), pakai jam terima supaya urutan tidak
  // terbalik dengan balasan inbox (jam server). Pesan dari HP/histori memakai waktu kirim aslinya.
  const rawTs = toMs(p.timestamp);
  // Juga untuk kiriman langsung dari HP / balasan otomatis yang datang seketika: waktu WhatsApp hanya
  // per detik, sehingga salam otomatis bisa tampil di atas pesan pasien yang memicunya.
  const ts = !opts.history && Math.abs(now() - rawTs) < 60000 ? Math.max(rawTs, now()) : rawTs;
  const body = typeof p.body === 'string' ? p.body : '';
  const hasMedia = p.hasMedia ? 1 : 0;
  const id = p.id || `${chatId}_${ts}_${crypto.randomUUID()}`;
  const waKey = waKeyOf(id);
  // Sudah tercatat dengan ID WhatsApp yang sama (webhook berulang, histori dimuat ulang, kiriman inbox).
  if (waKey && q.byWaKey.get(waKey, chatId)) return { dup: true };
  let source = fromMe ? null : 'customer', sentBy = null, device = null, autoHit = null;
  if (fromMe) {
    const own = takeExpectedOwn(chatId, body);
    if (own) { source = own.source; sentBy = own.user; }
    else if (q.recentOwnDup.get(chatId, body, ts)) return { dup: true };
    else {
      device = senderDevice(p);
      const flag = autoFlagKey(p._data);
      autoHit = matchAutoReply(body) || (flag ? { flag } : null);
      source = autoHit ? 'auto' : 'wa_direct';
    }
  }

  const pushName = fromMe ? null : (p._data?.notifyName || p._data?.pushName || p._data?.Info?.PushName || null);
  let contact = q.getContact.get(chatId);
  let isNew = false;

  if (!contact) {
    // Nomor WhatsApp: dari ID chat, dari data alternatif, atau dari layanan LID WAHA.
    let phone = phoneFromChatId(chatId);
    const alt = p._data?.Info?.SenderAlt || p._data?.Info?.Sender || '';
    if (!phone && /@(s\.whatsapp\.net|c\.us)$/.test(alt)) phone = alt.split('@')[0].split(':')[0];
    if (!phone) phone = await resolveLidPhone(chatId);
    // Cegah duplikat: nomor yang sama di ID lain digabung ke kontak yang sudah ada.
    if (phone) {
      const existing = db.prepare('SELECT chat_id FROM contacts WHERE phone = ? AND chat_id != ?').get(phone, chatId);
      if (existing) {
        db.prepare('INSERT OR IGNORE INTO chat_aliases (alias, chat_id) VALUES (?, ?)').run(chatId, existing.chat_id);
        chatId = existing.chat_id;
        contact = q.getContact.get(chatId);
      }
    }
    if (!contact) {
      const code = !fromMe ? (body.match(/#([A-Za-z0-9_-]{2,20})/) || [])[1] || null : null;
      q.insertContact.run(chatId, pushName, phone, code ? 'Meta Ads' : null, code,
        fromMe ? null : ts, ts, preview(body, hasMedia), fromMe ? 0 : 1, fromMe ? null : ts, fromMe ? ts : null, 'wa', null);
      if (!fromMe) {
        const lead = db.prepare("SELECT id FROM labels WHERE name = 'Lead Baru'").get();
        if (lead) { db.prepare('INSERT OR IGNORE INTO contact_labels (chat_id, label_id) VALUES (?, ?)').run(chatId, lead.id); syncChatLabels(chatId); }
      }
      contact = q.getContact.get(chatId);
      isNew = true;
    }
  }
  if (!isNew) {
    db.prepare(`UPDATE contacts SET
        last_msg_at = MAX(COALESCE(last_msg_at, 0), ?), last_preview = ?,
        unread = unread + ?, name = COALESCE(name, ?), first_in_at = COALESCE(first_in_at, ?),
        last_in_at = CASE WHEN ? THEN last_in_at ELSE MAX(COALESCE(last_in_at, 0), ?) END,
        last_out_at = CASE WHEN ? THEN MAX(COALESCE(last_out_at, 0), ?) ELSE last_out_at END
      WHERE chat_id = ?`)
      .run(ts, preview(body, hasMedia), fromMe ? 0 : 1, pushName, fromMe ? null : ts, fromMe ? 1 : 0, ts, fromMe ? 1 : 0, ts, chatId);
  }

  const ad = !fromMe ? extractAd(p) : null;
  // Contoh payload untuk memastikan cara mengenali balasan otomatis: yang terdeteksi otomatis, dan
  // kiriman dari HP yang menyusul pesan pelanggan dalam 20 detik (biasanya salam otomatis).
  const quickDirect = source === 'wa_direct' && contact?.last_in_at && ts - contact.last_in_at > -5000 && ts - contact.last_in_at < 20000;
  if (isNew || ad || (!body && !hasMedia) || autoHit || quickDirect) keepRaw(chatId, ad ? 'ad' : autoHit ? 'auto' : quickDirect ? 'direct_fast' : isNew ? 'first' : 'empty', p);
  const known = ad ? db.prepare('SELECT 1 FROM messages WHERE id = ?').get(id) : null;
  const ctx = ad && !known ? applyAd(chatId, ad, ts) : null;
  const inserted = q.insertMsg.run(id, chatId, fromMe ? 1 : 0, body, hasMedia, p.media?.url || null, p.media?.mimetype || null, ts, sentBy, null,
    ctx ? JSON.stringify(ctx) : null, source, waKey, device).changes > 0;
  finishIngest({ chatId, fromMe, body, hasMedia, ts, id, isNew, inserted, source, history: !!opts.history });
  if (inserted && channelOf(chatId) === 'wa') {
    if (autoHit) guessCampaign(chatId, body, 'balasan otomatis', autoHit.campaign || null);
    else if (!fromMe && !ad && q.getContact.get(chatId)?.first_in_at === ts) guessCampaign(chatId, body, 'pesan pertama pasien');
  }
  return { inserted, source };
}

// Bagian bersama semua kanal setelah pesan disimpan.
function finishIngest({ chatId, fromMe, body, hasMedia, ts, id, isNew, inserted, source = null, history = false }) {
  if (!fromMe && inserted) {
    // Pelanggan membalas: hentikan rantai reminder "belum membalas".
    db.prepare('UPDATE contacts SET wait_customer_since = NULL, no_reply_stopped = NULL WHERE chat_id = ?').run(chatId);
    const r = db.prepare(`UPDATE reminders SET status = 'cancelled', note = 'Pelanggan sudah membalas', done_at = ?
                          WHERE chat_id = ? AND type = 'no_reply' AND status = 'pending'`).run(ts, chatId);
    if (r.changes) broadcast({ type: 'reminder' });
    if (channelOf(chatId) === 'wa' && /^\s*(stop|berhenti)\s*$/i.test(body)) {
      db.prepare('UPDATE contacts SET opted_out = 1 WHERE chat_id = ?').run(chatId);
      audit(null, 'opt_out', chatId);
    }
  }
  if (fromMe && inserted && source !== 'bot' && source !== 'blast' && source !== 'auto') {
    afterOutgoing(chatId, ts, source === 'inbox' ? null : null, source);
    // Balasan manusia (termasuk langsung dari aplikasi WhatsApp) menghentikan bot di percakapan ini.
    if (HUMAN_SOURCES.has(source)) bot.humanTookOver(chatId, ts, source);
  }
  if (!fromMe && inserted) recomputeTemp(chatId);
  const autoTo = !fromMe && inserted ? autoAssign(chatId) : null;
  const after = q.getContact.get(chatId);
  broadcast({ type: 'chat', chatId, inbound: !fromMe, msgId: id, assignedTo: after?.assigned_to || null, source });
  if (!fromMe && inserted && !history) bot.onInbound(chatId, id, ts);
  // Webhook yang terkirim dua kali (pesan sama) tidak membunyikan HP dua kali. Pesan dari
  // sinkron histori tidak membunyikan HP satu per satu (diringkas setelah sinkron selesai).
  if (!fromMe && after && inserted && !history) {
    const text = preview(body, hasMedia) || 'Pesan baru';
    const channel = after.channel || 'wa';
    if (autoTo) {
      notifyAssigned(autoTo, after, text);
    } else if (!after.assigned_to) {
      mobileNotify('agents', { type: 'lead', chatId, isNew, channel, name: contactLabel(after), text, ts });
    } else {
      mobileNotify(after.assigned_to, { type: 'message', chatId, channel, name: contactLabel(after), text, ts });
    }
  }
}

// ======================================================================
// Suhu lead (cold / warm / hot)
// ======================================================================
function autoTemp(c) {
  if (c.status === 'Berhenti') return 'cold';
  if (['Terjadwal', 'Datang'].includes(c.booking_status) || c.stage >= 4) return 'hot';
  const t = now();
  const recent = db.prepare('SELECT body, ts FROM messages WHERE chat_id = ? AND from_me = 0 AND ts > ? ORDER BY ts DESC LIMIT 20')
    .all(c.chat_id, t - 7 * 86400000);
  const text7 = recent.map((m) => m.body || '').join('\n');
  const text3 = recent.filter((m) => m.ts > t - 3 * 86400000).map((m) => m.body || '').join('\n');
  const askedPrice = db.prepare(`SELECT 1 FROM contact_labels cl JOIN labels l ON l.id = cl.label_id
                                 WHERE cl.chat_id = ? AND l.name = 'Tanya harga'`).get(c.chat_id);
  // Pelanggan membalas lagi setelah CS merespons = ada percakapan.
  const engaged = c.first_reply_at && c.last_in_at && c.last_in_at > c.first_reply_at;
  let temp = 'cold';
  if (c.stage >= 3 || engaged || askedPrice || WARM_RE.test(text7)) temp = 'warm';
  if (HOT_RE.test(text3)) temp = 'hot';
  // Lama tidak ada kabar dari pelanggan: suhu turun.
  const idle = t - (c.last_in_at || c.first_in_at || t);
  if (temp === 'warm' && idle > 7 * 86400000) temp = 'cold';
  return temp;
}
// Hitung ulang suhu satu kontak. Koreksi CS dipertahankan, kecuali lead sudah booking (otomatis Hot).
function recomputeTemp(chatId) {
  const c = q.getContact.get(chatId);
  if (!c) return false;
  const booked = ['Terjadwal', 'Datang'].includes(c.booking_status) || c.stage >= 4;
  let temp = c.temp_manual ? c.temp : autoTemp(c);
  let manual = c.temp_manual;
  if (booked && temp !== 'hot') { temp = 'hot'; manual = 0; }
  const peak = Math.max(c.temp_peak || 1, TEMP_RANK[temp] || 1);
  if (temp === c.temp && peak === c.temp_peak && manual === c.temp_manual) return false;
  db.prepare('UPDATE contacts SET temp = ?, temp_peak = ?, temp_manual = ?, temp_at = ? WHERE chat_id = ?')
    .run(temp, peak, manual, now(), chatId);
  return true;
}
// Pendinginan berkala: lead yang lama diam turun suhunya.
let lastCoolAt = 0;
function coolingJob() {
  if (now() - lastCoolAt < 30 * 60000) return;
  lastCoolAt = now();
  const rows = db.prepare(`SELECT chat_id FROM contacts WHERE temp != 'cold' AND temp_manual = 0
                           AND COALESCE(last_in_at, first_in_at, 0) < ? LIMIT 1000`).all(now() - 3 * 86400000);
  let changed = 0;
  for (const r of rows) if (recomputeTemp(r.chat_id)) changed++;
  if (changed) broadcast({ type: 'chat' });
}
if (!db.prepare("SELECT value FROM settings WHERE key = 'temp_seeded'").get()) {
  for (const r of db.prepare('SELECT chat_id FROM contacts').all()) recomputeTemp(r.chat_id);
  db.prepare("INSERT INTO settings (key, value) VALUES ('temp_seeded', '1')").run();
}

// ======================================================================
// Kanal Instagram DM & Threads (API resmi Meta)
// ======================================================================
const channelState = {
  ig: { lastEventAt: null, lastError: null, lastSendAt: null },
  th: { lastEventAt: null, lastError: null, lastSendAt: null },
};
const sha = (v) => crypto.createHash('sha256').update(String(v)).digest('hex');
// Token yang diperpanjang otomatis disimpan di database, selama token di .env belum diganti.
function tokenFor(ch) {
  const env = ch === 'ig' ? IG.envToken : TH.envToken;
  if (!env) return '';
  const row = (k) => db.prepare('SELECT value FROM settings WHERE key = ?').get(k)?.value;
  return row(`${ch}_token_src`) === sha(env) && row(`${ch}_token`) ? row(`${ch}_token`) : env;
}
const igReady = () => !!(IG.appSecret && tokenFor('ig'));
const thReady = () => !!(TH.appSecret && tokenFor('th'));

function validMetaSignature(raw, header, secret) {
  if (!secret || !header || !String(header).startsWith('sha256=')) return false;
  const expected = 'sha256=' + crypto.createHmac('sha256', secret).update(raw).digest('hex');
  const a = Buffer.from(expected), b = Buffer.from(String(header));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

async function metaFetch(url, opts = {}) {
  const r = await fetch(url, opts);
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) throw new Error(j.error?.message || `HTTP ${r.status}`);
  return j;
}

// Satu pesan masuk/keluar dari kanal sosial.
async function ingestSocial({ channel, chatId, fromMe, body, hasMedia, mediaUrl, mediaType, ts, id, extRef, context, profile, source, adCode, adInfo }) {
  if (q.getMsg.get(id)) return; // webhook terkirim ulang
  if (fromMe && q.recentOwnDup.get(chatId, body, ts)) return;
  let contact = q.getContact.get(chatId);
  let isNew = false;
  if (!contact) {
    const p = (await profile?.().catch(() => null)) || {};
    q.insertContact.run(chatId, p.name || null, null, source || null, adCode || null,
      fromMe ? null : ts, ts, preview(body, hasMedia), fromMe ? 0 : 1, fromMe ? null : ts, fromMe ? ts : null, channel, p.handle || null);
    if (!fromMe) {
      const lead = db.prepare("SELECT id FROM labels WHERE name = 'Lead Baru'").get();
      if (lead) db.prepare('INSERT OR IGNORE INTO contact_labels (chat_id, label_id) VALUES (?, ?)').run(chatId, lead.id);
    }
    isNew = true;
  } else {
    db.prepare(`UPDATE contacts SET
        last_msg_at = MAX(COALESCE(last_msg_at, 0), ?), last_preview = ?, unread = unread + ?,
        first_in_at = COALESCE(first_in_at, ?),
        last_in_at = CASE WHEN ? THEN last_in_at ELSE MAX(COALESCE(last_in_at, 0), ?) END,
        last_out_at = CASE WHEN ? THEN MAX(COALESCE(last_out_at, 0), ?) ELSE last_out_at END,
        source = COALESCE(source, ?), ad_code = COALESCE(ad_code, ?)
      WHERE chat_id = ?`)
      .run(ts, preview(body, hasMedia), fromMe ? 0 : 1, fromMe ? null : ts, fromMe ? 1 : 0, ts, fromMe ? 1 : 0, ts, source || null, adCode || null, chatId);
  }
  if (adInfo) context = applyAd(chatId, adInfo, ts);
  const inserted = q.insertMsg.run(id, chatId, fromMe ? 1 : 0, body, hasMedia, mediaUrl || null, mediaType || null, ts, null,
    extRef || null, context ? JSON.stringify(context) : null).changes > 0;
  channelState[channel].lastEventAt = now();
  finishIngest({ chatId, fromMe, body, hasMedia, ts, id, isNew, inserted });
}

// ---------- Instagram ----------
const igReferrals = new Map(); // IGSID → referral iklan yang datang sebelum pesan pertama

// ---------- Asal iklan (Click-to-WhatsApp / Click-to-Instagram) ----------
// Pesan pertama dari iklan Meta membawa "kartu iklan": judul, link post/iklan, ID iklan,
// thumbnail, dan teks salam otomatis WA Business. Bentuknya berbeda per engine WAHA:
//  GOWS   : _data.Message.*.contextInfo.externalAdReply { title, body, sourceURL, sourceID, ctwaClid, thumbnail, greetingMessageBody, ... }
//  NOWEB  : _data.message.*.contextInfo.externalAdReply (nama field serupa)
//  WEBJS  : _data.ctwaContext { sourceUrl, sourceId, title, description, thumbnailUrl, ... }
//  Cloud  : referral { source_url, source_id, headline, body, ctwa_clid, ... }
// Jadi dicari secara rekursif, nama field dibandingkan tanpa huruf besar/kecil dan garis bawah.
const AD_KEYS = /^(externaladreply|externaladreplyinfo|ctwacontext|referral|adreply)$/;
const nk = (k) => String(k).toLowerCase().replace(/_/g, '');
function findAdObject(o, depth = 0, seen = new Set()) {
  if (!o || typeof o !== 'object' || depth > 9 || seen.has(o)) return null;
  seen.add(o);
  for (const [k, v] of Object.entries(o)) {
    if (v && typeof v === 'object' && !Array.isArray(v) && AD_KEYS.test(nk(k))) return v;
  }
  for (const v of Object.values(o)) {
    if (v && typeof v === 'object') { const r = findAdObject(v, depth + 1, seen); if (r) return r; }
  }
  return null;
}
function pick(o, ...names) {
  const want = names.map(nk);
  for (const [k, v] of Object.entries(o || {})) if (want.includes(nk(k)) && v !== null && v !== undefined && v !== '') return v;
  return null;
}
const clip = (v, n) => (v === null || v === undefined ? null : String(v).trim().slice(0, n) || null);
function extractAd(payload) {
  const a = findAdObject(payload);
  if (!a) return null;
  const url = clip(pick(a, 'sourceUrl', 'source_url', 'url'), 500);
  const id = clip(pick(a, 'sourceId', 'source_id', 'adId', 'ad_id'), 60);
  const clid = clip(pick(a, 'ctwaClid', 'ctwa_clid'), 300);
  const type = String(pick(a, 'sourceType', 'source_type', 'conversionSource') || '').toLowerCase();
  // Bukan iklan (mis. pratinjau link biasa): butuh ID iklan, click ID, atau sourceType "ad".
  if (!id && !clid && type !== 'ad' && !/fb\.me|facebook\.com|instagram\.com/i.test(url || '')) return null;
  const media = pick(a, 'thumbnailUrl', 'thumbnail_url', 'originalImageUrl', 'imageUrl', 'image_url', 'mediaUrl', 'photo_url', 'video_url');
  let thumbB64 = pick(a, 'thumbnail', 'jpegThumbnail');
  if (typeof thumbB64 !== 'string' || thumbB64.length < 100 || /^https?:/i.test(thumbB64)) thumbB64 = null;
  const app = String(pick(a, 'sourceApp', 'source_app') || '').toLowerCase();
  return {
    id, url, clid, type: type || null,
    app: /insta/.test(app) || /instagram\.com/i.test(url || '') ? 'Instagram' : /facebook|fb/.test(app) || /fb\.me|facebook\.com/i.test(url || '') ? 'Facebook' : (app ? app[0].toUpperCase() + app.slice(1) : null),
    title: clip(pick(a, 'title', 'headline', 'ad_title'), 200),
    body: clip(pick(a, 'body', 'description'), 400),
    greeting: clip(pick(a, 'greetingMessageBody', 'welcome_message'), 500) || clip(pick(pick(a, 'welcome_message') || {}, 'text'), 500),
    thumbUrl: typeof media === 'string' && /^https?:/i.test(media) ? media.slice(0, 1000) : null,
    thumbB64,
  };
}
// Simpan thumbnail iklan (base64 dari WhatsApp) sebagai file kecil.
function saveAdThumb(ad) {
  if (!ad.thumbB64) return ad.thumbUrl || null;
  try {
    const buf = Buffer.from(ad.thumbB64, 'base64');
    if (buf.length < 200 || buf.length > 400000) return ad.thumbUrl || null;
    const name = crypto.createHash('sha1').update(buf).digest('hex').slice(0, 20) + '.jpg';
    const dir = path.join(DATA_DIR, 'ad-thumbs');
    fs.mkdirSync(dir, { recursive: true });
    const f = path.join(dir, name);
    if (!fs.existsSync(f)) fs.writeFileSync(f, buf);
    return `/api/ad-thumb/${name}`;
  } catch { return ad.thumbUrl || null; }
}
// Catat iklan terakhir yang membawa pelanggan ini, lalu (opsional) cari nama campaign-nya.
function applyAd(chatId, ad, ts) {
  const thumb = saveAdThumb(ad);
  db.prepare(`UPDATE contacts SET ad_id = ?, ad_title = ?, ad_body = ?, ad_url = ?, ad_app = ?, ad_thumb = COALESCE(?, ad_thumb),
      ad_greeting = ?, ctwa_clid = COALESCE(?, ctwa_clid), ad_at = ?, ad_campaign = CASE WHEN ad_id IS ? THEN ad_campaign ELSE NULL END,
      source = CASE WHEN source IS NULL OR source IN ('Lainnya', 'Instagram organik') THEN 'Meta Ads' ELSE source END
    WHERE chat_id = ?`)
    .run(ad.id, ad.title, ad.body, ad.url, ad.app, thumb, ad.greeting, ad.clid, ts, ad.id, chatId);
  audit(null, 'ad_click', chatId, ad.title || ad.app || ad.id, { adId: ad.id, url: ad.url });
  if (ad.id) resolveAdCampaign(chatId, ad.id).catch(() => {});
  return { kind: 'ad', app: ad.app, title: ad.title, body: ad.body, url: ad.url, id: ad.id, thumb, greeting: ad.greeting };
}
// ----------------------------------------------------------------------
// Data iklan dari Meta Marketing API (token dengan izin ads_read)
// ----------------------------------------------------------------------
// Token: env META_ADS_TOKEN (menang) atau diisi admin di Pengaturan (terenkripsi APP_SECRET).
// Hasil disimpan per ID iklan di tabel meta_ads (bukan data pasien) dan disegarkan paling cepat 24 jam sekali.
const META_GRAPH_URL = (process.env.META_GRAPH_URL || 'https://graph.facebook.com/v23.0').replace(/\/$/, '');
const metaAdsToken = () => process.env.META_ADS_TOKEN || secretBox.open(rawSettings().meta_ads_token || '') || '';
const metaAdsSource = () => (process.env.META_ADS_TOKEN ? 'env' : rawSettings().meta_ads_token ? 'setting' : 'none');
const metaInflight = new Map();
async function graphGet(pathAndQuery) {
  const token = metaAdsToken();
  const sep = pathAndQuery.includes('?') ? '&' : '?';
  const r = await fetch(`${META_GRAPH_URL}/${pathAndQuery}${sep}access_token=${encodeURIComponent(token)}`, { signal: AbortSignal.timeout(10000) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) throw new Error(j.error?.message ? `${j.error.message}${j.error.code ? ` (kode ${j.error.code})` : ''}` : `HTTP ${r.status}`);
  return j;
}
async function saveRemoteThumb(url) {
  if (!url || !/^https?:\/\//.test(url)) return null;
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(10000) });
    if (!r.ok) return null;
    const buf = Buffer.from(await r.arrayBuffer());
    return saveAdThumb({ thumbB64: buf.toString('base64') });
  } catch { return null; }
}
// Tulis nama "Campaign › Iklan" (dan gambar bila belum ada) ke semua chat dengan ID iklan itu.
function applyMetaRow(row) {
  if (!row || row.error) return;
  const name = row.campaign ? `${row.campaign}${row.ad_name ? ' › ' + row.ad_name : ''}` : row.ad_name;
  if (!name && !row.thumb) return;
  const r = db.prepare(`UPDATE contacts SET ad_campaign = COALESCE(?, ad_campaign), ad_thumb = COALESCE(ad_thumb, ?)
      WHERE ad_id = ? AND (ad_campaign IS NOT ? OR (ad_thumb IS NULL AND ? IS NOT NULL))`)
    .run(name ? name.slice(0, 200) : null, row.thumb, String(row.ad_id), name ? name.slice(0, 200) : null, row.thumb);
  if (r.changes) broadcast({ type: 'chat' });
}
async function fetchMetaAd(adId, { force = false } = {}) {
  if (!metaAdsToken() || !/^\d{6,}$/.test(String(adId))) return null;
  const cur = db.prepare('SELECT * FROM meta_ads WHERE ad_id = ?').get(String(adId));
  if (cur && !force && now() - (cur.fetched_at || 0) < 24 * 3600000) { applyMetaRow(cur); return cur; }
  if (metaInflight.has(adId)) return metaInflight.get(adId);
  const job = (async () => {
    let row;
    try {
      const j = await graphGet(`${adId}?fields=name,effective_status,campaign{name},adset{name},creative{title,body,thumbnail_url,image_url}`);
      const cr = j.creative || {};
      const thumb = (await saveRemoteThumb(cr.thumbnail_url || cr.image_url)) || cur?.thumb || null;
      row = { ad_id: String(adId), campaign: j.campaign?.name || null, adset: j.adset?.name || null, ad_name: j.name || null,
        title: cr.title || null, body: cr.body || null, thumb, status: j.effective_status || null, fetched_at: now(), error: null };
    } catch (e) {
      row = { ...(cur || { ad_id: String(adId) }), fetched_at: now(), error: String(e.message || e).slice(0, 300) };
    }
    db.prepare(`INSERT INTO meta_ads (ad_id, campaign, adset, ad_name, title, body, thumb, status, fetched_at, error)
        VALUES (@ad_id, @campaign, @adset, @ad_name, @title, @body, @thumb, @status, @fetched_at, @error)
        ON CONFLICT(ad_id) DO UPDATE SET campaign = excluded.campaign, adset = excluded.adset, ad_name = excluded.ad_name, title = excluded.title,
          body = excluded.body, thumb = excluded.thumb, status = excluded.status, fetched_at = excluded.fetched_at, error = excluded.error`)
      .run({ campaign: null, adset: null, ad_name: null, title: null, body: null, thumb: null, status: null, ...row });
    applyMetaRow(row);
    return row;
  })().finally(() => metaInflight.delete(adId));
  metaInflight.set(adId, job);
  return job;
}
const resolveAdCampaign = (chatId, adId) => fetchMetaAd(adId);
// Ringkasan "iklan yang ditanyakan" untuk agent: data Meta (bila ada token), promo resmi dari katalog
// (cocok lewat ID iklan, atau nama campaign perkiraan), dan peringatan beda harga.
function adInfoFor(c) {
  if (!c) return null;
  const meta = c.ad_id ? db.prepare('SELECT campaign, adset, ad_name, title, body, thumb, status, fetched_at, error FROM meta_ads WHERE ad_id = ?').get(String(c.ad_id)) || null : null;
  let item = c.ad_id ? bot.adItem(c) : null;
  let via = item ? 'ID iklan' : null;
  if (!item && c.campaign_guess) {
    item = bot.catalog().find((it) => normText(it.name) === normText(c.campaign_guess)) || null;
    if (item) via = 'perkiraan campaign';
  }
  const promo = item ? { name: item.name, price: item.price || null, price_note: item.price_note || null, package: item.package || null,
    terms: item.terms || null, branch: item.branch_name || null, via } : null;
  const mismatch = c.ad_check || (item && via === 'ID iklan' ? bot.adMismatch(c, item) : null);
  if (!meta && !promo && !mismatch) return null;
  return { meta: meta && !meta.error ? meta : null, metaError: meta?.error || null, promo, mismatch };
}
// Nama iklan untuk laporan: campaign (jika ada token Meta Ads) › judul › link › ID.
const adLabel = (c) => c.ad_campaign || c.ad_title || (c.ad_body ? c.ad_body.slice(0, 60) : null) || (c.ad_url ? c.ad_url.replace(/^https?:\/\/(www\.)?/, '').slice(0, 60) : null) || (c.ad_id ? `Iklan ${c.ad_id}` : c.ad_at ? `Iklan ${c.ad_app || 'Meta'}` : null);
function keepRaw(chatId, kind, payload) {
  try {
    const txt = JSON.stringify(payload, (k, v) => (typeof v === 'string' && v.length > 2000 ? v.slice(0, 200) + `…[${v.length} karakter]` : v));
    db.prepare('INSERT INTO raw_events (chat_id, ts, kind, payload) VALUES (?, ?, ?, ?)').run(chatId, now(), kind, txt.slice(0, 60000));
    db.prepare('DELETE FROM raw_events WHERE id <= (SELECT MAX(id) - 300 FROM raw_events)').run();
  } catch {}
}
async function igProfile(igsid) {
  const j = await metaFetch(`${IG.base}/${IG.version}/${encodeURIComponent(igsid)}?fields=name,username&access_token=${encodeURIComponent(tokenFor('ig'))}`);
  return { name: j.name || (j.username ? `@${j.username}` : null), handle: j.username || null };
}
async function igIngest(payload) {
  for (const entry of payload?.entry || []) {
    for (const ev of entry.messaging || []) {
      const msg = ev.message;
      const ref = ev.referral || msg?.referral || null;
      const echo = !!msg?.is_echo;
      const igsid = echo ? ev.recipient?.id : ev.sender?.id;
      if (!igsid) continue;
      const adCode = ref ? String(ref.ref || ref.ad_id || '').slice(0, 40) || null : null;
      const igAd = ref && (ref.ad_id || ref.ads_context_data) ? {
        id: clip(ref.ad_id, 60), url: clip(ref.ads_context_data?.post_id && !/^\d+$/.test(ref.ads_context_data.post_id) ? `https://www.instagram.com/p/${ref.ads_context_data.post_id}` : null, 500),
        clid: null, type: 'ad', app: 'Instagram', title: clip(ref.ads_context_data?.ad_title, 200), body: null, greeting: null,
        thumbUrl: ref.ads_context_data?.photo_url || ref.ads_context_data?.video_url || null, thumbB64: null } : null;
      if (!msg) { if (ref) igReferrals.set(igsid, { adCode, ad: igAd, at: now() }); continue; }
      if (msg.is_deleted || msg.is_unsupported) continue;
      const pending = igReferrals.get(igsid);
      igReferrals.delete(igsid);
      const att = (msg.attachments || [])[0];
      const body = typeof msg.text === 'string' ? msg.text : '';
      const adInfo = !echo ? (igAd || pending?.ad || null) : null;
      await ingestSocial({
        adInfo,
        channel: 'ig', chatId: `ig:${igsid}`, fromMe: echo, body,
        hasMedia: att ? 1 : 0, mediaUrl: att?.payload?.url || null, mediaType: att?.type || null,
        ts: Number(ev.timestamp) || now(), id: `ig:${msg.mid || `${igsid}_${ev.timestamp}`}`, extRef: msg.mid || null,
        context: msg.reply_to?.story ? { kind: 'story_reply' } : null,
        profile: () => igProfile(igsid),
        source: adCode || pending?.adCode ? 'Meta Ads' : 'Instagram organik', adCode: adCode || pending?.adCode || null,
      });
    }
  }
}
async function igSend(c, text) {
  if (!igReady()) throw new Error('Instagram belum dihubungkan');
  if (text.length > 1000) throw new Error('Pesan Instagram maksimal 1.000 karakter');
  const since = now() - (c.last_in_at || 0);
  const body = { recipient: { id: c.chat_id.slice(3) }, message: { text } };
  // Aturan Meta: balasan biasa maksimal 24 jam setelah pesan pelanggan, tag Human Agent sampai 7 hari.
  if (since > 7 * 86400000) throw new Error('Instagram hanya mengizinkan balasan sampai 7 hari setelah pesan terakhir pelanggan');
  if (since > 24 * 3600000) Object.assign(body, { messaging_type: 'MESSAGE_TAG', tag: 'HUMAN_AGENT' });
  const j = await metaFetch(`${IG.base}/${IG.version}/${IG.userId}/messages`, {
    method: 'POST', headers: { Authorization: `Bearer ${tokenFor('ig')}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  channelState.ig.lastSendAt = now();
  return { id: `ig:${j.message_id || crypto.randomUUID()}`, extRef: j.message_id || null };
}

// ---------- Threads ----------
function collectThreadsChanges(node, out = []) {
  if (Array.isArray(node)) { for (const n of node) collectThreadsChanges(n, out); return out; }
  if (!node || typeof node !== 'object') return out;
  if (node.field && node.value && typeof node.value === 'object') out.push(node);
  for (const k of ['values', 'entry', 'changes']) if (node[k]) collectThreadsChanges(node[k], out);
  return out;
}
async function thIngest(payload) {
  for (const ch of collectThreadsChanges(payload)) {
    if (!['replies', 'mentions'].includes(ch.field)) continue;
    const v = ch.value;
    const username = String(v.username || '').replace(/^@/, '').toLowerCase();
    if (!username || !v.id) continue;
    const own = TH.username && username === TH.username;
    if (own) continue; // balasan klinik sendiri sudah tercatat saat dikirim
    const url = v.permalink || (v.shortcode ? `https://www.threads.com/@${username}/post/${v.shortcode}` : null);
    await ingestSocial({
      channel: 'th', chatId: `th:${username}`, fromMe: false, body: typeof v.text === 'string' ? v.text : '',
      hasMedia: v.media_url ? 1 : 0, mediaUrl: v.media_url || null, mediaType: v.media_type || null,
      ts: Date.parse(v.timestamp) || now(), id: `th:${v.id}`, extRef: String(v.id),
      context: { kind: ch.field === 'replies' ? 'reply' : 'mention', root: v.root_post?.id || null, url },
      profile: async () => ({ name: `@${username}`, handle: username }), source: 'Threads',
    });
  }
}
async function thFetchMe() {
  if (!tokenFor('th')) return;
  try {
    const j = await metaFetch(`${TH.base}/v1.0/me?fields=id,username&access_token=${encodeURIComponent(tokenFor('th'))}`);
    if (j.username) TH.username = String(j.username).toLowerCase();
  } catch (e) { channelState.th.lastError = `Profil Threads: ${e.message}`; }
}
// Balasan Threads tampil publik. Dikirim bertahap (buat container, tunggu, terbitkan), jadi berjalan di latar.
function thSend(c, text, sentBy) {
  if (!thReady()) throw new Error('Threads belum dihubungkan');
  if (text.length > 500) throw new Error('Balasan Threads maksimal 500 karakter');
  const target = db.prepare('SELECT ext_ref FROM messages WHERE chat_id = ? AND from_me = 0 AND ext_ref IS NOT NULL ORDER BY ts DESC LIMIT 1').get(c.chat_id);
  if (!target) throw new Error('Tidak ada balasan atau mention yang bisa dijawab');
  const id = `th:out:${crypto.randomUUID()}`;
  const ts = now();
  db.prepare(`INSERT INTO messages (id, chat_id, from_me, body, has_media, ts, sent_by, status, context) VALUES (?, ?, 1, ?, 0, ?, ?, 'sending', ?)`)
    .run(id, c.chat_id, text, ts, sentBy, JSON.stringify({ kind: 'public_reply', reply_to: target.ext_ref }));
  db.prepare('UPDATE contacts SET last_msg_at = ?, last_preview = ? WHERE chat_id = ?').run(ts, preview(text, 0), c.chat_id);
  (async () => {
    const tok = encodeURIComponent(tokenFor('th'));
    const form = (o) => new URLSearchParams(o);
    try {
      const box = await metaFetch(`${TH.base}/v1.0/${TH.userId}/threads`, {
        method: 'POST', body: form({ media_type: 'TEXT', text, reply_to_id: target.ext_ref, access_token: tokenFor('th') }),
      });
      let published = null, lastErr = null;
      for (const wait of [TH.publishDelayMs, 15000, 30000]) {
        await new Promise((r) => setTimeout(r, wait));
        try {
          published = await metaFetch(`${TH.base}/v1.0/${TH.userId}/threads_publish?creation_id=${encodeURIComponent(box.id)}&access_token=${tok}`, { method: 'POST' });
          break;
        } catch (e) { lastErr = e; }
      }
      if (!published) throw lastErr || new Error('Gagal menerbitkan');
      db.prepare('UPDATE messages SET status = NULL, ext_ref = ? WHERE id = ?').run(String(published.id), id);
      channelState.th.lastSendAt = now();
    } catch (e) {
      db.prepare("UPDATE messages SET status = 'failed' WHERE id = ?").run(id);
      channelState.th.lastError = `Kirim balasan: ${e.message}`;
      audit(sentBy, 'send_failed', c.chat_id, 'Threads', { error: e.message });
    }
    broadcast({ type: 'chat', chatId: c.chat_id });
  })();
  return { id, pending: true };
}

// Token Instagram dan Threads berlaku 60 hari. Diperpanjang otomatis tiap 7 hari.
async function refreshTokens() {
  for (const ch of ['ig', 'th']) {
    const env = ch === 'ig' ? IG.envToken : TH.envToken;
    if (!env) continue;
    const last = Number(db.prepare('SELECT value FROM settings WHERE key = ?').get(`${ch}_token_at`)?.value || 0);
    const src = db.prepare('SELECT value FROM settings WHERE key = ?').get(`${ch}_token_src`)?.value;
    if (src === sha(env) && now() - last < 7 * 86400000) continue;
    const url = ch === 'ig'
      ? `${IG.base}/refresh_access_token?grant_type=ig_refresh_token&access_token=${encodeURIComponent(tokenFor('ig'))}`
      : `${TH.base}/refresh_access_token?grant_type=th_refresh_token&access_token=${encodeURIComponent(tokenFor('th'))}`;
    try {
      const j = await metaFetch(url);
      if (!j.access_token) throw new Error('tidak ada token baru');
      setSetting(`${ch}_token`, j.access_token);
      setSetting(`${ch}_token_src`, sha(env));
      setSetting(`${ch}_token_at`, now());
    } catch (e) {
      channelState[ch].lastError = `Perpanjang token: ${e.message}`;
    }
  }
}

// Kirim lewat kanal kontak.
async function sendViaChannel(c, text, sentBy) {
  const ch = c.channel || channelOf(c.chat_id);
  if (ch === 'ig') return igSend(c, text);
  if (ch === 'th') return thSend(c, text, sentBy);
  return { id: await sendText(c.chat_id, text) };
}

// Setelah CS membalas (dari aplikasi atau HP).
// Hanya untuk balasan MANUSIA (CS inbox / WhatsApp langsung). Balasan bot tidak mengubah SLA manusia.
function afterOutgoing(chatId, ts, by, source = 'inbox') {
  if (source === 'bot' || source === 'blast') return;
  db.prepare(`UPDATE contacts SET first_reply_at = ?, first_reply_by = COALESCE(?, assigned_to), stage = MAX(stage, 2)
              WHERE chat_id = ? AND first_reply_at IS NULL AND first_in_at IS NOT NULL`).run(ts, by, chatId);
  db.prepare('UPDATE contacts SET human_first_reply_at = ? WHERE chat_id = ? AND human_first_reply_at IS NULL AND first_in_at IS NOT NULL').run(ts, chatId);
  db.prepare(`UPDATE contacts SET last_out_at = MAX(COALESCE(last_out_at, 0), ?),
              wait_customer_since = COALESCE(wait_customer_since, ?) WHERE chat_id = ?`).run(ts, ts, chatId);
}
function recordOutgoing(id, chatId, text, sentBy, ts = now(), source = 'inbox') {
  takeExpectedOwn(chatId, text);
  const waKey = channelOf(chatId) === 'wa' ? waKeyOf(id) : null;
  // Webhook bisa datang lebih dulu dengan ID berformat lain: cocokkan lewat ID kunci WhatsApp.
  const prior = waKey ? q.byWaKey.get(waKey, chatId) : null;
  if (prior) db.prepare('UPDATE messages SET sent_by = ?, source = ?, sender_device = NULL WHERE id = ?').run(sentBy, source, prior.id);
  else db.prepare(`INSERT INTO messages (id, chat_id, from_me, body, has_media, ts, sent_by, source, wa_key) VALUES (?, ?, 1, ?, 0, ?, ?, ?, ?)
              ON CONFLICT(id) DO UPDATE SET sent_by = excluded.sent_by, source = excluded.source`).run(id, chatId, text, ts, sentBy, source, waKey);
  db.prepare('UPDATE contacts SET last_msg_at = MAX(COALESCE(last_msg_at, 0), ?), last_preview = ? WHERE chat_id = ?').run(ts, preview(text, 0), chatId);
}

// ======================================================================
// Sinkron label ke WhatsApp Business (satu arah: aplikasi → WA)
// ======================================================================
const labelSync = { lastError: null, lastOkAt: null };
// Operasi label ke WhatsApp dijalankan satu per satu dengan jeda, supaya tidak membanjiri
// WhatsApp dengan perubahan beruntun (terlihat seperti bot). Label yang gagal dibuat tidak
// dicoba ulang selama 1 jam, kecuali lewat tombol "Sinkron ulang".
const LABEL_GAP_MS = Number(process.env.LABEL_GAP_MS || 1500);
let labelChain = Promise.resolve(), labelLastAt = 0;
const labelFailAt = new Map();
function labelOp(fn) {
  const run = labelChain.then(async () => {
    const wait = labelLastAt + LABEL_GAP_MS - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    try { return await fn(); } finally { labelLastAt = Date.now(); }
  });
  labelChain = run.catch(() => {});
  return run;
}
async function waEnsureLabel(label, force = false) {
  if (!force && !label.wa_label_id && Date.now() - (labelFailAt.get(label.id) || 0) < 3600000) return false;
  return labelOp(() => waEnsureLabelNow(label));
}
async function waEnsureLabelNow(label) {
  const body = { name: label.name, color: WA_COLOR[label.color] ?? 0 };
  try {
    let r;
    if (label.wa_label_id) {
      r = await waha('PUT', `/api/${WAHA_SESSION}/labels/${encodeURIComponent(label.wa_label_id)}`, body);
      if (r.status === 404) { db.prepare('UPDATE labels SET wa_label_id = NULL WHERE id = ?').run(label.id); label.wa_label_id = null; }
    }
    if (!label.wa_label_id) {
      r = await waha('POST', `/api/${WAHA_SESSION}/labels`, body);
      if (r.ok) {
        const j = await r.json().catch(() => ({}));
        if (j.id !== undefined) db.prepare('UPDATE labels SET wa_label_id = ? WHERE id = ?').run(String(j.id), label.id);
      }
    }
    if (!r.ok) throw new Error(`WAHA ${r.status}`);
    db.prepare('UPDATE labels SET wa_synced = 1 WHERE id = ?').run(label.id);
    labelFailAt.delete(label.id);
    labelSync.lastOkAt = now(); labelSync.lastError = null;
    return true;
  } catch (e) {
    labelFailAt.set(label.id, Date.now());
    db.prepare('UPDATE labels SET wa_synced = 0 WHERE id = ?').run(label.id);
    labelSync.lastError = `Label "${label.name}": ${e.message}`;
    return false;
  }
}
async function waDeleteLabel(waId) {
  if (!waId) return;
  try { await labelOp(() => waha('DELETE', `/api/${WAHA_SESSION}/labels/${encodeURIComponent(waId)}`)); } catch { /* diabaikan */ }
}
async function syncChatLabels(chatId) {
  if (channelOf(chatId) !== 'wa') return; // label WA Business hanya untuk chat WhatsApp
  try {
    const labels = db.prepare(`SELECT l.* FROM contact_labels cl JOIN labels l ON l.id = cl.label_id WHERE cl.chat_id = ?`).all(chatId);
    for (const l of labels) if (!l.wa_label_id) await waEnsureLabel(l);
    const ids = db.prepare(`SELECT l.wa_label_id FROM contact_labels cl JOIN labels l ON l.id = cl.label_id
                            WHERE cl.chat_id = ? AND l.wa_label_id IS NOT NULL`).all(chatId).map((r) => ({ id: r.wa_label_id }));
    const r = await labelOp(() => waha('PUT', `/api/${WAHA_SESSION}/labels/chats/${encodeURIComponent(chatId)}/`, { labels: ids }));
    if (!r.ok) throw new Error(`WAHA ${r.status}`);
    labelSync.lastOkAt = now(); labelSync.lastError = null;
  } catch (e) {
    labelSync.lastError = `Chat ${chatId}: ${e.message}`;
  }
}
async function syncAllLabels() {
  let ok = 0, fail = 0;
  for (const l of db.prepare('SELECT * FROM labels').all()) (await waEnsureLabel(l, true)) ? ok++ : fail++;
  const chats = db.prepare("SELECT DISTINCT cl.chat_id FROM contact_labels cl JOIN contacts c ON c.chat_id = cl.chat_id WHERE c.channel = 'wa'").all();
  for (const c of chats) await syncChatLabels(c.chat_id);
  return { labels: ok, failed: fail, chats: chats.length };
}

// ======================================================================
// Reminder
// ======================================================================
function createReminder({ chatId, type, step = null, anchor = null, reason, dueAt, assignedTo, createdBy, templateKey = null }) {
  const r = db.prepare(`INSERT INTO reminders (chat_id, type, step, anchor_ts, reason, due_at, assigned_to, created_by, created_at, template_key)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(chatId, type, step, anchor, reason, dueAt, assignedTo, createdBy, now(), templateKey);
  audit(createdBy, 'reminder_create', chatId, Number(r.lastInsertRowid), { type, step, due_at: dueAt });
  return Number(r.lastInsertRowid);
}

// Rantai "belum membalas": 3, 6, 24 jam sejak pesan CS pertama yang belum dibalas.
function noReplyJob() {
  const t = now();
  const rows = db.prepare(`SELECT chat_id, wait_customer_since, assigned_to, no_reply_stopped FROM contacts
                           WHERE wait_customer_since IS NOT NULL AND status = 'Aktif' AND opted_out = 0`).all();
  let created = 0;
  for (const c of rows) {
    if (c.no_reply_stopped === c.wait_customer_since) continue;
    let target = null;
    for (const [label, h] of NO_REPLY_STEPS) if (t >= c.wait_customer_since + h * 3600000) target = [label, h];
    if (!target) continue;
    const exists = db.prepare(`SELECT id FROM reminders WHERE chat_id = ? AND type = 'no_reply' AND anchor_ts = ? AND step IN (?, ?)`)
      .get(c.chat_id, c.wait_customer_since, target[0], NO_REPLY_LEGACY[target[0]] || target[0]);
    if (exists) continue;
    db.prepare(`UPDATE reminders SET status = 'superseded', done_at = ? WHERE chat_id = ? AND type = 'no_reply'
                AND status = 'pending'`).run(t, c.chat_id);
    createReminder({
      chatId: c.chat_id, type: 'no_reply', step: target[0], anchor: c.wait_customer_since,
      reason: `Pelanggan belum membalas ${target[0]} sejak pesan terakhir CS`,
      dueAt: c.wait_customer_since + target[1] * 3600000, assignedTo: c.assigned_to, createdBy: null, templateKey: 'tpl_no_reply',
    });
    created++;
  }
  if (created) broadcast({ type: 'reminder' });
}

// H+1, H+7, H+30 setelah treatment, pukul 09.00 WIB.
function schedulePostTreatment(c, user) {
  if (c.treatment_status !== 'Sudah' || !isIsoDate(c.treatment_date)) return;
  db.prepare(`UPDATE reminders SET status = 'cancelled', note = 'Tanggal treatment berubah', done_at = ?
              WHERE chat_id = ? AND type = 'post_treatment' AND status = 'pending' AND step NOT LIKE ?`)
    .run(now(), c.chat_id, `%|${c.treatment_date}`);
  for (const [label, d] of POST_TREATMENT_STEPS) {
    const step = `${label}|${c.treatment_date}`;
    if (db.prepare("SELECT id FROM reminders WHERE chat_id = ? AND type = 'post_treatment' AND step = ?").get(c.chat_id, step)) continue;
    const due = dayStart(c.treatment_date) + d * 86400000 + 9 * 3600000;
    createReminder({
      chatId: c.chat_id, type: 'post_treatment', step, reason: `Follow-up ${label} setelah ${c.treatment_type || 'treatment'}`,
      dueAt: due, assignedTo: c.assigned_to, createdBy: user, templateKey: label === 'H+1' ? 'tpl_h1' : label === 'H+7' ? 'tpl_h7' : 'tpl_h30',
    });
  }
}

// ======================================================================
// Login & hak akses
// ======================================================================
function sign(value) { return crypto.createHmac('sha256', APP_SECRET).update(value).digest('base64url'); }
// Sesi browser 12 jam; sesi di aplikasi Android 30 hari (diperpanjang otomatis selama dipakai),
// supaya CS tidak tiba-tiba diminta login lagi di HP.
const SESSION_WEB = 12 * 3600 * 1000, SESSION_APP = 30 * 86400000;
function makeToken(userId, ttl = SESSION_WEB) {
  const v = `${userId}.${now() + ttl}`;
  return `${v}.${sign(v)}`;
}
function setSid(res, userId, app) {
  const ttl = app ? SESSION_APP : SESSION_WEB;
  res.setHeader('Set-Cookie', `sid=${encodeURIComponent(makeToken(userId, ttl))}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${ttl / 1000}${COOKIE_SECURE ? '; Secure' : ''}`);
}
function readToken(token) {
  if (!token) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const v = `${parts[0]}.${parts[1]}`;
  const a = Buffer.from(sign(v));
  const b = Buffer.from(parts[2]);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b) || Number(parts[1]) < now()) return null;
  return Number(parts[0]);
}
function getCookie(req, name) {
  const m = (req.headers.cookie || '').match(new RegExp(`(?:^|; )${name}=([^;]+)`));
  return m ? decodeURIComponent(m[1]) : null;
}
function safeEqual(a, b) {
  const x = crypto.createHash('sha256').update(String(a)).digest();
  const y = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(x, y);
}
function loadUser(id) {
  const u = db.prepare(`SELECT u.*, r.name AS role_name, r.perms, r.locked FROM users u JOIN roles r ON r.id = u.role_id
                        WHERE u.id = ? AND u.active = 1`).get(id);
  if (!u) return null;
  u.perms = new Set(JSON.parse(u.perms || '[]'));
  return u;
}
// Pengguna yang dihitung sebagai CS di dashboard dan bisa menerima tiket.
function agentNames() {
  return db.prepare(`SELECT u.name, r.perms FROM users u JOIN roles r ON r.id = u.role_id WHERE u.active = 1 ORDER BY u.name`).all()
    .filter((u) => { const p = JSON.parse(u.perms); return p.includes('reply') && !p.includes('manage_users'); })
    .map((u) => u.name);
}
// ======================================================================
// Pembagian chat otomatis (auto-assign)
// ======================================================================
// Chat baru yang belum dipegang siapa pun langsung diberikan ke satu CS:
//  - mode "load": CS dengan chat aktif (24 jam terakhir) paling sedikit;
//  - mode "rr"  : bergiliran, CS yang paling lama tidak mendapat chat.
// Yang ikut dibagi: pengguna aktif yang boleh membalas, "ikut dibagi" menyala,
// status "Siap", dan (bila diatur) sedang online di web atau aplikasi Android.
const ASSIGN_WINDOW = 24 * 3600000;
if (!db.prepare("SELECT value FROM settings WHERE key = 'auto_assign_seeded'").get()) {
  // Supervisor tidak ikut dibagi secara bawaan; bisa dinyalakan dari Pengaturan.
  for (const u of db.prepare('SELECT u.id, r.perms FROM users u JOIN roles r ON r.id = u.role_id').all()) {
    if (JSON.parse(u.perms).includes('supervise')) db.prepare('UPDATE users SET auto_assign = 0 WHERE id = ?').run(u.id);
  }
  setSetting('auto_assign_seeded', '1');
}
function isOnline(user) {
  const n = String(user.name).toLowerCase();
  for (const c of clients) if (String(c.user).toLowerCase() === n) return true;
  for (const c of mobileClients) if (c.userId === user.id) return true;
  return false;
}
function agentLoad(name) {
  return db.prepare(`SELECT COUNT(*) AS n FROM contacts WHERE assigned_to = ? AND status = 'Aktif' AND last_msg_at >= ?`)
    .get(name, now() - ASSIGN_WINDOW).n;
}
// Semua CS beserta status pembagian, untuk Pengaturan dan dashboard.
function assignRoster() {
  const names = new Set(agentNames());
  return db.prepare(`SELECT u.id, u.name, u.branch_id, u.auto_assign, u.on_duty, u.last_auto_at FROM users u WHERE u.active = 1 ORDER BY u.name`).all()
    .filter((u) => names.has(u.name))
    .map((u) => ({ ...u, online: isOnline(u), load: agentLoad(u.name) }));
}
function pickAgent(contact) {
  const st = getSettings();
  let pool = assignRoster().filter((u) => u.auto_assign && u.on_duty && (!st.auto_assign_online || u.online));
  if (st.auto_assign_max) pool = pool.filter((u) => u.load < st.auto_assign_max);
  if (contact.branch_id) {
    const same = pool.filter((u) => u.branch_id === contact.branch_id || !u.branch_id);
    if (same.length) pool = same;
  }
  if (!pool.length) return null;
  const older = (a, b) => (a.last_auto_at || 0) - (b.last_auto_at || 0) || a.name.localeCompare(b.name);
  pool.sort(st.auto_assign_mode === 'rr' ? older : (a, b) => a.load - b.load || older(a, b));
  return pool[0];
}
// Mengembalikan nama CS yang menerima, atau null kalau tidak dibagi.
function autoAssign(chatId) {
  const st = getSettings();
  if (!st.auto_assign) return null;
  const c = q.getContact.get(chatId);
  if (!c || c.assigned_to || c.status !== 'Aktif' || c.opted_out) return null;
  const agent = pickAgent(c);
  if (!agent) return null;
  const t = now();
  const r = db.prepare('UPDATE contacts SET assigned_to = ?, assigned_at = ?, branch_id = COALESCE(branch_id, ?) WHERE chat_id = ? AND assigned_to IS NULL')
    .run(agent.name, t, agent.branch_id, chatId);
  if (!r.changes) return null;
  db.prepare('UPDATE users SET last_auto_at = ? WHERE id = ?').run(t, agent.id);
  db.prepare("UPDATE reminders SET assigned_to = ? WHERE chat_id = ? AND status = 'pending' AND assigned_to IS NULL").run(agent.name, chatId);
  audit(null, 'auto_assign', chatId, agent.name, { mode: st.auto_assign_mode, load: agent.load });
  return agent.name;
}
function notifyAssigned(name, c, text) {
  // type "transfer" agar aplikasi Android versi lama tetap membunyikan notifikasi.
  mobileNotify(name, { type: 'transfer', kind: 'auto', chatId: c.chat_id, channel: c.channel || 'wa', name: contactLabel(c), text: text || 'Chat baru untuk Anda', ts: now() });
}
// Antrean yang menunggu (mis. saat belum ada CS online) dibagi begitu ada CS yang siap.
function autoAssignJob() {
  if (!getSettings().auto_assign) return;
  const rows = db.prepare(`SELECT chat_id FROM contacts WHERE assigned_to IS NULL AND status = 'Aktif' AND opted_out = 0
                           AND last_in_at IS NOT NULL AND last_in_at > COALESCE(last_out_at, 0) AND last_in_at > ?
                           ORDER BY last_in_at ASC LIMIT 50`).all(now() - 3 * 86400000);
  let n = 0;
  for (const { chat_id } of rows) {
    const who = autoAssign(chat_id);
    if (!who) break; // tidak ada CS yang bisa menerima; coba lagi di putaran berikutnya
    const c = q.getContact.get(chat_id);
    notifyAssigned(who, c, c.last_preview);
    broadcast({ type: 'chat', chatId: chat_id, assignedTo: who });
    n++;
  }
  return n;
}
const can = (req, perm) => req.u.perms.has(perm);
const need = (...perms) => (req, res, next) => (perms.some((p) => can(req, p)) ? next() : res.status(403).json({ error: 'Anda tidak punya akses untuk ini' }));

// ======================================================================
// App
// ======================================================================
const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');

app.post('/webhook/waha', express.json({ limit: '10mb' }), (req, res) => {
  if (WEBHOOK_TOKEN && !safeEqual(req.query.token || '', WEBHOOK_TOKEN)) return res.sendStatus(403);
  res.sendStatus(200);
  const evt = req.body || {};
  (async () => {
    if (evt.event === 'message' || evt.event === 'message.any') await saveIncomingEvent(evt);
    else if (evt.event === 'session.status') onWaStatus(evt.payload?.status, evt.me || evt.payload?.me);
  })().catch((e) => console.error('Gagal memproses webhook:', e));
});

// Webhook Meta: verifikasi saat didaftarkan di App Dashboard.
function metaHandshake(req, res) {
  const ok = req.query['hub.mode'] === 'subscribe' && META_VERIFY_TOKEN && safeEqual(req.query['hub.verify_token'] || '', META_VERIFY_TOKEN);
  return ok ? res.type('text/plain').send(String(req.query['hub.challenge'] || '')) : res.sendStatus(403);
}
app.get('/webhook/instagram', metaHandshake);
app.get('/webhook/threads', metaHandshake);
for (const [ch, route, handler] of [['ig', '/webhook/instagram', igIngest], ['th', '/webhook/threads', thIngest]]) {
  app.post(route, express.raw({ type: '*/*', limit: '5mb' }), (req, res) => {
    const secret = ch === 'ig' ? IG.appSecret : TH.appSecret;
    if (!validMetaSignature(req.body, req.get('x-hub-signature-256'), secret)) {
      channelState[ch].lastError = 'Webhook ditolak: tanda tangan tidak cocok (cek APP_SECRET)';
      return res.sendStatus(403);
    }
    res.sendStatus(200);
    let payload;
    try { payload = JSON.parse(req.body.toString('utf8')); } catch { return; }
    handler(payload).catch((e) => { channelState[ch].lastError = e.message; console.error(`Webhook ${ch}:`, e); });
  });
}

app.use(express.json({ limit: '2mb' }));
app.use(express.static(path.join(__dirname, 'public')));
app.get('/clinic-logo', (req, res) => {
  const f = path.join(DATA_DIR, 'clinic-logo');
  if (!fs.existsSync(f)) return res.sendStatus(404);
  res.setHeader('Content-Type', fs.readFileSync(f + '.type', 'utf8'));
  res.setHeader('Cache-Control', 'no-cache');
  res.send(fs.readFileSync(f));
});
// Cek cepat untuk DevOps: versi aplikasi dan apakah server hidup (tanpa login).
const APP_VERSION = JSON.parse(fs.readFileSync(new URL('./package.json', import.meta.url))).version;
app.get('/api/health', (req, res) => res.json({ ok: true, version: APP_VERSION }));
app.get('/api/public', (req, res) => res.json({ clinic_name: getSettings().clinic_name, has_logo: getSettings().has_logo }));

const loginAttempts = new Map();
app.post('/api/login', async (req, res) => {
  const { user, pass } = req.body || {};
  const key = `${req.ip}|${String(user).toLowerCase()}`;
  const a = loginAttempts.get(key) || { n: 0, until: 0 };
  if (a.until > now()) return res.status(429).json({ error: 'Terlalu banyak percobaan. Coba lagi dalam beberapa menit.' });
  await new Promise((r) => setTimeout(r, 300));
  const u = db.prepare('SELECT * FROM users WHERE name = ? AND active = 1').get(String(user || '').trim());
  if (!u || !verifyPassword(pass || '', u.password_hash)) {
    a.n += 1; if (a.n >= 5) { a.until = now() + 5 * 60000; a.n = 0; }
    loginAttempts.set(key, a);
    return res.status(401).json({ error: 'Nama atau password salah' });
  }
  loginAttempts.delete(key);
  audit(u.name, 'login', null, req.body?.app ? 'Aplikasi Android' : null);
  setSid(res, u.id, !!req.body?.app);
  res.json({ ok: true });
});
app.post('/api/logout', (req, res) => {
  res.setHeader('Set-Cookie', 'sid=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0');
  res.json({ ok: true });
});

// Aliran notifikasi untuk aplikasi Android. Pakai token perangkat, bukan cookie.
app.get('/api/mobile/stream', (req, res) => {
  const auth = deviceFromReq(req);
  if (!auth) return res.status(401).json({ error: 'Perangkat belum terdaftar atau akun nonaktif' });
  if (!auth.user.perms.has('reply')) return res.status(403).json({ error: 'Akun ini tidak menerima tiket' });
  db.prepare('UPDATE devices SET last_seen_at = ? WHERE id = ?').run(now(), auth.device.id);
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  // Ringkasan saat tersambung, supaya lead yang masuk ketika HP offline tetap diketahui.
  const unassigned = db.prepare("SELECT COUNT(*) AS n FROM contacts WHERE assigned_to IS NULL AND status = 'Aktif' AND last_in_at > COALESCE(last_out_at, 0)").get().n;
  const myUnread = db.prepare('SELECT COUNT(*) AS n FROM contacts WHERE assigned_to = ? AND unread > 0').get(auth.user.name).n;
  res.write(`data: ${JSON.stringify({ type: 'hello', user: auth.user.name, unassigned, myUnread, ts: now() })}\n\n`);
  const client = { res, userId: auth.user.id };
  mobileClients.add(client);
  const ping = setInterval(() => res.write(': ping\n\n'), 25000);
  req.on('close', () => { clearInterval(ping); mobileClients.delete(client); });
});
app.post('/api/mobile/logout', (req, res) => {
  const auth = deviceFromReq(req);
  if (auth) {
    db.prepare('DELETE FROM devices WHERE id = ?').run(auth.device.id);
    audit(auth.user.name, 'device_logout', null, auth.device.name);
  }
  res.json({ ok: true });
});

app.use('/api', (req, res, next) => {
  const tok = getCookie(req, 'sid');
  const u = loadUser(readToken(tok));
  if (!u) return res.status(401).json({ error: 'Silakan login' });
  // Perpanjang sesi yang masih dipakai: aplikasi bila sisa < 25 hari, browser bila sisa < 6 jam.
  const left = Number(String(tok).split('.')[1]) - now();
  const inApp = req.get('X-MAC-App') === '1';
  if (inApp ? left < SESSION_APP - 5 * 86400000 : left < 6 * 3600 * 1000) setSid(res, u.id, inApp);
  req.u = u;
  req.user = u.name;
  next();
});

app.get('/api/me', (req, res) => {
  res.json({
    user: req.user, role: req.u.role_name, perms: [...req.u.perms], branchId: req.u.branch_id,
    agents: agentNames(), stages: STAGES, statuses: STATUSES, sources: SOURCES, reasons: REASONS,
    bookingStatuses: BOOKING_STATUSES, treatmentStatuses: TREATMENT_STATUSES, labelColors: LABEL_COLORS,
    reminderTypes: REMINDER_TYPES, reminderOutcomes: REMINDER_OUTCOMES, permList: PERMS, channels: CHANNELS, temps: TEMPS,
    channelReady: { wa: true, ig: igReady(), th: thReady() },
    labels: db.prepare('SELECT * FROM labels ORDER BY name').all(),
    branches: db.prepare('SELECT * FROM branches ORDER BY name').all(),
    settings: getSettings(), onDuty: req.u.on_duty ? 1 : 0, autoAssignMe: req.u.auto_assign ? 1 : 0,
    blast: { perHour: BLAST_PER_HOUR, hours: `${BLAST_START_HOUR}-${BLAST_END_HOUR}`, cooldownDays: BLAST_COOLDOWN_DAYS, footer: BLAST_FOOTER.trim() },
  });
});

// Aplikasi Android mendaftarkan HP setelah login. Satu HP = satu token; login ulang mengganti token lama.
app.post('/api/devices', (req, res) => {
  const name = String(req.body?.name || 'Android').slice(0, 80);
  const installId = String(req.body?.installId || '').slice(0, 80);
  const label = installId ? `${name} · ${installId}` : name;
  const token = crypto.randomBytes(32).toString('base64url');
  db.prepare('DELETE FROM devices WHERE name = ?').run(label);
  db.prepare('INSERT INTO devices (user_id, token_hash, name, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?)')
    .run(req.u.id, hashDeviceToken(token), label, now(), null);
  audit(req.user, 'device_register', null, name);
  res.json({ token, user: req.user });
});

app.get('/api/events', (req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.write('retry: 3000\n\n');
  const client = { res, user: req.user };
  clients.add(client);
  const ping = setInterval(() => res.write(': ping\n\n'), 25000);
  req.on('close', () => { clearInterval(ping); clients.delete(client); });
});

// Ringkasan untuk notifikasi dan badge menu.
app.get('/api/summary', (req, res) => {
  const sla = getSettings().sla_minutes * 60000;
  const t = now();
  const mineWhere = can(req, 'supervise') ? '1 = 1' : 'r.assigned_to = ?';
  const p = can(req, 'supervise') ? [] : [req.user];
  res.json({
    unassigned: db.prepare("SELECT COUNT(*) AS n FROM contacts WHERE assigned_to IS NULL AND status = 'Aktif' AND first_in_at IS NOT NULL").get().n,
    myUnread: db.prepare('SELECT COALESCE(SUM(unread > 0), 0) AS n FROM contacts WHERE assigned_to = ?').get(req.user).n,
    overSla: db.prepare(`SELECT COUNT(*) AS n FROM contacts WHERE status = 'Aktif' AND last_in_at IS NOT NULL
                         AND last_in_at > COALESCE(last_out_at, 0) AND ? - last_in_at > ?`).get(t, sla).n,
    remindersDue: db.prepare(`SELECT COUNT(*) AS n FROM reminders r WHERE r.status = 'pending' AND r.due_at <= ? AND ${mineWhere}`)
      .get(t, ...p).n,
  });
});

// ---------- Tiket / chat ----------
const CONTACT_SELECT = `SELECT c.*, (SELECT GROUP_CONCAT(label_id) FROM contact_labels cl WHERE cl.chat_id = c.chat_id) AS label_ids,
  (SELECT MIN(due_at) FROM reminders r WHERE r.chat_id = c.chat_id AND r.status = 'pending') AS next_reminder_at,
  b.name AS branch_name FROM contacts c LEFT JOIN branches b ON b.id = c.branch_id`;

app.get('/api/chats', need('view_chats'), (req, res) => {
  const filter = req.query.filter || 'unassigned';
  const term = (req.query.q || '').trim();
  const sla = getSettings().sla_minutes * 60000;
  const where = ['c.first_in_at IS NOT NULL OR c.last_out_at IS NOT NULL'];
  const params = [];
  if (filter === 'unassigned') where.push("c.assigned_to IS NULL AND c.status = 'Aktif'");
  if (filter === 'mine') { where.push('c.assigned_to = ?'); params.push(req.user); }
  if (filter === 'sla') { where.push("c.status = 'Aktif' AND c.last_in_at > COALESCE(c.last_out_at, 0) AND ? - c.last_in_at > ?"); params.push(now(), sla); }
  if (filter === 'waiting') { where.push("c.status = 'Aktif' AND c.last_in_at > COALESCE(c.last_out_at, 0)"); }
  if (term) { where.push('(c.name LIKE ? OR c.phone LIKE ? OR c.handle LIKE ? OR c.ad_code LIKE ? OR c.notes LIKE ? OR c.ad_title LIKE ? OR c.ad_campaign LIKE ? OR c.ad_id LIKE ? OR c.campaign_guess LIKE ?)'); params.push(...Array(9).fill(`%${term}%`)); }
  if (CHANNELS[req.query.channel]) { where.push('c.channel = ?'); params.push(req.query.channel); }
  if (TEMPS[req.query.temp]) { where.push('c.temp = ?'); params.push(req.query.temp); }
  if (Number(req.query.label)) { where.push('EXISTS (SELECT 1 FROM contact_labels cl WHERE cl.chat_id = c.chat_id AND cl.label_id = ?)'); params.push(Number(req.query.label)); }
  if (Number(req.query.branch)) { where.push('c.branch_id = ?'); params.push(Number(req.query.branch)); }
  if (req.query.agent) { where.push('c.assigned_to = ?'); params.push(String(req.query.agent)); }
  const order = filter === 'sla' || filter === 'waiting' ? 'c.last_in_at ASC' : 'c.last_msg_at DESC';
  const sql = `${CONTACT_SELECT} WHERE ${where.map((w) => `(${w})`).join(' AND ')} ORDER BY ${order} LIMIT 300`;
  const counts = db.prepare(`SELECT
      COALESCE(SUM(assigned_to IS NULL AND status = 'Aktif' AND first_in_at IS NOT NULL), 0) AS unassigned,
      COALESCE(SUM(assigned_to = ?), 0) AS mine,
      COALESCE(SUM(status = 'Aktif' AND last_in_at > COALESCE(last_out_at, 0) AND ? - last_in_at > ?), 0) AS sla
      FROM contacts`).get(req.user, now(), sla);
  res.json({ chats: db.prepare(sql).all(...params), counts, serverNow: now() });
});

function loadChat(req, res) {
  const c = q.getContact.get(resolveAlias(req.params.id));
  if (!c) { res.status(404).json({ error: 'Chat tidak ditemukan' }); return null; }
  return c;
}
function canManage(req, c) { return c.assigned_to === req.user || can(req, 'manage_tickets'); }
function requireManage(req, res, c) {
  if (canManage(req, c)) return true;
  res.status(403).json({ error: c.assigned_to ? `Tiket ini dipegang ${c.assigned_to}` : 'Ambil tiket ini dulu' });
  return false;
}

app.get('/api/chats/:id', need('view_chats'), (req, res) => {
  const c = loadChat(req, res); if (!c) return;
  if (c.assigned_to === req.user && c.unread) db.prepare('UPDATE contacts SET unread = 0 WHERE chat_id = ?').run(c.chat_id);
  const contact = db.prepare(`${CONTACT_SELECT} WHERE c.chat_id = ?`).get(c.chat_id);
  contact.label_ids = q.labelIds.all(c.chat_id).map((r) => r.label_id);
  const reminders = db.prepare('SELECT * FROM reminders WHERE chat_id = ? ORDER BY due_at DESC LIMIT 50').all(c.chat_id)
    .map((r) => ({ ...r, template: r.template_key ? renderTemplate(getSettings()[r.template_key], c) : null }));
  contact.ad_info = adInfoFor(contact);
  res.json({ contact, messages: q.messages.all(c.chat_id), reminders, serverNow: now() });
});

app.post('/api/chats/:id/claim', need('reply'), (req, res) => {
  const c = loadChat(req, res); if (!c) return;
  const r = db.prepare('UPDATE contacts SET assigned_to = ?, assigned_at = ?, branch_id = COALESCE(branch_id, ?) WHERE chat_id = ? AND assigned_to IS NULL')
    .run(req.user, now(), req.u.branch_id, c.chat_id);
  if (r.changes === 0) {
    const cur = q.getContact.get(c.chat_id);
    if (cur.assigned_to !== req.user) return res.status(409).json({ error: `Sudah diambil ${cur.assigned_to}` });
  } else {
    audit(req.user, 'claim', c.chat_id);
    db.prepare("UPDATE reminders SET assigned_to = ? WHERE chat_id = ? AND status = 'pending' AND assigned_to IS NULL").run(req.user, c.chat_id);
    bot.humanTookOver(c.chat_id, now(), 'claim');
  }
  broadcast({ type: 'chat', chatId: c.chat_id });
  res.json({ ok: true });
});

// Telemarketing menekan tombol Telepon (dicatat untuk riwayat dan KPI).
app.post('/api/chats/:id/call', need('reply'), (req, res) => {
  const c = loadChat(req, res); if (!c) return;
  const rid = Number(req.body?.reminderId) || null;
  audit(req.user, 'call', c.chat_id, c.phone ? '+' + c.phone : null, rid ? { reminder: rid } : null);
  res.json({ ok: true });
});
app.post('/api/chats/:id/release', (req, res) => {
  const c = loadChat(req, res); if (!c) return;
  if (!requireManage(req, res, c)) return;
  db.prepare('UPDATE contacts SET assigned_to = NULL, assigned_at = NULL WHERE chat_id = ?').run(c.chat_id);
  audit(req.user, 'release', c.chat_id, c.assigned_to);
  broadcast({ type: 'chat', chatId: c.chat_id });
  res.json({ ok: true });
});

app.post('/api/chats/:id/transfer', (req, res) => {
  const c = loadChat(req, res); if (!c) return;
  if (!requireManage(req, res, c)) return;
  const to = req.body?.to;
  if (!agentNames().includes(to)) return res.status(400).json({ error: 'Penerima tidak dikenal' });
  db.prepare('UPDATE contacts SET assigned_to = ?, assigned_at = ? WHERE chat_id = ?').run(to, now(), c.chat_id);
  db.prepare("UPDATE reminders SET assigned_to = ? WHERE chat_id = ? AND status = 'pending'").run(to, c.chat_id);
  audit(req.user, 'transfer', c.chat_id, to, { from: c.assigned_to });
  bot.humanTookOver(c.chat_id, now(), 'transfer');
  broadcast({ type: 'chat', chatId: c.chat_id });
  broadcast({ type: 'reminder' });
  if (to !== req.user) mobileNotify(to, { type: 'transfer', chatId: c.chat_id, name: contactLabel(c), text: `Dialihkan oleh ${req.user}`, ts: now() });
  res.json({ ok: true });
});

const EDITABLE = ['name', 'source', 'ad_code', 'stage', 'status', 'stop_reason', 'follow_up', 'notes', 'opted_out',
  'branch_id', 'booking_status', 'booking_date', 'treatment_status', 'treatment_type', 'treatment_date', 'therapist'];
app.patch('/api/chats/:id', (req, res) => {
  const c = loadChat(req, res); if (!c) return;
  if (!requireManage(req, res, c)) return;
  const b = req.body || {};
  const n = { ...c };
  const str = (v, max) => (String(v ?? '').trim().slice(0, max) || null);
  if (b.name !== undefined) n.name = str(b.name, 80);
  if (b.source !== undefined) n.source = SOURCES.includes(b.source) ? b.source : null;
  if (b.ad_code !== undefined) n.ad_code = str(b.ad_code, 40);
  if (b.stage !== undefined) { if (!STAGES[Number(b.stage)]) return res.status(400).json({ error: 'Tahap tidak valid' }); n.stage = Number(b.stage); }
  if (b.status !== undefined) { if (!STATUSES.includes(b.status)) return res.status(400).json({ error: 'Status tidak valid' }); n.status = b.status; }
  if (b.stop_reason !== undefined) n.stop_reason = REASONS.includes(b.stop_reason) ? b.stop_reason : null;
  if (b.follow_up !== undefined) n.follow_up = isIsoDate(b.follow_up) ? b.follow_up : null;
  if (b.notes !== undefined) n.notes = str(b.notes, 2000);
  if (b.opted_out !== undefined) n.opted_out = b.opted_out ? 1 : 0;
  if (b.branch_id !== undefined) n.branch_id = db.prepare('SELECT id FROM branches WHERE id = ?').get(Number(b.branch_id))?.id || null;
  if (b.booking_status !== undefined) { if (!BOOKING_STATUSES.includes(b.booking_status)) return res.status(400).json({ error: 'Status booking tidak valid' }); n.booking_status = b.booking_status; }
  if (b.booking_date !== undefined) n.booking_date = isIsoDate(b.booking_date) ? b.booking_date : null;
  if (b.treatment_status !== undefined) { if (!TREATMENT_STATUSES.includes(b.treatment_status)) return res.status(400).json({ error: 'Status treatment tidak valid' }); n.treatment_status = b.treatment_status; }
  if (b.treatment_type !== undefined) n.treatment_type = str(b.treatment_type, 80);
  if (b.treatment_date !== undefined) n.treatment_date = isIsoDate(b.treatment_date) ? b.treatment_date : null;
  if (b.therapist !== undefined) n.therapist = str(b.therapist, 80);
  if (n.treatment_status === 'Sudah' && !n.treatment_date) return res.status(400).json({ error: 'Isi tanggal treatment dulu' });
  let tempChange = null;
  if (b.temp !== undefined) {
    if (b.temp !== 'auto' && !TEMPS[b.temp]) return res.status(400).json({ error: 'Suhu lead tidak valid' });
    tempChange = b.temp;
  }

  // Booking dan treatment ikut menaikkan tahap funnel.
  if (['Terjadwal', 'Datang'].includes(n.booking_status)) n.stage = Math.max(n.stage, n.booking_status === 'Datang' ? 5 : 4);
  if (n.treatment_status === 'Sudah') n.stage = 5;
  if (['Terjadwal', 'Datang'].includes(n.booking_status) && !c.booking_at) n.booking_at = now();
  else n.booking_at = c.booking_at;
  // Booking baru dianggap terkonfirmasi saat CS mengunci jadwal (status Terjadwal/Datang).
  const confirmNow = ['Terjadwal', 'Datang'].includes(n.booking_status) && !['Terjadwal', 'Datang'].includes(c.booking_status);

  db.prepare(`UPDATE contacts SET name=?, source=?, ad_code=?, stage=?, status=?, stop_reason=?, follow_up=?, notes=?, opted_out=?,
              branch_id=?, booking_status=?, booking_date=?, booking_at=?, treatment_status=?, treatment_type=?, treatment_date=?, therapist=?
              WHERE chat_id=?`)
    .run(n.name, n.source, n.ad_code, n.stage, n.status, n.stop_reason, n.follow_up, n.notes, n.opted_out,
      n.branch_id, n.booking_status, n.booking_date, n.booking_at, n.treatment_status, n.treatment_type, n.treatment_date, n.therapist, c.chat_id);

  if (confirmNow) {
    db.prepare('UPDATE contacts SET booking_confirmed_at = COALESCE(booking_confirmed_at, ?) WHERE chat_id = ?').run(now(), c.chat_id);
    if (c.booking_request) {
      try { const br = JSON.parse(c.booking_request); br.status = 'confirmed'; br.confirmed_by = req.user; db.prepare('UPDATE contacts SET booking_request = ? WHERE chat_id = ?').run(JSON.stringify(br), c.chat_id); } catch {}
    }
    audit(req.user, 'booking_confirmed', c.chat_id, n.booking_date || null);
  }
  const changed = {};
  for (const k of [...EDITABLE, 'stage']) if (String(c[k] ?? '') !== String(n[k] ?? '')) changed[k] = [c[k], n[k]];
  if (changed.status) audit(req.user, 'ticket_status', c.chat_id, n.status, { from: c.status });
  if (Object.keys(changed).length) audit(req.user, 'contact_update', c.chat_id, Object.keys(changed).join(','), changed);
  if (n.status !== 'Aktif') {
    db.prepare(`UPDATE reminders SET status = 'cancelled', note = ?, done_at = ? WHERE chat_id = ? AND status = 'pending' AND type = 'no_reply'`)
      .run(`Tiket ${n.status.toLowerCase()}`, now(), c.chat_id);
  }
  schedulePostTreatment({ ...n, chat_id: c.chat_id }, req.user);
  if (tempChange === 'auto') db.prepare('UPDATE contacts SET temp_manual = 0 WHERE chat_id = ?').run(c.chat_id);
  else if (tempChange) db.prepare('UPDATE contacts SET temp = ?, temp_manual = 1 WHERE chat_id = ?').run(tempChange, c.chat_id);
  recomputeTemp(c.chat_id);
  if (tempChange) audit(req.user, 'temp', c.chat_id, tempChange === 'auto' ? 'Otomatis' : TEMPS[tempChange], { from: c.temp, manual: c.temp_manual });
  broadcast({ type: 'chat', chatId: c.chat_id });
  broadcast({ type: 'reminder' });
  res.json({ contact: q.getContact.get(c.chat_id) });
});

app.put('/api/chats/:id/labels', need('edit_labels'), (req, res) => {
  const c = loadChat(req, res); if (!c) return;
  if (!requireManage(req, res, c)) return;
  const valid = new Set(db.prepare('SELECT id FROM labels').all().map((r) => r.id));
  const ids = [...new Set((req.body?.labelIds || []).map(Number))].filter((id) => valid.has(id));
  const before = q.labelIds.all(c.chat_id).map((r) => r.label_id);
  db.prepare('DELETE FROM contact_labels WHERE chat_id = ?').run(c.chat_id);
  const ins = db.prepare('INSERT INTO contact_labels (chat_id, label_id) VALUES (?, ?)');
  for (const id of ids) ins.run(c.chat_id, id);
  const names = (arr) => arr.map((id) => db.prepare('SELECT name FROM labels WHERE id = ?').get(id)?.name).filter(Boolean);
  audit(req.user, 'labels', c.chat_id, names(ids).join(', '), { before: names(before), after: names(ids) });
  syncChatLabels(c.chat_id);
  broadcast({ type: 'chat', chatId: c.chat_id });
  res.json({ labelIds: ids });
});

app.post('/api/chats/:id/send', need('reply'), async (req, res) => {
  const c = loadChat(req, res); if (!c) return;
  if (c.assigned_to !== req.user) return res.status(403).json({ error: c.assigned_to ? `Tiket ini dipegang ${c.assigned_to}` : 'Ambil tiket ini dulu' });
  const text = String(req.body?.text || '').trim();
  if (!text) return res.status(400).json({ error: 'Pesan kosong' });
  if (text.length > 4000) return res.status(400).json({ error: 'Pesan terlalu panjang' });
  const ch = c.channel || channelOf(c.chat_id);
  try {
    expectOwn(c.chat_id, text, 'inbox', req.user);
    const sent = await sendViaChannel(c, text, req.user);
    const ts = now();
    if (!sent.pending) {
      recordOutgoing(sent.id, c.chat_id, text, req.user, ts, 'inbox');
      if (sent.extRef) db.prepare('UPDATE messages SET ext_ref = ? WHERE id = ?').run(sent.extRef, sent.id);
    }
    afterOutgoing(c.chat_id, ts, req.user, 'inbox');
    bot.humanTookOver(c.chat_id, ts, 'inbox');
    audit(req.user, 'reply', c.chat_id, `${text.length} karakter`, { channel: ch, ...(req.body?.reminderId ? { reminder: Number(req.body.reminderId) } : {}) });
    broadcast({ type: 'chat', chatId: c.chat_id });
    res.json({ ok: true, pending: !!sent.pending });
  } catch (e) {
    console.error('Kirim gagal:', e.message);
    if (ch !== 'wa') channelState[ch].lastError = `Kirim: ${e.message}`;
    const msg = ch === 'wa' ? 'WhatsApp menolak pengiriman. Cek koneksi WA.' : `${CHANNELS[ch]}: ${e.message}`;
    res.status(ch === 'wa' ? 502 : 400).json({ error: msg });
  }
});

app.get('/api/media/:msgId', need('view_chats'), async (req, res) => {
  const m = q.getMsg.get(req.params.msgId);
  if (!m || !m.media_url) return res.sendStatus(404);
  // Media Instagram/Threads ada di CDN Meta dan bisa kedaluwarsa.
  if (channelOf(m.chat_id) !== 'wa') return /^https:\/\//.test(m.media_url) ? res.redirect(m.media_url) : res.sendStatus(404);
  try {
    const u = new URL(m.media_url, WAHA_URL);
    if (!u.pathname.startsWith('/api/files/')) return res.sendStatus(400);
    const r = await waha('GET', u.pathname, null, '*/*');
    if (!r.ok) return res.sendStatus(r.status);
    res.setHeader('Content-Type', r.headers.get('content-type') || m.media_type || 'application/octet-stream');
    res.send(Buffer.from(await r.arrayBuffer()));
  } catch { res.sendStatus(502); }
});

// ---------- Reminder ----------
app.get('/api/reminders', need('manage_reminders', 'supervise'), (req, res) => {
  const tab = req.query.tab || 'today';
  const t = now();
  const todayEnd = dayStart(isoDay(t)) + 86400000;
  const where = [];
  const params = [];
  if (tab === 'today') { where.push("r.status = 'pending' AND r.due_at < ?"); params.push(todayEnd); }
  if (tab === 'overdue') { where.push("r.status = 'pending' AND r.due_at < ?"); params.push(t); }
  if (tab === 'upcoming') { where.push("r.status = 'pending' AND r.due_at >= ?"); params.push(todayEnd); }
  if (tab === 'done') where.push("r.status IN ('done', 'cancelled', 'superseded')");
  const scopeAll = req.query.scope === 'all' && can(req, 'supervise');
  if (!scopeAll) { where.push('(r.assigned_to = ? OR (r.assigned_to IS NULL AND r.created_by = ?))'); params.push(req.user, req.user); }
  if (req.query.agent && scopeAll) { where.push('r.assigned_to = ?'); params.push(String(req.query.agent)); }
  if (REMINDER_TYPES[req.query.type]) { where.push('r.type = ?'); params.push(req.query.type); }
  if (Number(req.query.branch)) { where.push('c.branch_id = ?'); params.push(Number(req.query.branch)); }
  const term = (req.query.q || '').trim();
  if (term) { where.push('(c.name LIKE ? OR c.phone LIKE ? OR r.reason LIKE ?)'); params.push(`%${term}%`, `%${term}%`, `%${term}%`); }
  const rows = db.prepare(`SELECT r.*, c.name, c.phone, c.treatment_type, c.treatment_date, c.therapist, c.assigned_to AS owner,
      b.name AS branch_name
    FROM reminders r JOIN contacts c ON c.chat_id = r.chat_id LEFT JOIN branches b ON b.id = c.branch_id
    WHERE ${where.length ? where.join(' AND ') : '1 = 1'}
    ORDER BY ${tab === 'done' ? 'COALESCE(r.done_at, r.due_at) DESC' : 'r.due_at ASC'} LIMIT 300`).all(...params);
  const s = getSettings();
  const out = rows.map((r) => {
    const c = q.getContact.get(r.chat_id);
    const history = db.prepare(`SELECT type, step, status, outcome, note, done_by, done_at, due_at FROM reminders
                                WHERE chat_id = ? AND id != ? AND status = 'done' ORDER BY done_at DESC LIMIT 5`).all(r.chat_id, r.id);
    return { ...r, template: r.template_key ? renderTemplate(s[r.template_key], c) : null, history };
  });
  res.json({ reminders: out, serverNow: t });
});

app.post('/api/reminders', need('manage_reminders'), (req, res) => {
  const c = q.getContact.get(resolveAlias(String(req.body?.chatId || '')));
  if (!c) return res.status(404).json({ error: 'Kontak tidak ditemukan' });
  const type = ['manual', 'customer_request'].includes(req.body?.type) ? req.body.type : 'manual';
  const dueAt = Date.parse(req.body?.dueAt);
  const reason = String(req.body?.reason || '').trim().slice(0, 300);
  if (!Number.isFinite(dueAt)) return res.status(400).json({ error: 'Waktu reminder tidak valid' });
  if (!reason) return res.status(400).json({ error: 'Isi alasan reminder' });
  const id = createReminder({ chatId: c.chat_id, type, reason, dueAt, assignedTo: c.assigned_to || req.user, createdBy: req.user });
  broadcast({ type: 'reminder' });
  res.json({ id });
});

app.post('/api/reminders/:id/:action', need('manage_reminders', 'supervise'), (req, res) => {
  const r = db.prepare('SELECT * FROM reminders WHERE id = ?').get(Number(req.params.id));
  if (!r) return res.status(404).json({ error: 'Reminder tidak ditemukan' });
  if (r.assigned_to && r.assigned_to !== req.user && !can(req, 'supervise')) return res.status(403).json({ error: `Reminder ini milik ${r.assigned_to}` });
  if (r.status !== 'pending') return res.status(409).json({ error: 'Reminder ini sudah tidak aktif' });
  const t = now();
  const note = String(req.body?.note || '').trim().slice(0, 500) || null;
  switch (req.params.action) {
    case 'done': {
      const outcome = REMINDER_OUTCOMES.includes(req.body?.outcome) ? req.body.outcome : null;
      if (!outcome) return res.status(400).json({ error: 'Pilih hasil follow-up' });
      db.prepare("UPDATE reminders SET status = 'done', done_at = ?, done_by = ?, outcome = ?, note = ? WHERE id = ?").run(t, req.user, outcome, note, r.id);
      audit(req.user, 'reminder_done', r.chat_id, outcome, { id: r.id, note });
      break;
    }
    case 'snooze': {
      const mins = Number(req.body?.minutes);
      if (!(mins > 0 && mins <= 60 * 24 * 14)) return res.status(400).json({ error: 'Durasi tunda tidak valid' });
      const due = Math.max(t, r.due_at) + mins * 60000;
      db.prepare('UPDATE reminders SET due_at = ?, note = COALESCE(?, note) WHERE id = ?').run(due, note, r.id);
      audit(req.user, 'reminder_snooze', r.chat_id, `${mins} menit`, { id: r.id });
      break;
    }
    case 'reschedule': {
      const due = Date.parse(req.body?.dueAt);
      if (!Number.isFinite(due)) return res.status(400).json({ error: 'Waktu tidak valid' });
      db.prepare('UPDATE reminders SET due_at = ?, note = COALESCE(?, note) WHERE id = ?').run(due, note, r.id);
      audit(req.user, 'reminder_reschedule', r.chat_id, new Date(due).toISOString(), { id: r.id });
      break;
    }
    case 'cancel': {
      db.prepare("UPDATE reminders SET status = 'cancelled', done_at = ?, done_by = ?, note = ? WHERE id = ?").run(t, req.user, note || 'Dibatalkan CS', r.id);
      // Membatalkan reminder "belum membalas" menghentikan rantainya untuk percakapan ini.
      if (r.type === 'no_reply') db.prepare('UPDATE contacts SET no_reply_stopped = ? WHERE chat_id = ?').run(r.anchor_ts, r.chat_id);
      audit(req.user, 'reminder_cancel', r.chat_id, r.type, { id: r.id });
      break;
    }
    default: return res.status(404).json({ error: 'Aksi tidak dikenal' });
  }
  broadcast({ type: 'reminder' });
  res.json({ ok: true });
});

// ---------- Asal iklan ----------
app.get('/api/ad-thumb/:name', need('view_chats'), (req, res) => {
  const name = String(req.params.name);
  if (!/^[a-f0-9]{20}\.jpg$/.test(name)) return res.sendStatus(404);
  const f = path.join(DATA_DIR, 'ad-thumbs', name);
  if (!fs.existsSync(f)) return res.sendStatus(404);
  res.setHeader('Content-Type', 'image/jpeg'); res.setHeader('Cache-Control', 'private, max-age=86400');
  res.send(fs.readFileSync(f));
});
// Diagnosa: payload mentah terakhir dari chat ini (untuk mengecek format iklan dari WAHA).
app.get('/api/chats/:id/raw', need('manage_settings'), (req, res) => {
  const c = loadChat(req, res); if (!c) return;
  const ids = [c.chat_id, ...db.prepare('SELECT alias FROM chat_aliases WHERE chat_id = ?').all(c.chat_id).map((r) => r.alias)];
  const rows = db.prepare(`SELECT ts, kind, payload FROM raw_events WHERE chat_id IN (${ids.map(() => '?').join(',')}) ORDER BY id DESC LIMIT 10`).all(...ids);
  res.setHeader('Content-Disposition', `attachment; filename="diagnosa-${(c.phone || c.chat_id).replace(/\W/g, '')}.json"`);
  res.json(rows.map((r) => ({ at: new Date(r.ts).toISOString(), kind: r.kind, payload: JSON.parse(r.payload) })));
});

// ---------- Unduh Riwayat Obrolan ----------
app.get('/api/export/chats.xlsx', need('download_reports'), async (req, res) => {
  let f;
  try { f = exportFilters(req.query, req.u); } catch (e) { return res.status(400).json({ error: e.message }); }
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="riwayat-obrolan-${f.from}_${f.to}.xlsx"`);
  try {
    const r = await buildChatExport({ db, filters: f, user: req.u, stream: res, clinicName: getSettings().clinic_name });
    audit(req.user, 'export_chats', null, `${r.messages} pesan, ${r.conversations} percakapan`,
      { from: f.from, to: f.to, branch: f.branch, cs: f.cs, channel: f.channel, ad: f.ad, unmask: f.unmask });
  } catch (e) {
    console.error('Ekspor riwayat:', e.message);
    if (!res.headersSent) res.status(500).json({ error: 'Gagal membuat file' }); else res.end();
  }
});

// ---------- Sinkron ulang pesan dari histori WAHA ----------
// GOWS menyediakan GET /api/{session}/chats/all/messages dengan filter waktu. Yang bisa dipulihkan
// hanyalah pesan yang ada di penyimpanan sesi WAHA saat ini (sejak nomor ditautkan / histori yang
// dikirim WhatsApp ke perangkat tertaut). Setelah scan QR ulang, histori sebelum penautan bisa tidak ada.
const RESYNC_MAX_HOURS = Number(process.env.RESYNC_MAX_HOURS || 168);
let resyncRunning = false;
async function waResync(hours, by = null) {
  if (resyncRunning) return { running: true };
  resyncRunning = true;
  const h = Math.min(RESYNC_MAX_HOURS, Math.max(1, Number(hours) || 24));
  const since = Math.floor((now() - h * 3600000) / 1000);
  const out = { hours: h, fetched: 0, inserted: 0, duplicates: 0, skipped: 0, oldest: null, newest: null, supported: true, error: null };
  try {
    const LIMIT = 200;
    for (let offset = 0; offset < 5000; offset += LIMIT) {
      const r = await waha('GET', `/api/${WAHA_SESSION}/chats/all/messages?limit=${LIMIT}&offset=${offset}&downloadMedia=false&filter.timestamp.gte=${since}`);
      if (r.status === 404 || r.status === 501) { out.supported = false; break; }
      if (!r.ok) throw new Error(`WAHA ${r.status}`);
      const list = await r.json();
      if (!Array.isArray(list) || !list.length) break;
      for (const m of list) {
        out.fetched++;
        const t = toMs(m.timestamp);
        out.oldest = out.oldest ? Math.min(out.oldest, t) : t;
        out.newest = out.newest ? Math.max(out.newest, t) : t;
        const chat = m.fromMe ? m.to : m.from;
        if (!isPrivateChat(chat)) { out.skipped++; continue; }
        const res2 = await saveIncomingEvent({ payload: m }, { history: true });
        if (res2?.inserted) out.inserted++; else if (res2?.dup) out.duplicates++; else out.skipped++;
      }
      if (list.length < LIMIT) break;
    }
  } catch (e) { out.error = e.message; }
  finally { resyncRunning = false; }
  audit(by, 'wa_resync', null, `${out.inserted} pesan baru dari ${out.fetched}`, out);
  if (out.inserted) { broadcast({ type: 'resync', inserted: out.inserted }); mobileNotify('agents', { type: 'lead', chatId: '', channel: 'wa', name: 'Pesan terlewat dipulihkan', text: `${out.inserted} pesan dimuat dari WhatsApp`, ts: now() }); }
  return out;
}
app.post('/api/wa/resync', need('manage_settings'), async (req, res) => res.json(await waResync(req.body?.hours, req.user)));

// ---------- Bot & asisten malam ----------
const BOT_KEYS = ['bot_faq_on', 'bot_night_on', 'bot_hours', 'bot_ai_provider', 'bot_ai_model_openai', 'bot_ai_model_anthropic', 'bot_debounce_sec', 'bot_max_msgs', 'bot_pricelist_text', 'bot_pricelist_url'];
function botView() {
  const s = rawSettings();
  const keyInfo = (p) => {
    const env = p === 'openai' ? process.env.OPENAI_API_KEY : process.env.ANTHROPIC_API_KEY;
    if (env) return { set: true, fromEnv: true, last4: env.slice(-4) };
    const l4 = secretBox.last4(s[`bot_ai_key_${p}`]);
    return { set: !!l4, fromEnv: false, last4: l4 };
  };
  const nx = bot.nextOpen();
  return {
    settings: Object.fromEntries(BOT_KEYS.map((k) => [k, s[k]])),
    keys: { openai: keyInfo('openai'), anthropic: keyInfo('anthropic') },
    now: { mode: bot.modeAt(), open: bot.isOpen(), nextOpen: nx.text },
    aiReady: !!bot.aiConfig(),
    catalog: db.prepare('SELECT * FROM bot_catalog ORDER BY active DESC, kind DESC, name').all(),
    faq: db.prepare('SELECT * FROM bot_faq ORDER BY id').all(),
    branches: db.prepare('SELECT id, name, address, maps_url, hours_note FROM branches ORDER BY name').all(),
    stats: db.prepare(`SELECT status, COUNT(*) AS n FROM bot_jobs WHERE created_at > ? GROUP BY status`).all(now() - 7 * 86400000),
    handoffs7d: db.prepare("SELECT COUNT(*) AS n FROM events WHERE type = 'bot_handoff' AND ts > ?").get(now() - 7 * 86400000).n,
  };
}
// Meta Ads: token, status, uji, segarkan
function metaAdsView() {
  const src = metaAdsSource();
  const stats = db.prepare('SELECT COUNT(*) AS ads, SUM(error IS NOT NULL) AS errors, MAX(fetched_at) AS last FROM meta_ads').get();
  const lastErr = db.prepare('SELECT ad_id, error, fetched_at FROM meta_ads WHERE error IS NOT NULL ORDER BY fetched_at DESC LIMIT 1').get() || null;
  const recent = db.prepare(`SELECT m.ad_id, m.campaign, m.adset, m.ad_name, m.status, m.thumb, m.error,
      (SELECT COUNT(*) FROM contacts c WHERE c.ad_id = m.ad_id) AS chats FROM meta_ads m ORDER BY m.fetched_at DESC LIMIT 20`).all();
  const unresolved = db.prepare(`SELECT COUNT(DISTINCT ad_id) AS n FROM contacts WHERE ad_id IS NOT NULL AND ad_id NOT IN (SELECT ad_id FROM meta_ads WHERE error IS NULL)`).get().n;
  return { source: src, last4: src === 'env' ? (process.env.META_ADS_TOKEN || '').slice(-4) : secretBox.last4(rawSettings().meta_ads_token || ''),
    stats: { ads: stats.ads || 0, errors: stats.errors || 0, last: stats.last || null }, lastError: lastErr, unresolved, recent };
}
app.get('/api/meta-ads', need('manage_settings'), (req, res) => res.json(metaAdsView()));
app.put('/api/meta-ads', need('manage_settings'), (req, res) => {
  const t = String(req.body?.token ?? '').trim();
  if (t && !/^[A-Za-z0-9_\-|.]{20,600}$/.test(t)) return res.status(400).json({ error: 'Format token tidak dikenali' });
  setSetting('meta_ads_token', t ? secretBox.seal(t) : '');
  audit(req.user, 'meta_ads_token', null, t ? 'Token Meta Ads diganti' : 'Token Meta Ads dihapus');
  res.json(metaAdsView());
});
app.post('/api/meta-ads/test', need('manage_settings'), async (req, res) => {
  if (!metaAdsToken()) return res.status(400).json({ error: 'Token Meta Ads belum diisi' });
  try {
    const me = await graphGet('me?fields=id,name');
    let ad = null;
    const adId = String(req.body?.adId || '').trim() || db.prepare('SELECT ad_id FROM contacts WHERE ad_id IS NOT NULL ORDER BY ad_at DESC LIMIT 1').get()?.ad_id;
    if (adId) ad = await fetchMetaAd(adId, { force: true });
    res.json({ ok: true, me: { id: me.id, name: me.name }, ad });
  } catch (e) { res.status(502).json({ error: `Ditolak Meta: ${e.message}` }); }
});
app.post('/api/meta-ads/refresh', need('manage_settings'), async (req, res) => {
  if (!metaAdsToken()) return res.status(400).json({ error: 'Token Meta Ads belum diisi' });
  const ids = db.prepare('SELECT DISTINCT ad_id FROM contacts WHERE ad_id IS NOT NULL AND ad_at > ? ORDER BY ad_at DESC LIMIT 100').all(now() - 90 * 86400000).map((r) => r.ad_id);
  let ok = 0, fail = 0;
  for (const id of ids) { const r = await fetchMetaAd(id, { force: true }); if (r && !r.error) ok++; else fail++; }
  audit(req.user, 'meta_ads_refresh', null, `${ok} iklan diperbarui, ${fail} gagal`);
  res.json({ ok, fail, ...metaAdsView() });
});

// Balasan otomatis WhatsApp Business / Meta
app.get('/api/auto-replies', need('manage_settings'), (req, res) => {
  const stats = db.prepare("SELECT COUNT(*) AS n, COUNT(DISTINCT chat_id) AS chats FROM messages WHERE source = 'auto' AND ts > ?").get(now() - 30 * 86400000);
  const raw = db.prepare("SELECT COUNT(*) AS n FROM raw_events WHERE kind IN ('auto', 'direct_fast')").get().n;
  res.json({ items: autoReplyList(), candidates: autoReplyCandidates(), stats30d: stats, samples: raw });
});
app.put('/api/auto-replies', need('manage_settings'), (req, res) => {
  const items = (Array.isArray(req.body?.items) ? req.body.items : []).slice(0, 30)
    .map((x) => ({ text: String(x?.text || '').trim().slice(0, 2000), campaign: String(x?.campaign || '').trim().slice(0, 200) || null }))
    .filter((x) => x.text.length >= 5);
  setSetting('auto_replies', JSON.stringify(items));
  const r = reclassifyAutoReplies();
  audit(req.user, 'auto_replies', null, `${items.length} teks; ${r.messages} pesan di ${r.contacts} chat ditandai balasan otomatis`);
  if (r.messages) broadcast({ type: 'chat' });
  res.json({ ok: true, items, reclassified: r });
});

app.get('/api/bot', need('manage_settings'), (req, res) => res.json(botView()));
app.put('/api/bot', need('manage_settings'), (req, res) => {
  const b = req.body || {}, changed = [];
  const set = (k, v) => { setSetting(k, v); changed.push(k); };
  if (b.bot_faq_on !== undefined) set('bot_faq_on', b.bot_faq_on ? '1' : '0');
  if (b.bot_night_on !== undefined) set('bot_night_on', b.bot_night_on ? '1' : '0');
  if (b.bot_hours !== undefined) {
    const h = {};
    for (let d = 0; d < 7; d++) {
      const v = String(b.bot_hours?.[d] ?? '').trim().replace(/\./g, ':');
      if (v && !/^\d{1,2}:\d{2}\s*-\s*\d{1,2}:\d{2}$/.test(v)) return res.status(400).json({ error: `Format jam hari ke-${d} salah. Contoh 09:00-21:00, kosong = tutup` });
      h[d] = v;
    }
    set('bot_hours', JSON.stringify(h));
  }
  if (b.bot_ai_provider !== undefined) set('bot_ai_provider', ['openai', 'anthropic'].includes(b.bot_ai_provider) ? b.bot_ai_provider : 'none');
  for (const k of ['bot_ai_model_openai', 'bot_ai_model_anthropic']) if (b[k] !== undefined) set(k, String(b[k]).trim().slice(0, 80) || BOT_DEFAULTS[k]);
  if (b.bot_debounce_sec !== undefined) set('bot_debounce_sec', Math.min(60, Math.max(2, Number(b.bot_debounce_sec) || 6)));
  if (b.bot_max_msgs !== undefined) set('bot_max_msgs', Math.min(50, Math.max(2, Number(b.bot_max_msgs) || 12)));
  if (b.bot_pricelist_text !== undefined) set('bot_pricelist_text', String(b.bot_pricelist_text).slice(0, 3000));
  if (b.bot_pricelist_url !== undefined) {
    const u = String(b.bot_pricelist_url).trim();
    if (u && !/^https:\/\//.test(u)) return res.status(400).json({ error: 'Link pricelist harus https://' });
    set('bot_pricelist_url', u);
  }
  // API key: hanya ditulis, tidak pernah dikirim balik ke browser.
  for (const p of ['openai', 'anthropic']) {
    const v = b[`key_${p}`];
    if (v === undefined) continue;
    if (v === '') { set(`bot_ai_key_${p}`, ''); continue; }
    if (String(v).length < 20) return res.status(400).json({ error: 'API key terlalu pendek' });
    set(`bot_ai_key_${p}`, secretBox.seal(String(v).trim()));
  }
  audit(req.user, 'bot_settings', null, changed.map((k) => k.replace(/^bot_/, '')).join(', '));
  broadcast({ type: 'bot' });
  res.json(botView());
});
app.post('/api/bot/test-ai', need('manage_settings'), async (req, res) => {
  try { res.json({ ok: true, ...(await bot.testAI()) }); } catch (e) { res.status(400).json({ error: e.message }); }
});
app.post('/api/bot/preview', need('manage_settings'), (req, res) => res.json(bot.preview(req.body?.text, req.body?.adId)));
const intOrNull = (v) => (v === '' || v === null || v === undefined || Number.isNaN(Number(v)) ? null : Math.round(Number(v)));
function catalogRow(b) {
  const name = String(b.name || '').trim().slice(0, 120);
  if (!name) throw new Error('Nama layanan/promo wajib diisi');
  return [b.kind === 'promo' ? 'promo' : 'service', name, intOrNull(b.price), String(b.price_note || '').slice(0, 120) || null,
    String(b.package || '').slice(0, 600) || null, intOrNull(b.branch_id), String(b.terms || '').slice(0, 600) || null,
    String(b.ad_ids || '').replace(/[^\d,\s]/g, '').slice(0, 400) || null, String(b.keywords || '').slice(0, 300) || null, b.active === false || b.active === 0 ? 0 : 1, now()];
}
app.post('/api/bot/catalog', need('manage_settings'), (req, res) => {
  try {
    const r = db.prepare('INSERT INTO bot_catalog (kind, name, price, price_note, package, branch_id, terms, ad_ids, keywords, active, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(...catalogRow(req.body || {}));
    audit(req.user, 'bot_catalog', null, `Tambah: ${req.body.name}`);
    res.json({ ok: true, id: Number(r.lastInsertRowid) });
  } catch (e) { res.status(400).json({ error: e.message }); }
});
app.put('/api/bot/catalog/:id', need('manage_settings'), (req, res) => {
  try {
    const r = db.prepare('UPDATE bot_catalog SET kind=?, name=?, price=?, price_note=?, package=?, branch_id=?, terms=?, ad_ids=?, keywords=?, active=?, updated_at=? WHERE id = ?').run(...catalogRow(req.body || {}), Number(req.params.id));
    if (!r.changes) return res.status(404).json({ error: 'Tidak ditemukan' });
    audit(req.user, 'bot_catalog', null, `Ubah: ${req.body.name}`);
    res.json({ ok: true });
  } catch (e) { res.status(400).json({ error: e.message }); }
});
app.delete('/api/bot/catalog/:id', need('manage_settings'), (req, res) => {
  const r = db.prepare('SELECT name FROM bot_catalog WHERE id = ?').get(Number(req.params.id));
  db.prepare('DELETE FROM bot_catalog WHERE id = ?').run(Number(req.params.id));
  if (r) audit(req.user, 'bot_catalog', null, `Hapus: ${r.name}`);
  res.json({ ok: true });
});
app.post('/api/bot/faq', need('manage_settings'), (req, res) => {
  const qn = String(req.body?.question || '').trim().slice(0, 200), an = String(req.body?.answer || '').trim().slice(0, 1500);
  if (!qn || !an) return res.status(400).json({ error: 'Pertanyaan dan jawaban wajib diisi' });
  const r = db.prepare('INSERT INTO bot_faq (question, keywords, answer, active, updated_at) VALUES (?, ?, ?, 1, ?)').run(qn, String(req.body?.keywords || '').slice(0, 300) || null, an, now());
  audit(req.user, 'bot_faq', null, `Tambah: ${qn}`);
  res.json({ ok: true, id: Number(r.lastInsertRowid) });
});
app.put('/api/bot/faq/:id', need('manage_settings'), (req, res) => {
  const qn = String(req.body?.question || '').trim().slice(0, 200), an = String(req.body?.answer || '').trim().slice(0, 1500);
  if (!qn || !an) return res.status(400).json({ error: 'Pertanyaan dan jawaban wajib diisi' });
  db.prepare('UPDATE bot_faq SET question = ?, keywords = ?, answer = ?, active = ?, updated_at = ? WHERE id = ?').run(qn, String(req.body?.keywords || '').slice(0, 300) || null, an, req.body?.active === false ? 0 : 1, now(), Number(req.params.id));
  audit(req.user, 'bot_faq', null, `Ubah: ${qn}`);
  res.json({ ok: true });
});
app.delete('/api/bot/faq/:id', need('manage_settings'), (req, res) => {
  db.prepare('DELETE FROM bot_faq WHERE id = ?').run(Number(req.params.id));
  audit(req.user, 'bot_faq', null, `Hapus #${req.params.id}`);
  res.json({ ok: true });
});
app.put('/api/branches/:id/info', need('manage_settings'), (req, res) => {
  const maps = String(req.body?.maps_url || '').trim();
  if (maps && !/^https:\/\//.test(maps)) return res.status(400).json({ error: 'Link Maps harus https://' });
  const r = db.prepare('UPDATE branches SET address = ?, maps_url = ?, hours_note = ? WHERE id = ?')
    .run(String(req.body?.address || '').trim().slice(0, 300) || null, maps || null, String(req.body?.hours_note || '').trim().slice(0, 120) || null, Number(req.params.id));
  if (!r.changes) return res.status(404).json({ error: 'Cabang tidak ditemukan' });
  audit(req.user, 'branch_info', null, `#${req.params.id}`);
  res.json({ ok: true });
});
// Antrean pengalihan dari bot yang belum ditangani (untuk banner CS).
app.get('/api/bot/handoffs', need('view_chats'), (req, res) => {
  res.json(db.prepare(`SELECT chat_id, name, phone, handoff_at, handoff_reason, assigned_to FROM contacts
                       WHERE bot_state = 'handoff' AND status = 'Aktif' ORDER BY handoff_at DESC LIMIT 50`).all());
});

// ---------- Pembagian chat otomatis ----------
app.post('/api/me/duty', need('reply'), (req, res) => {
  const on = req.body?.onDuty ? 1 : 0;
  db.prepare('UPDATE users SET on_duty = ? WHERE id = ?').run(on, req.u.id);
  audit(req.user, 'duty', null, on ? 'Siap' : 'Istirahat');
  broadcast({ type: 'assign' });
  if (on) setTimeout(() => { try { autoAssignJob(); } catch {} }, 200);
  res.json({ ok: true, onDuty: on });
});
app.get('/api/assign', need('manage_settings', 'supervise'), (req, res) => {
  const st = getSettings();
  res.json({
    enabled: st.auto_assign, mode: st.auto_assign_mode, max: st.auto_assign_max, onlineOnly: st.auto_assign_online,
    agents: assignRoster().map(({ id, name, auto_assign, on_duty, online, load, last_auto_at }) => ({ id, name, autoAssign: auto_assign, onDuty: on_duty, online, load, lastAutoAt: last_auto_at })),
    waiting: db.prepare(`SELECT COUNT(*) AS n FROM contacts WHERE assigned_to IS NULL AND status = 'Aktif' AND last_in_at > COALESCE(last_out_at, 0) AND last_in_at > ?`).get(now() - 3 * 86400000).n,
  });
});
app.put('/api/assign', need('manage_settings'), (req, res) => {
  const b = req.body || {}, changed = {};
  if (b.enabled !== undefined) { setSetting('auto_assign', b.enabled ? '1' : '0'); changed.aktif = !!b.enabled; }
  if (b.mode !== undefined) { const m = b.mode === 'rr' ? 'rr' : 'load'; setSetting('auto_assign_mode', m); changed.mode = m; }
  if (b.max !== undefined) { const v = Math.max(0, Math.min(500, Math.floor(Number(b.max) || 0))); setSetting('auto_assign_max', v); changed.batas = v; }
  if (b.onlineOnly !== undefined) { setSetting('auto_assign_online', b.onlineOnly ? '1' : '0'); changed.online = !!b.onlineOnly; }
  audit(req.user, 'assign_settings', null, Object.keys(changed).join(', '), changed);
  broadcast({ type: 'assign' });
  const n = autoAssignJob() || 0;
  res.json({ ok: true, assigned: n });
});
app.put('/api/assign/agents/:id', need('manage_settings', 'supervise'), (req, res) => {
  const u = db.prepare('SELECT * FROM users WHERE id = ? AND active = 1').get(Number(req.params.id));
  if (!u || !agentNames().includes(u.name)) return res.status(404).json({ error: 'CS tidak ditemukan' });
  const b = req.body || {}, changed = {};
  if (b.autoAssign !== undefined) { db.prepare('UPDATE users SET auto_assign = ? WHERE id = ?').run(b.autoAssign ? 1 : 0, u.id); changed.ikut = !!b.autoAssign; }
  if (b.onDuty !== undefined) { db.prepare('UPDATE users SET on_duty = ? WHERE id = ?').run(b.onDuty ? 1 : 0, u.id); changed.siap = !!b.onDuty; }
  audit(req.user, 'assign_settings', null, u.name, changed);
  broadcast({ type: 'assign' });
  autoAssignJob();
  res.json({ ok: true });
});

// ---------- Pengguna & role ----------
app.get('/api/users', need('manage_users'), (req, res) => {
  res.json({
    users: db.prepare(`SELECT u.id, u.name, u.role_id, u.branch_id, u.active, u.created_at, r.name AS role_name, b.name AS branch_name
                       FROM users u JOIN roles r ON r.id = u.role_id LEFT JOIN branches b ON b.id = u.branch_id ORDER BY u.active DESC, u.name`).all(),
    roles: db.prepare('SELECT r.*, (SELECT COUNT(*) FROM users u WHERE u.role_id = r.id AND u.active = 1) AS user_count FROM roles r ORDER BY r.id').all()
      .map((r) => ({ ...r, perms: JSON.parse(r.perms) })),
  });
});
const isSuper = (req) => req.u.locked === 1;
function roleById(id) { return db.prepare('SELECT * FROM roles WHERE id = ?').get(Number(id)); }

app.post('/api/users', need('manage_users'), (req, res) => {
  const name = String(req.body?.name || '').trim();
  const pass = String(req.body?.password || '');
  const role = roleById(req.body?.roleId);
  if (!/^[\p{L}\p{N} ._-]{2,40}$/u.test(name)) return res.status(400).json({ error: 'Nama 2–40 karakter, tanpa simbol khusus' });
  if (pass.length < 6) return res.status(400).json({ error: 'Password minimal 6 karakter' });
  if (!role) return res.status(400).json({ error: 'Role tidak valid' });
  if (role.locked && !isSuper(req)) return res.status(403).json({ error: 'Hanya Super Admin yang bisa membuat Super Admin' });
  const existing = db.prepare('SELECT id, active FROM users WHERE name = ?').get(name);
  if (existing?.active) return res.status(409).json({ error: 'Nama sudah dipakai' });
  const branch = Number(req.body?.branchId) || null;
  if (existing) db.prepare('UPDATE users SET password_hash = ?, role_id = ?, branch_id = ?, active = 1 WHERE id = ?').run(hashPassword(pass), role.id, branch, existing.id);
  else db.prepare('INSERT INTO users (name, password_hash, role_id, branch_id, created_at) VALUES (?, ?, ?, ?, ?)').run(name, hashPassword(pass), role.id, branch, now());
  db.prepare('UPDATE users SET auto_assign = ? WHERE name = ?').run(JSON.parse(role.perms).includes('supervise') ? 0 : 1, name);
  audit(req.user, 'user_create', null, name, { role: role.name });
  res.json({ ok: true });
});
app.put('/api/users/:id', need('manage_users'), (req, res) => {
  const u = db.prepare('SELECT u.*, r.locked FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = ?').get(Number(req.params.id));
  if (!u) return res.status(404).json({ error: 'Pengguna tidak ditemukan' });
  if (u.locked && !isSuper(req)) return res.status(403).json({ error: 'Hanya Super Admin yang bisa mengubah Super Admin' });
  const role = req.body?.roleId !== undefined ? roleById(req.body.roleId) : roleById(u.role_id);
  if (!role) return res.status(400).json({ error: 'Role tidak valid' });
  if (role.locked && !isSuper(req)) return res.status(403).json({ error: 'Hanya Super Admin yang bisa memberi role Super Admin' });
  if (u.locked && !role.locked && db.prepare('SELECT COUNT(*) AS n FROM users u JOIN roles r ON r.id = u.role_id WHERE r.locked = 1 AND u.active = 1').get().n <= 1) {
    return res.status(400).json({ error: 'Harus ada minimal satu Super Admin aktif' });
  }
  const changes = {};
  if (role.id !== u.role_id) changes.role = role.name;
  db.prepare('UPDATE users SET role_id = ?, branch_id = ? WHERE id = ?').run(role.id, req.body?.branchId !== undefined ? (Number(req.body.branchId) || null) : u.branch_id, u.id);
  if (req.body?.password) {
    if (String(req.body.password).length < 6) return res.status(400).json({ error: 'Password minimal 6 karakter' });
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(req.body.password), u.id);
    changes.password = 'diganti';
  }
  audit(req.user, 'user_update', null, u.name, changes);
  res.json({ ok: true });
});
app.delete('/api/users/:id', need('manage_users'), (req, res) => {
  const u = db.prepare('SELECT u.*, r.locked FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = ?').get(Number(req.params.id));
  if (!u) return res.status(404).json({ error: 'Pengguna tidak ditemukan' });
  if (u.id === req.u.id) return res.status(400).json({ error: 'Tidak bisa menghapus akun sendiri' });
  if (u.locked && !isSuper(req)) return res.status(403).json({ error: 'Hanya Super Admin yang bisa menghapus Super Admin' });
  if (u.locked && db.prepare('SELECT COUNT(*) AS n FROM users u JOIN roles r ON r.id = u.role_id WHERE r.locked = 1 AND u.active = 1').get().n <= 1) {
    return res.status(400).json({ error: 'Harus ada minimal satu Super Admin aktif' });
  }
  // Dinonaktifkan, bukan dihapus permanen, supaya riwayat tiket dan KPI tetap utuh.
  db.prepare('UPDATE users SET active = 0 WHERE id = ?').run(u.id);
  db.prepare('DELETE FROM devices WHERE user_id = ?').run(u.id);
  closeMobileStreams(u.id);
  db.prepare('UPDATE contacts SET assigned_to = NULL, assigned_at = NULL WHERE assigned_to = ?').run(u.name);
  db.prepare("UPDATE reminders SET assigned_to = NULL WHERE assigned_to = ? AND status = 'pending'").run(u.name);
  audit(req.user, 'user_delete', null, u.name);
  broadcast({ type: 'chat' });
  res.json({ ok: true });
});

app.post('/api/roles', need('manage_users'), (req, res) => {
  const name = String(req.body?.name || '').trim().slice(0, 40);
  const perms = (req.body?.perms || []).filter((p) => PERMS[p]);
  if (!name) return res.status(400).json({ error: 'Nama role wajib diisi' });
  try { db.prepare('INSERT INTO roles (name, perms) VALUES (?, ?)').run(name, JSON.stringify(perms)); }
  catch { return res.status(409).json({ error: 'Nama role sudah ada' }); }
  audit(req.user, 'role_create', null, name, { perms });
  res.json({ ok: true });
});
app.put('/api/roles/:id', need('manage_users'), (req, res) => {
  const r = roleById(req.params.id);
  if (!r) return res.status(404).json({ error: 'Role tidak ditemukan' });
  if (r.locked) return res.status(403).json({ error: 'Role Super Admin tidak bisa diubah' });
  const name = String(req.body?.name ?? r.name).trim().slice(0, 40);
  const perms = (req.body?.perms ?? JSON.parse(r.perms)).filter((p) => PERMS[p]);
  if (r.id === req.u.role_id && !perms.includes('manage_users')) return res.status(400).json({ error: 'Anda akan kehilangan akses ke halaman ini. Ubah dari akun lain.' });
  try { db.prepare('UPDATE roles SET name = ?, perms = ? WHERE id = ?').run(name, JSON.stringify(perms), r.id); }
  catch { return res.status(409).json({ error: 'Nama role sudah ada' }); }
  audit(req.user, 'role_update', null, name, { before: JSON.parse(r.perms), after: perms });
  res.json({ ok: true });
});
app.delete('/api/roles/:id', need('manage_users'), (req, res) => {
  const r = roleById(req.params.id);
  if (!r) return res.status(404).json({ error: 'Role tidak ditemukan' });
  if (r.locked) return res.status(403).json({ error: 'Role Super Admin tidak bisa dihapus' });
  if (db.prepare('SELECT COUNT(*) AS n FROM users WHERE role_id = ? AND active = 1').get(r.id).n) return res.status(409).json({ error: 'Masih ada pengguna dengan role ini' });
  db.prepare('DELETE FROM roles WHERE id = ?').run(r.id);
  audit(req.user, 'role_delete', null, r.name);
  res.json({ ok: true });
});

// ---------- Cabang ----------
app.post('/api/branches', need('manage_settings'), (req, res) => {
  const name = String(req.body?.name || '').trim().slice(0, 60);
  if (!name) return res.status(400).json({ error: 'Nama cabang wajib diisi' });
  try { db.prepare('INSERT INTO branches (name) VALUES (?)').run(name); } catch { return res.status(409).json({ error: 'Cabang sudah ada' }); }
  audit(req.user, 'branch_create', null, name);
  res.json({ ok: true });
});
app.put('/api/branches/:id', need('manage_settings'), (req, res) => {
  const name = String(req.body?.name || '').trim().slice(0, 60);
  if (!name) return res.status(400).json({ error: 'Nama cabang wajib diisi' });
  try { db.prepare('UPDATE branches SET name = ? WHERE id = ?').run(name, Number(req.params.id)); } catch { return res.status(409).json({ error: 'Cabang sudah ada' }); }
  audit(req.user, 'branch_update', null, name);
  res.json({ ok: true });
});
app.delete('/api/branches/:id', need('manage_settings'), (req, res) => {
  const id = Number(req.params.id);
  const b = db.prepare('SELECT * FROM branches WHERE id = ?').get(id);
  if (!b) return res.status(404).json({ error: 'Cabang tidak ditemukan' });
  db.prepare('UPDATE contacts SET branch_id = NULL WHERE branch_id = ?').run(id);
  db.prepare('UPDATE users SET branch_id = NULL WHERE branch_id = ?').run(id);
  db.prepare('DELETE FROM branches WHERE id = ?').run(id);
  audit(req.user, 'branch_delete', null, b.name);
  res.json({ ok: true });
});

// ---------- Label ----------
app.get('/api/labels', (req, res) => res.json({ labels: db.prepare('SELECT * FROM labels ORDER BY name').all(), sync: labelSync }));
app.post('/api/labels', need('manage_settings'), async (req, res) => {
  const name = String(req.body?.name || '').trim().slice(0, 30);
  const color = LABEL_COLORS.includes(req.body?.color) ? req.body.color : 'gray';
  if (!name) return res.status(400).json({ error: 'Nama label wajib diisi' });
  let id;
  try { id = Number(db.prepare('INSERT INTO labels (name, color) VALUES (?, ?)').run(name, color).lastInsertRowid); }
  catch { return res.status(409).json({ error: 'Label dengan nama itu sudah ada' }); }
  audit(req.user, 'label_create', null, name);
  await waEnsureLabel(db.prepare('SELECT * FROM labels WHERE id = ?').get(id));
  res.json({ ok: true });
});
app.put('/api/labels/:id', need('manage_settings'), async (req, res) => {
  const l = db.prepare('SELECT * FROM labels WHERE id = ?').get(Number(req.params.id));
  if (!l) return res.status(404).json({ error: 'Label tidak ditemukan' });
  const name = String(req.body?.name ?? l.name).trim().slice(0, 30);
  const color = LABEL_COLORS.includes(req.body?.color) ? req.body.color : l.color;
  try { db.prepare('UPDATE labels SET name = ?, color = ? WHERE id = ?').run(name, color, l.id); }
  catch { return res.status(409).json({ error: 'Label dengan nama itu sudah ada' }); }
  audit(req.user, 'label_update', null, name, { from: l.name });
  await waEnsureLabel(db.prepare('SELECT * FROM labels WHERE id = ?').get(l.id));
  res.json({ ok: true });
});
app.delete('/api/labels/:id', need('manage_settings'), async (req, res) => {
  const l = db.prepare('SELECT * FROM labels WHERE id = ?').get(Number(req.params.id));
  if (!l) return res.status(404).json({ error: 'Label tidak ditemukan' });
  const chats = db.prepare('SELECT chat_id FROM contact_labels WHERE label_id = ?').all(l.id);
  db.prepare('DELETE FROM contact_labels WHERE label_id = ?').run(l.id);
  db.prepare('DELETE FROM labels WHERE id = ?').run(l.id);
  audit(req.user, 'label_delete', null, l.name);
  await waDeleteLabel(l.wa_label_id);
  for (const c of chats) syncChatLabels(c.chat_id);
  res.json({ ok: true });
});
// Sinkron ulang berjalan di latar (pelan, berjeda) dan memberi kabar lewat realtime saat selesai.
let labelSyncRunning = false;
app.post('/api/labels/sync', need('manage_settings'), (req, res) => {
  if (labelSyncRunning) return res.json({ running: true });
  labelSyncRunning = true;
  const ops = db.prepare('SELECT COUNT(*) AS n FROM labels').get().n
    + db.prepare("SELECT COUNT(DISTINCT cl.chat_id) AS n FROM contact_labels cl JOIN contacts c ON c.chat_id = cl.chat_id WHERE c.channel = 'wa'").get().n;
  const by = req.user;
  syncAllLabels().then((r) => {
    audit(by, 'label_sync', null, `${r.labels} label, ${r.chats} chat`);
    broadcast({ type: 'label_sync', ...r });
  }).catch(() => {}).finally(() => { labelSyncRunning = false; });
  res.json({ started: true, minutes: Math.max(1, Math.ceil((ops * LABEL_GAP_MS) / 60000)) });
});

// ---------- Balasan cepat ----------
app.get('/api/quick-replies', (req, res) => res.json(db.prepare('SELECT * FROM quick_replies ORDER BY title').all()));
app.post('/api/quick-replies', need('reply'), (req, res) => {
  const title = String(req.body?.title || '').trim().slice(0, 60);
  const body = String(req.body?.body || '').trim().slice(0, 2000);
  if (!title || !body) return res.status(400).json({ error: 'Judul dan isi wajib diisi' });
  db.prepare('INSERT INTO quick_replies (title, body) VALUES (?, ?)').run(title, body);
  res.json({ ok: true });
});
app.delete('/api/quick-replies/:id', need('reply'), (req, res) => {
  db.prepare('DELETE FROM quick_replies WHERE id = ?').run(Number(req.params.id));
  res.json({ ok: true });
});

// ---------- Pengaturan ----------
app.get('/api/settings', (req, res) => res.json(getSettings()));
app.put('/api/settings', need('manage_settings'), (req, res) => {
  const b = req.body || {};
  const changed = [];
  if (b.clinic_name !== undefined && String(b.clinic_name).trim()) { setSetting('clinic_name', String(b.clinic_name).trim().slice(0, 60)); changed.push('nama klinik'); }
  for (const [k, min, max] of [['sla_minutes', 1, 240], ['target_response_min', 1, 1440], ['target_booking_pct', 1, 100]]) {
    if (b[k] !== undefined) { const v = Number(b[k]); if (Number.isFinite(v) && v >= min && v <= max) { setSetting(k, v); changed.push(k); } }
  }
  for (const k of ['tpl_no_reply', 'tpl_h1', 'tpl_h7', 'tpl_h30']) {
    if (b[k] !== undefined && String(b[k]).trim()) { setSetting(k, String(b[k]).trim().slice(0, 1500)); changed.push(k); }
  }
  if (changed.length) audit(req.user, 'settings_update', null, changed.join(', '));
  res.json(getSettings());
});
app.post('/api/settings/logo', need('manage_settings'), (req, res) => {
  const m = String(req.body?.dataUrl || '').match(/^data:(image\/(png|jpeg|webp));base64,(.+)$/);
  if (!m) return res.status(400).json({ error: 'Pakai file PNG, JPG, atau WEBP' });
  const buf = Buffer.from(m[3], 'base64');
  if (buf.length > 500 * 1024) return res.status(400).json({ error: 'Ukuran logo maksimal 500 KB' });
  fs.writeFileSync(path.join(DATA_DIR, 'clinic-logo'), buf);
  fs.writeFileSync(path.join(DATA_DIR, 'clinic-logo.type'), m[1]);
  audit(req.user, 'settings_update', null, 'logo klinik');
  res.json({ ok: true });
});
app.delete('/api/settings/logo', need('manage_settings'), (req, res) => {
  for (const f of ['clinic-logo', 'clinic-logo.type']) fs.rmSync(path.join(DATA_DIR, f), { force: true });
  audit(req.user, 'settings_update', null, 'hapus logo klinik');
  res.json({ ok: true });
});

// ---------- Dashboard ----------
function rangeFromQuery(req) {
  const today = isoDay(now());
  const from = isIsoDate(req.query.from) ? req.query.from : today;
  const to = isIsoDate(req.query.to) ? req.query.to : today;
  return { from, to, start: dayStart(from), end: dayStart(to) + 86400000 };
}
const minutes = (ms) => (ms === null || ms === undefined ? null : Math.round((ms / 60000) * 10) / 10);

app.get('/api/dashboard', need('view_dashboard'), (req, res) => {
  const { from, to, start, end } = rangeFromQuery(req);
  const s = getSettings();
  const sla = s.sla_minutes * 60000;
  const t = now();
  const branch = Number(req.query.branch) || null;
  const bWhere = branch ? ' AND branch_id = ?' : '';
  const bP = branch ? [branch] : [];
  const inRange = `first_in_at >= ? AND first_in_at < ?${bWhere}`;
  const rp = [start, end, ...bP];
  const isBooked = "(booking_status IN ('Terjadwal', 'Datang') OR stage >= 4)";

  const o = db.prepare(`SELECT COUNT(*) AS inbound,
      COALESCE(SUM(first_reply_at IS NOT NULL), 0) AS replied,
      COALESCE(SUM(first_reply_at IS NULL), 0) AS not_replied,
      COALESCE(SUM((first_reply_at IS NOT NULL AND first_reply_at - first_in_at > ?) OR (first_reply_at IS NULL AND ? - first_in_at > ?)), 0) AS sla_breach,
      AVG(CASE WHEN first_reply_at IS NOT NULL THEN first_reply_at - first_in_at END) AS avg_resp,
      COALESCE(SUM(stage >= 2), 0) AS s2, COALESCE(SUM(stage >= 3), 0) AS s3,
      COALESCE(SUM(${isBooked}), 0) AS s4, COALESCE(SUM(stage >= 5), 0) AS s5,
      COALESCE(SUM(status = 'Berhenti'), 0) AS stopped
    FROM contacts WHERE ${inRange}`).get(sla, t, sla, ...rp);
  const todayStart = dayStart(isoDay(t));
  const remWhere = branch ? ' AND EXISTS (SELECT 1 FROM contacts c WHERE c.chat_id = r.chat_id AND c.branch_id = ?)' : '';
  const remToday = db.prepare(`SELECT COUNT(*) AS n FROM reminders r WHERE due_at >= ? AND due_at < ? AND status IN ('pending', 'done')${remWhere}`)
    .get(todayStart, todayStart + 86400000, ...bP).n;
  const remOverdue = db.prepare(`SELECT COUNT(*) AS n FROM reminders r WHERE status = 'pending' AND due_at < ?${remWhere}`).get(t, ...bP).n;
  const reached = db.prepare(`SELECT COUNT(DISTINCT chat_id) AS n FROM reminders r WHERE status = 'done' AND outcome = 'Berhasil dihubungi'
                              AND done_at >= ? AND done_at < ?${remWhere}`).get(start, end, ...bP).n;
  const bookedFromFollowUp = db.prepare(`SELECT COUNT(*) AS n FROM contacts c WHERE booking_at >= ? AND booking_at < ?${bWhere}
      AND EXISTS (SELECT 1 FROM reminders r WHERE r.chat_id = c.chat_id AND r.status = 'done' AND r.done_at <= c.booking_at)`).get(start, end, ...bP).n;
  const waitingOverSlaNow = db.prepare(`SELECT COUNT(*) AS n FROM contacts WHERE status = 'Aktif' AND last_in_at > COALESCE(last_out_at, 0)
                                        AND ? - last_in_at > ?${bWhere}`).get(t, sla, ...bP).n;
  const unassignedNow = db.prepare(`SELECT COUNT(*) AS n FROM contacts WHERE assigned_to IS NULL AND status = 'Aktif' AND first_in_at IS NOT NULL${bWhere}`).get(...bP).n;

  const perCs = agentNames().map((cs) => {
    const claimed = db.prepare(`SELECT COUNT(*) AS n FROM events WHERE ((type = 'claim' AND user = ?) OR (type = 'transfer' AND value = ?)) AND ts >= ? AND ts < ?`).get(cs, cs, start, end).n;
    const resp = db.prepare(`SELECT AVG(first_reply_at - first_in_at) AS v,
        COALESCE(SUM(first_reply_at - first_in_at > ?), 0) AS breach FROM contacts
        WHERE first_reply_by = ? AND first_reply_at >= ? AND first_reply_at < ?${bWhere}`).get(sla, cs, start, end, ...bP);
    const sent = db.prepare('SELECT COUNT(*) AS n FROM messages WHERE from_me = 1 AND sent_by = ? AND ts >= ? AND ts < ?').get(cs, start, end).n;
    const h = db.prepare(`SELECT COUNT(*) AS handled, COALESCE(SUM(${isBooked}), 0) AS booking, COALESCE(SUM(stage >= 5), 0) AS came
                          FROM contacts WHERE assigned_to = ? AND ${inRange}`).get(cs, ...rp);
    const rem = db.prepare(`SELECT COALESCE(SUM(status = 'done' AND done_at >= ? AND done_at < ?), 0) AS done,
        COALESCE(SUM(status = 'pending' AND due_at < ?), 0) AS overdue FROM reminders WHERE assigned_to = ?`).get(start, end, t, cs);
    const cur = db.prepare(`SELECT COALESCE(SUM(status = 'Aktif'), 0) AS active,
        COALESCE(SUM(status = 'Aktif' AND last_in_at > COALESCE(last_out_at, 0)), 0) AS waiting FROM contacts WHERE assigned_to = ?`).get(cs);
    return {
      cs, claimed, sent, handled: h.handled, booking: h.booking, came: h.came,
      bookingPct: h.handled ? Math.round((h.booking / h.handled) * 1000) / 10 : null,
      avgRespMin: minutes(resp.v), slaBreach: resp.breach, remDone: rem.done, remOverdue: rem.overdue,
      activeNow: cur.active, waitingNow: cur.waiting,
    };
  });
  const bySource = db.prepare(`SELECT COALESCE(source, 'Belum diisi') AS source, COUNT(*) AS inbound, COALESCE(SUM(${isBooked}), 0) AS booking
                               FROM contacts WHERE ${inRange} GROUP BY 1 ORDER BY inbound DESC`).all(...rp);
  const byBranch = db.prepare(`SELECT COALESCE(b.name, 'Belum diisi') AS branch, COUNT(*) AS inbound, COALESCE(SUM(${isBooked.replace(/(booking_status|stage)/g, 'c.$1')}), 0) AS booking
                               FROM contacts c LEFT JOIN branches b ON b.id = c.branch_id WHERE c.first_in_at >= ? AND c.first_in_at < ? GROUP BY 1 ORDER BY inbound DESC`).all(start, end);
  const byReason = db.prepare(`SELECT COALESCE(stop_reason, 'Belum diisi') AS reason, COUNT(*) AS n FROM contacts
                               WHERE status = 'Berhenti' AND ${inRange} GROUP BY 1 ORDER BY n DESC`).all(...rp);
  const byLabel = db.prepare(`SELECT l.name, l.color, COUNT(*) AS n FROM contact_labels cl JOIN labels l ON l.id = cl.label_id
                              JOIN contacts c ON c.chat_id = cl.chat_id WHERE c.first_in_at >= ? AND c.first_in_at < ?${branch ? ' AND c.branch_id = ?' : ''}
                              GROUP BY l.id ORDER BY n DESC`).all(start, end, ...bP);
  // Funnel suhu: suhu tertinggi yang pernah dicapai lead di periode ini, lalu booking dan datang.
  const tf = db.prepare(`SELECT COUNT(*) AS all_, COALESCE(SUM(temp_peak >= 2), 0) AS warm, COALESCE(SUM(temp_peak >= 3), 0) AS hot,
      COALESCE(SUM(${isBooked}), 0) AS booking, COALESCE(SUM(stage >= 5), 0) AS came FROM contacts WHERE ${inRange}`).get(...rp);
  const tn = db.prepare(`SELECT COALESCE(SUM(temp = 'cold'), 0) AS cold, COALESCE(SUM(temp = 'warm'), 0) AS warm, COALESCE(SUM(temp = 'hot'), 0) AS hot
      FROM contacts WHERE status = 'Aktif' AND NOT ${isBooked} AND ${inRange}`).get(...rp);
  const byChannel = db.prepare(`SELECT channel, COUNT(*) AS inbound, COALESCE(SUM(temp_peak >= 3), 0) AS hot, COALESCE(SUM(${isBooked}), 0) AS booking
      FROM contacts WHERE ${inRange} GROUP BY channel ORDER BY inbound DESC`).all(...rp).map((r) => ({ ...r, name: CHANNELS[r.channel] || r.channel }));
  res.json({
    from, to, settings: s,
    tempFunnel: [
      { key: 'cold', label: 'Semua lead (cold)', n: tf.all_ },
      { key: 'warm', label: 'Pernah warm', n: tf.warm },
      { key: 'hot', label: 'Pernah hot', n: tf.hot },
      { key: 'booking', label: 'Booking', n: tf.booking },
      { key: 'came', label: 'Datang', n: tf.came },
    ],
    tempNow: tn, byChannel,
    overall: {
      ...o, avgRespMin: minutes(o.avg_resp), conversionPct: o.inbound ? Math.round((o.s4 / o.inbound) * 1000) / 10 : null,
      remToday, remOverdue, reached, bookedFromFollowUp, waitingOverSlaNow, unassignedNow,
    },
    perCs, bySource, byBranch, byReason, byLabel,
  });
});

// ---------- Riwayat aktivitas ----------
const AUDIT_TYPES = {
  login: 'Login', reply: 'Membalas chat', claim: 'Mengambil tiket', release: 'Melepas tiket', transfer: 'Mengalihkan tiket',
  labels: 'Mengubah label', ticket_status: 'Mengubah status tiket', contact_update: 'Mengubah data pelanggan',
  reminder_create: 'Membuat reminder', reminder_done: 'Menyelesaikan reminder', reminder_snooze: 'Menunda reminder',
  reminder_reschedule: 'Menjadwalkan ulang reminder', reminder_cancel: 'Membatalkan reminder', export: 'Mengunduh laporan',
  user_create: 'Menambah pengguna', user_update: 'Mengubah pengguna', user_delete: 'Menghapus pengguna',
  device_register: 'Mendaftarkan HP Android', device_logout: 'Keluar dari HP Android',
  call: 'Menelepon pelanggan', bot_handoff: 'Bot mengalihkan ke CS', bot_stop: 'Bot berhenti (staf mengambil alih)', bot_booking_request: 'Bot mencatat permintaan booking', auto_replies: 'Mengubah daftar balasan otomatis', meta_ads_token: 'Token Meta Ads', meta_ads_refresh: 'Menyegarkan data iklan Meta', campaign_guess: 'Perkiraan campaign',
  booking_confirmed: 'Booking terkonfirmasi', ad_mismatch: 'Harga iklan tidak cocok dengan katalog', bot_ai_error: 'AI bot gagal', bot_ai_rejected: 'Jawaban AI ditolak validasi',
  bot_settings: 'Mengubah pengaturan bot', bot_catalog: 'Mengubah katalog bot', bot_faq: 'Mengubah FAQ bot', branch_info: 'Mengubah info cabang',
  export_chats: 'Mengunduh riwayat obrolan', wa_resync: 'Sinkron ulang pesan WhatsApp', ad_click: 'Masuk dari iklan', auto_assign: 'Dibagikan otomatis ke CS', duty: 'Mengubah status siap', assign_settings: 'Mengubah pembagian otomatis',
  wa_logout: 'Memutus WhatsApp', wa_dropped: 'WhatsApp terputus sendiri', wa_connect: 'Menyambungkan WhatsApp',
  role_create: 'Menambah role', role_update: 'Mengubah role', role_delete: 'Menghapus role',
  label_create: 'Menambah label', label_update: 'Mengubah label master', label_delete: 'Menghapus label', label_sync: 'Sinkron label WA',
  branch_create: 'Menambah cabang', branch_update: 'Mengubah cabang', branch_delete: 'Menghapus cabang',
  settings_update: 'Mengubah pengaturan', temp: 'Mengubah suhu lead', send_failed: 'Pengiriman gagal', blast_create: 'Membuat blast', blast_control: 'Mengatur blast', opt_out: 'Pelanggan opt-out',
};
app.get('/api/audit', need('view_audit'), (req, res) => {
  const { start, end } = rangeFromQuery(req);
  const where = ['e.ts >= ? AND e.ts < ?'];
  const params = [start, end];
  if (req.query.user) { where.push('e.user = ?'); params.push(String(req.query.user)); }
  if (AUDIT_TYPES[req.query.type]) { where.push('e.type = ?'); params.push(req.query.type); }
  const term = (req.query.q || '').trim();
  if (term) { where.push('(c.name LIKE ? OR c.phone LIKE ? OR e.value LIKE ?)'); params.push(`%${term}%`, `%${term}%`, `%${term}%`); }
  const rows = db.prepare(`SELECT e.*, c.name AS contact_name, c.phone FROM events e LEFT JOIN contacts c ON c.chat_id = e.chat_id
                           WHERE ${where.join(' AND ')} ORDER BY e.ts DESC LIMIT 500`).all(...params);
  res.json({ rows, types: AUDIT_TYPES, users: db.prepare('SELECT DISTINCT user FROM events WHERE user IS NOT NULL ORDER BY user').all().map((r) => r.user) });
});

// ---------- Blast ----------
function audienceQuery(f) {
  // Blast hanya lewat WhatsApp. Instagram melarang pesan promosi di luar 24 jam, Threads selalu publik.
  const where = ["c.channel = 'wa'", 'c.opted_out = 0', "c.chat_id NOT LIKE '%@g.us'", 'c.first_in_at IS NOT NULL'];
  const params = [];
  if (f.labelId) { where.push('EXISTS (SELECT 1 FROM contact_labels cl WHERE cl.chat_id = c.chat_id AND cl.label_id = ?)'); params.push(f.labelId); }
  if (f.stage) { where.push('c.stage = ?'); params.push(f.stage); }
  if (f.status) { where.push('c.status = ?'); params.push(f.status); }
  if (f.branchId) { where.push('c.branch_id = ?'); params.push(f.branchId); }
  if (f.minDaysSinceLast) { where.push('c.last_msg_at < ?'); params.push(now() - f.minDaysSinceLast * 86400000); }
  where.push(`NOT EXISTS (SELECT 1 FROM blast_items bi WHERE bi.chat_id = c.chat_id AND bi.status = 'sent' AND bi.attempted_at > ?)`);
  params.push(now() - BLAST_COOLDOWN_DAYS * 86400000);
  where.push(`NOT EXISTS (SELECT 1 FROM blast_items bi JOIN blasts b ON b.id = bi.blast_id
              WHERE bi.chat_id = c.chat_id AND bi.status = 'pending' AND b.status IN ('running', 'paused'))`);
  return { sql: `FROM contacts c WHERE ${where.join(' AND ')}`, params };
}
function cleanFilters(b) {
  return {
    labelId: Number(b?.labelId) || null, stage: STAGES[Number(b?.stage)] ? Number(b.stage) : null,
    status: STATUSES.includes(b?.status) ? b.status : null, branchId: Number(b?.branchId) || null,
    minDaysSinceLast: Number(b?.minDaysSinceLast) > 0 ? Number(b.minDaysSinceLast) : null,
  };
}
app.post('/api/blast/preview', need('blast'), (req, res) => {
  const { sql, params } = audienceQuery(cleanFilters(req.body?.filters));
  const count = db.prepare(`SELECT COUNT(*) AS n ${sql}`).get(...params).n;
  const sample = db.prepare(`SELECT c.name, c.phone, c.chat_id ${sql} ORDER BY c.last_msg_at DESC LIMIT 5`).all(...params);
  const hoursPerDay = Math.max(1, BLAST_END_HOUR - BLAST_START_HOUR);
  res.json({ count, sample, estimateHours: Math.ceil(count / BLAST_PER_HOUR), estimateDays: Math.ceil(count / (BLAST_PER_HOUR * hoursPerDay)) });
});
app.post('/api/blasts', need('blast'), (req, res) => {
  const text = String(req.body?.text || '').trim();
  if (text.length < 5) return res.status(400).json({ error: 'Isi pesan terlalu pendek' });
  if (text.length > 1500) return res.status(400).json({ error: 'Isi pesan maksimal 1.500 karakter' });
  const f = cleanFilters(req.body?.filters);
  const { sql, params } = audienceQuery(f);
  const rows = db.prepare(`SELECT c.chat_id ${sql} ORDER BY c.last_msg_at DESC`).all(...params);
  if (!rows.length) return res.status(400).json({ error: 'Tidak ada penerima yang cocok' });
  const r = db.prepare('INSERT INTO blasts (created_by, created_at, text, filters, status) VALUES (?, ?, ?, ?, ?)').run(req.user, now(), text, JSON.stringify(f), 'running');
  const ins = db.prepare('INSERT INTO blast_items (blast_id, chat_id) VALUES (?, ?)');
  for (const row of rows) ins.run(r.lastInsertRowid, row.chat_id);
  audit(req.user, 'blast_create', null, `${rows.length} penerima`, { id: Number(r.lastInsertRowid) });
  broadcast({ type: 'blast' });
  res.json({ id: Number(r.lastInsertRowid), recipients: rows.length });
});
app.get('/api/blasts', need('blast'), (req, res) => {
  const blasts = db.prepare(`SELECT b.*,
      (SELECT COUNT(*) FROM blast_items i WHERE i.blast_id = b.id) AS total,
      (SELECT COUNT(*) FROM blast_items i WHERE i.blast_id = b.id AND i.status = 'sent') AS sent,
      (SELECT COUNT(*) FROM blast_items i WHERE i.blast_id = b.id AND i.status = 'failed') AS failed,
      (SELECT COUNT(*) FROM blast_items i WHERE i.blast_id = b.id AND i.status = 'skipped') AS skipped
    FROM blasts b ORDER BY b.id DESC LIMIT 50`).all();
  const sentLastHour = db.prepare('SELECT COUNT(*) AS n FROM blast_items WHERE attempted_at > ?').get(now() - 3600000).n;
  res.json({ blasts, sentLastHour, perHour: BLAST_PER_HOUR, inWindow: inBlastWindow(now()) });
});
for (const [action, from, to] of [['pause', 'running', 'paused'], ['resume', 'paused', 'running'], ['cancel', null, 'cancelled']]) {
  app.post(`/api/blasts/:id/${action}`, need('blast'), (req, res) => {
    const b = db.prepare('SELECT * FROM blasts WHERE id = ?').get(Number(req.params.id));
    if (!b) return res.status(404).json({ error: 'Blast tidak ditemukan' });
    if (from && b.status !== from) return res.status(409).json({ error: `Status sekarang ${b.status}` });
    if (!from && !['running', 'paused'].includes(b.status)) return res.status(409).json({ error: `Status sekarang ${b.status}` });
    db.prepare('UPDATE blasts SET status = ?, last_error = NULL WHERE id = ?').run(to, b.id);
    if (to === 'cancelled') db.prepare("UPDATE blast_items SET status = 'skipped', error = 'dibatalkan' WHERE blast_id = ? AND status = 'pending'").run(b.id);
    audit(req.user, 'blast_control', null, `${action} #${b.id}`);
    broadcast({ type: 'blast' });
    res.json({ ok: true });
  });
}
const blastState = { busy: false, nextAt: 0, failStreak: 0 };
function inBlastWindow(ms) { const h = jakartaHour(ms); return h >= BLAST_START_HOUR && h < BLAST_END_HOUR; }
async function blastTick() {
  if (blastState.busy) return;
  blastState.busy = true;
  try {
    const t = now();
    if (t < blastState.nextAt || !inBlastWindow(t)) return;
    if (db.prepare('SELECT COUNT(*) AS n FROM blast_items WHERE attempted_at > ?').get(t - 3600000).n >= BLAST_PER_HOUR) return;
    const lastAttempt = db.prepare('SELECT MAX(attempted_at) AS m FROM blast_items').get().m || 0;
    if (t - lastAttempt < BLAST_MIN_GAP_MS) { blastState.nextAt = lastAttempt + BLAST_MIN_GAP_MS; return; }
    const item = db.prepare(`SELECT i.id, i.chat_id, i.blast_id, b.text FROM blast_items i JOIN blasts b ON b.id = i.blast_id
                             WHERE i.status = 'pending' AND b.status = 'running' ORDER BY b.id, i.id LIMIT 1`).get();
    db.exec(`UPDATE blasts SET status = 'done' WHERE status = 'running'
             AND NOT EXISTS (SELECT 1 FROM blast_items i WHERE i.blast_id = blasts.id AND i.status = 'pending')`);
    if (!item) return;
    const c = q.getContact.get(item.chat_id);
    if (!c || c.opted_out) { db.prepare("UPDATE blast_items SET status = 'skipped', error = 'opt-out' WHERE id = ?").run(item.id); return; }
    const text = renderTemplate(item.text, c) + BLAST_FOOTER;
    db.prepare('UPDATE blast_items SET attempted_at = ? WHERE id = ?').run(t, item.id);
    try {
      expectOwn(c.chat_id, text, 'blast', 'Blast');
      const id = await sendText(c.chat_id, text);
      recordOutgoing(id, c.chat_id, text, 'Blast', t, 'blast');
      db.prepare("UPDATE blast_items SET status = 'sent' WHERE id = ?").run(item.id);
      blastState.failStreak = 0;
      broadcast({ type: 'chat', chatId: c.chat_id });
    } catch (e) {
      db.prepare("UPDATE blast_items SET status = 'failed', error = ? WHERE id = ?").run(e.message.slice(0, 300), item.id);
      if (++blastState.failStreak >= 3) {
        db.prepare("UPDATE blasts SET status = 'paused', last_error = ? WHERE id = ?")
          .run('Dihentikan otomatis setelah 3 kali gagal berturut-turut. Cek koneksi WA, lalu lanjutkan.', item.blast_id);
        blastState.failStreak = 0;
      }
    }
    blastState.nextAt = t + BLAST_MIN_GAP_MS + Math.floor(Math.random() * 90000);
    broadcast({ type: 'blast' });
  } catch (e) {
    console.error('Blast error:', e);
  } finally {
    blastState.busy = false;
  }
}

// ---------- Koneksi WhatsApp ----------
// ---------- Riwayat & peringatan koneksi WhatsApp ----------
// Setiap perubahan status dicatat. Kalau WhatsApp terputus tanpa ada yang menekan "Putuskan"
// di aplikasi (mis. perangkat dikeluarkan dari HP), admin & supervisor langsung diberi tahu.
const waConn = { status: null, since: null, manualAt: 0, lastAlertAt: 0 };
const waCache = { at: 0, value: null, inflight: null, fails: 0, lastOk: null, lastOkAt: 0 };
db.exec(`CREATE TABLE IF NOT EXISTS wa_events (id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER, status TEXT, prev TEXT, note TEXT)`);
const WA_DOWN = new Set(['FAILED', 'SCAN_QR_CODE', 'STOPPED']);
function onWaStatus(status, me) {
  if (!status) return;
  const prev = waConn.status ?? db.prepare('SELECT status FROM wa_events ORDER BY id DESC LIMIT 1').get()?.status ?? null;
  if (status === prev) return;
  waConn.status = status; waConn.since = now();
  waCache.at = 0;
  // Beri tahu browser HANYA saat status berubah. Dulu (v3.4.1–v3.5.3) event dikirim setiap kali status
  // dicek, padahal browser mengecek ulang setiap menerima event: terjadi putaran tanpa henti yang
  // membanjiri WAHA sampai sebagian pengecekan gagal dan indikator berkedip "WAHA mati".
  broadcast({ type: 'wa', status });
  const manual = now() - waConn.manualAt < 90000;
  let note = null;
  if (prev === 'WORKING' && WA_DOWN.has(status)) note = manual ? 'Diputus lewat MAC Inbox' : 'Terputus sendiri (mis. perangkat dikeluarkan dari HP, atau WhatsApp memutus perangkat tertaut)';
  if (status === 'WORKING' && me?.id) note = `Terhubung +${String(me.id).split('@')[0]}`;
  // Tersambung lagi setelah putus: muat pesan yang terlewat selama terputus (terbatas).
  if (status === 'WORKING' && prev && WA_DOWN.has(prev)) {
    const downAt = db.prepare('SELECT ts FROM wa_events ORDER BY id DESC LIMIT 1').get()?.ts;
    const hrs = downAt ? Math.ceil((now() - downAt) / 3600000) + 1 : 24;
    setTimeout(() => waResync(Math.min(hrs, 72)).catch(() => {}), 5000);
  }
  db.prepare('INSERT INTO wa_events (ts, status, prev, note) VALUES (?, ?, ?, ?)').run(now(), status, prev, note);
  db.prepare('DELETE FROM wa_events WHERE id <= (SELECT MAX(id) - 200 FROM wa_events)').run();
  if (prev === 'WORKING' && WA_DOWN.has(status) && !manual) {
    audit(null, 'wa_dropped', null, status);
    if (now() - waConn.lastAlertAt > 10 * 60000) {
      waConn.lastAlertAt = now();
      for (const u of db.prepare('SELECT u.name, r.perms FROM users u JOIN roles r ON r.id = u.role_id WHERE u.active = 1').all()) {
        const perms = JSON.parse(u.perms || '[]');
        if (perms.includes('manage_settings') || perms.includes('supervise')) {
          mobileNotify(u.name, { type: 'transfer', kind: 'alert', chatId: '', channel: 'wa', name: '⚠️ WhatsApp klinik terputus', text: 'Pesan pelanggan tidak masuk. Buka Pengaturan › Koneksi WhatsApp dan scan QR lagi.', ts: now() });
        }
      }
    }
  }
}
// Semua kontrol sesi lewat API WAHA, tanpa restart container.
const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));
async function waStatus() {
  const r = await waha('GET', `/api/sessions/${WAHA_SESSION}`, undefined, 'application/json', 8000);
  if (r.status === 404) return { status: 'NOT_CREATED' };
  const s = await r.json().catch(() => ({}));
  return { status: s.status || 'FAILED', me: s.me || null };
}
async function waStart() {
  let r = await waha('POST', `/api/sessions/${WAHA_SESSION}/start`);
  if (r.status === 404) r = await waha('POST', '/api/sessions', { name: WAHA_SESSION, start: true });
  // 422 = sesi sudah berjalan (mis. macet di FAILED): muat ulang.
  if (r.status === 422) r = await waha('POST', `/api/sessions/${WAHA_SESSION}/restart`);
  return r.ok || r.status === 422;
}
async function waLogout() {
  let r = await waha('POST', `/api/sessions/${WAHA_SESSION}/logout`);
  if (r.status === 404 || r.status === 405) r = await waha('POST', '/api/sessions/logout', { name: WAHA_SESSION }); // WAHA versi lama
  return r.ok;
}
// Tunggu sesi keluar dari status STARTING (maks. ~8 detik).
async function waSettle() {
  let s = await waStatus();
  for (let i = 0; i < 8 && s.status === 'STARTING'; i++) { await sleepMs(1000); s = await waStatus(); }
  return s;
}

// Status WA untuk semua browser/APK: dibagi satu pengecekan ke WAHA (cache 3 detik, satu permintaan
// sekaligus). Satu-dua kali gagal (WAHA sibuk/lambat) belum dianggap mati: status terakhir dipakai
// maksimal 20 detik. WAHA_OFFLINE baru dilaporkan setelah gagal berturut-turut.
function cachedWaStatus(maxAgeMs = 3000) {
  if (waCache.value && now() - waCache.at < maxAgeMs) return Promise.resolve(waCache.value);
  if (waCache.inflight) return waCache.inflight;
  waCache.inflight = (async () => {
    let v;
    try {
      v = await waStatus();
      waCache.fails = 0; waCache.lastOk = v; waCache.lastOkAt = now();
      onWaStatus(v.status, v.me); // juga menangkap perubahan yang webhooknya terlewat
    } catch {
      waCache.fails++;
      v = waCache.lastOk && waCache.fails < 3 && now() - waCache.lastOkAt < 20000 ? { ...waCache.lastOk, stale: true } : { status: 'WAHA_OFFLINE' };
    }
    waCache.value = v; waCache.at = now();
    return v;
  })().finally(() => { waCache.inflight = null; });
  return waCache.inflight;
}
app.get('/api/wa/status', async (req, res) => {
  res.json(await cachedWaStatus());
});
app.get('/api/wa/events', need('manage_settings', 'supervise'), (req, res) => {
  res.json(db.prepare('SELECT ts, status, prev, note FROM wa_events ORDER BY id DESC LIMIT 15').all());
});
// Sambungkan: memulai sesi sampai QR muncul. Sesi yang gagal (mis. sudah diputus dari HP)
// dibersihkan dulu supaya QR baru bisa tampil.
app.post('/api/wa/start', need('manage_settings'), async (req, res) => {
  try {
    let s = await waStatus();
    if (s.status === 'WORKING' || s.status === 'SCAN_QR_CODE') return res.json({ ok: true, ...s });
    if (s.status === 'FAILED') { await waLogout(); await sleepMs(800); s = await waStatus(); }
    if (s.status !== 'SCAN_QR_CODE' && s.status !== 'WORKING') await waStart();
    s = await waSettle();
    audit(req.user, 'wa_connect', null, s.status);
    waCache.at = 0; broadcast({ type: 'wa', status: s.status });
    res.json({ ok: true, ...s });
  } catch { res.status(502).json({ error: 'WAHA tidak bisa dihubungi' }); }
});
// Putuskan nomor WhatsApp dari MAC Inbox, lalu siapkan QR untuk nomor berikutnya.
app.post('/api/wa/logout', need('manage_settings'), async (req, res) => {
  try {
    const before = await waStatus();
    waConn.manualAt = now();
    await waLogout();
    await sleepMs(800);
    let s = await waStatus();
    if (!['SCAN_QR_CODE', 'STARTING'].includes(s.status)) await waStart();
    s = await waSettle();
    audit(req.user, 'wa_logout', null, before.me?.id ? String(before.me.id).split('@')[0] : null);
    waCache.at = 0; broadcast({ type: 'wa', status: s.status });
    res.json({ ok: true, ...s });
  } catch { res.status(502).json({ error: 'WAHA tidak bisa dihubungi' }); }
});
app.post('/api/wa/restart', need('manage_settings'), async (req, res) => {
  try {
    const r = await waha('POST', `/api/sessions/${WAHA_SESSION}/restart`);
    if (!r.ok) await waStart();
    const s = await waSettle();
    waCache.at = 0; broadcast({ type: 'wa', status: s.status });
    res.json({ ok: true, ...s });
  } catch { res.status(502).json({ error: 'WAHA tidak bisa dihubungi' }); }
});
// Alternatif QR: kode 8 huruf yang diketik di HP (Tautkan dengan nomor telepon).
app.post('/api/wa/pair-code', need('manage_settings'), async (req, res) => {
  const phone = String(req.body?.phone || '').replace(/\D/g, '').replace(/^0/, '62');
  if (phone.length < 9) return res.status(400).json({ error: 'Isi nomor WhatsApp klinik, mis. 62812xxxx' });
  try {
    const r = await waha('POST', `/api/${WAHA_SESSION}/auth/request-code`, { phoneNumber: phone });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.code) return res.status(502).json({ error: 'Kode tidak tersedia. Pakai QR saja.' });
    res.json({ code: j.code });
  } catch { res.status(502).json({ error: 'WAHA tidak bisa dihubungi' }); }
});
app.get('/api/wa/qr', need('manage_settings'), async (req, res) => {
  try {
    const r = await waha('GET', `/api/${WAHA_SESSION}/auth/qr`, null, 'image/png');
    if (!r.ok) return res.sendStatus(r.status);
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'no-store');
    res.send(Buffer.from(await r.arrayBuffer()));
  } catch { res.sendStatus(502); }
});

// ---------- Kanal Instagram & Threads ----------
app.get('/api/channels', need('manage_settings'), (req, res) => {
  const base = `${req.protocol}://${req.get('host')}`;
  const tokenAt = (ch) => Number(db.prepare('SELECT value FROM settings WHERE key = ?').get(`${ch}_token_at`)?.value || 0) || null;
  res.json({
    verifyTokenSet: !!META_VERIFY_TOKEN,
    instagram: { ready: igReady(), hasSecret: !!IG.appSecret, hasToken: !!tokenFor('ig'), webhook: `${base}/webhook/instagram`,
      tokenRefreshedAt: tokenAt('ig'), ...channelState.ig },
    threads: { ready: thReady(), hasSecret: !!TH.appSecret, hasToken: !!tokenFor('th'), username: TH.username || null,
      webhook: `${base}/webhook/threads`, tokenRefreshedAt: tokenAt('th'), ...channelState.th },
  });
});

// ---------- Laporan Excel ----------
app.get('/api/export.xlsx', need('download_reports'), async (req, res) => {
  const { from, to, start, end } = rangeFromQuery(req);
  const branch = Number(req.query.branch) || null;
  const s = getSettings();
  const labelNames = Object.fromEntries(db.prepare('SELECT id, name FROM labels').all().map((l) => [l.id, l.name]));
  const rows = db.prepare(`${CONTACT_SELECT} WHERE c.first_in_at >= ? AND c.first_in_at < ?${branch ? ' AND c.branch_id = ?' : ''}
                           ORDER BY c.first_in_at ASC`).all(start, end, ...(branch ? [branch] : []));
  const fmtD = new Intl.DateTimeFormat('id-ID', { timeZone: TZ, day: '2-digit', month: '2-digit', year: 'numeric' });
  const fmtT = new Intl.DateTimeFormat('id-ID', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false });
  const fmtDT = (ms) => (ms ? `${fmtD.format(ms)} ${fmtT.format(ms)}` : '');

  const wb = new ExcelJS.Workbook();
  wb.creator = 'MAC Inbox';
  const ws = wb.addWorksheet('Pelanggan', { views: [{ state: 'frozen', ySplit: 6 }] });
  const logo = path.join(__dirname, 'public', 'mac-logo.png');
  if (fs.existsSync(logo)) ws.addImage(wb.addImage({ filename: logo, extension: 'png' }), { tl: { col: 0, row: 0 }, ext: { width: 150, height: 92 } });
  ws.getCell('C2').value = `Laporan Customer Service — ${s.clinic_name}`;
  ws.getCell('C2').font = { bold: true, size: 14, color: { argb: 'FF1B2A4A' } };
  ws.getCell('C3').value = `Periode ${fmtD.format(start)} – ${fmtD.format(end - 1)}${branch ? ` · Cabang ${db.prepare('SELECT name FROM branches WHERE id = ?').get(branch)?.name || ''}` : ''}`;
  ws.getCell('C4').value = `Diunduh ${fmtDT(now())} oleh ${req.user}`;
  ws.getCell('C4').font = { color: { argb: 'FF6B7280' } };

  const cols = [
    ['Nama pelanggan', 22], ['Nomor / akun', 18], ['Cabang', 14], ['CS yang menangani', 16], ['Label', 28],
    ['Status tiket', 12], ['Tahap funnel', 14], ['Tanggal chat masuk', 18], ['Waktu respons pertama (menit)', 16],
    ['Reminder berikutnya', 18], ['Status booking', 13], ['Tanggal booking', 14], ['Status treatment', 14],
    ['Jenis treatment', 18], ['Tanggal treatment', 14], ['Dokter / terapis', 16], ['Catatan follow-up', 45],
    ['Sumber', 14], ['Kode iklan', 11], ['Opt-out blast', 10], ['Kanal', 11], ['Suhu lead', 10],
    ['Iklan asal', 30], ['Link iklan', 30],
  ];
  const header = ws.getRow(6);
  cols.forEach(([h, w], i) => {
    header.getCell(i + 1).value = h;
    ws.getColumn(i + 1).width = w;
  });
  header.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  header.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1B2A4A' } };
  header.alignment = { vertical: 'middle', wrapText: true };
  header.height = 32;

  for (const c of rows) {
    const labels = (c.label_ids ? String(c.label_ids).split(',') : []).map((id) => labelNames[id]).filter(Boolean).join(', ');
    const lastNotes = db.prepare(`SELECT done_at, outcome, note, done_by FROM reminders WHERE chat_id = ? AND status = 'done' ORDER BY done_at DESC LIMIT 3`).all(c.chat_id)
      .map((r) => `${fmtD.format(r.done_at)} ${r.done_by || ''}: ${r.outcome}${r.note ? ` — ${r.note}` : ''}`);
    const notes = [c.notes, ...lastNotes].filter(Boolean).join('\n');
    const row = ws.addRow([
      c.name || '', c.phone || (c.handle ? `@${c.handle}` : c.chat_id), c.branch_name || '', c.assigned_to || '', labels,
      c.status, STAGES[c.stage], fmtDT(c.first_in_at),
      c.first_reply_at ? Math.round((c.first_reply_at - c.first_in_at) / 6000) / 10 : '',
      fmtDT(c.next_reminder_at), c.booking_status, c.booking_date || '', c.treatment_status,
      c.treatment_type || '', c.treatment_date || '', c.therapist || '', notes,
      c.source || '', c.ad_code || '', c.opted_out ? 'Ya' : '', CHANNELS[c.channel] || 'WhatsApp', TEMPS[c.temp] || '',
      adLabel(c) || (c.campaign_guess ? `≈ ${c.campaign_guess} (perkiraan)` : ''), c.ad_url || '',
    ]);
    row.getCell(2).numFmt = '@';
    row.getCell(17).alignment = { wrapText: true, vertical: 'top' };
    row.alignment = { vertical: 'top' };
  }
  ws.autoFilter = { from: { row: 6, column: 1 }, to: { row: 6, column: cols.length } };

  // ----- Sheet Rekap: ringkasan leads periode ini -----
  const rk = wb.addWorksheet('Rekap');
  // Siap cetak: pas satu lebar halaman A4.
  rk.pageSetup = { paperSize: 9, orientation: 'portrait', fitToPage: true, fitToWidth: 1, fitToHeight: 0, margins: { left: 0.4, right: 0.4, top: 0.5, bottom: 0.5, header: 0.2, footer: 0.2 } };
  ws.pageSetup = { paperSize: 9, orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0, printTitlesRow: '6:6', margins: { left: 0.3, right: 0.3, top: 0.5, bottom: 0.5, header: 0.2, footer: 0.2 } };
  // Rekap tampil sebagai sheet pertama.
  rk.orderNo = 0;
  ws.orderNo = 1;
  wb.views = [{ activeTab: 0 }];
  if (fs.existsSync(logo)) rk.addImage(wb.addImage({ filename: logo, extension: 'png' }), { tl: { col: 0, row: 0 }, ext: { width: 150, height: 92 } });
  rk.getColumn(1).width = 30;
  for (let i = 2; i <= 6; i++) rk.getColumn(i).width = 16;
  rk.getCell('C2').value = `Rekap Leads — ${s.clinic_name}`;
  rk.getCell('C2').font = { bold: true, size: 14, color: { argb: 'FF1B2A4A' } };
  rk.getCell('C3').value = ws.getCell('C3').value;
  rk.getCell('C4').value = ws.getCell('C4').value;
  rk.getCell('C4').font = { color: { argb: 'FF6B7280' } };
  let r = 7;
  const pct = (a, b) => (b ? Math.round((a / b) * 1000) / 10 : 0);
  const isBooked = (c) => ['Terjadwal', 'Datang'].includes(c.booking_status) || c.stage >= 4;
  const block = (title, head, data, note) => {
    rk.getCell(r, 1).value = title;
    rk.getCell(r, 1).font = { bold: true, size: 12, color: { argb: 'FF1B2A4A' } };
    r++;
    const h = rk.getRow(r);
    head.forEach((t, i) => { h.getCell(i + 1).value = t; });
    h.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    for (let i = 1; i <= head.length; i++) h.getCell(i).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1B2A4A' } };
    r++;
    if (!data.length) { rk.getCell(r, 1).value = 'Belum ada data'; rk.getCell(r, 1).font = { italic: true, color: { argb: 'FF6B7280' } }; r++; }
    for (const row of data) {
      const x = rk.getRow(r);
      row.forEach((v, i) => { x.getCell(i + 1).value = v; });
      head.forEach((t, i) => { if (/%/.test(t)) x.getCell(i + 1).numFmt = '0.0"%"'; });
      r++;
    }
    if (note) { rk.getCell(r, 1).value = note; rk.getCell(r, 1).font = { italic: true, size: 9, color: { argb: 'FF6B7280' } }; r++; }
    r++;
  };
  const group = (keyFn) => {
    const m = new Map();
    for (const c of rows) {
      for (const k of [].concat(keyFn(c))) {
        const g = m.get(k) || { leads: 0, replied: 0, booking: 0, came: 0, stopped: 0, resp: [] };
        g.leads++; if (c.first_reply_at) { g.replied++; g.resp.push((c.first_reply_at - c.first_in_at) / 60000); }
        if (isBooked(c)) g.booking++; if (c.stage >= 5) g.came++; if (c.status === 'Berhenti') g.stopped++;
        m.set(k, g);
      }
    }
    return [...m.entries()].sort((a, b) => b[1].leads - a[1].leads);
  };
  const avg = (a) => (a.length ? Math.round((a.reduce((x, y) => x + y, 0) / a.length) * 10) / 10 : '');
  const groupRows = (entries) => entries.map(([k, g]) => [k, g.leads, g.replied, avg(g.resp), g.booking, pct(g.booking, g.leads)]);
  const groupHead = (first) => [first, 'Leads', 'Direspons', 'Respons (menit)', 'Booking', 'Konversi %'];

  const total = rows.length;
  const replied = rows.filter((c) => c.first_reply_at).length;
  const slaBreach = rows.filter((c) => (c.first_reply_at ? c.first_reply_at - c.first_in_at : now() - c.first_in_at) > s.sla_minutes * 60000).length;
  const booked = rows.filter(isBooked).length;
  block('Ringkasan', ['Indikator', 'Jumlah', '% dari leads'], [
    ['Leads (chat masuk)', total, 100],
    ['Sudah direspons', replied, pct(replied, total)],
    ['Belum direspons', total - replied, pct(total - replied, total)],
    [`Lewat SLA ${s.sla_minutes} menit`, slaBreach, pct(slaBreach, total)],
    ['Booking', booked, pct(booked, total)],
    ['Datang / treatment', rows.filter((c) => c.stage >= 5).length, pct(rows.filter((c) => c.stage >= 5).length, total)],
    ['Berhenti', rows.filter((c) => c.status === 'Berhenti').length, pct(rows.filter((c) => c.status === 'Berhenti').length, total)],
  ], `Rata-rata respons pertama: ${avg(rows.filter((c) => c.first_reply_at).map((c) => (c.first_reply_at - c.first_in_at) / 60000)) || '–'} menit`);
  block('Funnel', ['Tahap', 'Leads', '% dari leads'], [1, 2, 3, 4, 5].map((k) => {
    const n = rows.filter((c) => (k === 4 ? isBooked(c) || c.stage >= 4 : c.stage >= k)).length;
    return [STAGES[k], n, pct(n, total)];
  }), 'Jumlah kumulatif: leads yang sudah mencapai tahap tersebut atau lebih jauh.');
  block('Funnel suhu lead', ['Tahap', 'Leads', '% dari leads'], [
    ['Semua lead (cold)', total, total ? 100 : 0],
    ['Pernah warm', rows.filter((c) => c.temp_peak >= 2).length, pct(rows.filter((c) => c.temp_peak >= 2).length, total)],
    ['Pernah hot', rows.filter((c) => c.temp_peak >= 3).length, pct(rows.filter((c) => c.temp_peak >= 3).length, total)],
    ['Booking', booked, pct(booked, total)],
    ['Datang', rows.filter((c) => c.stage >= 5).length, pct(rows.filter((c) => c.stage >= 5).length, total)],
  ], 'Suhu tertinggi yang pernah dicapai lead. Hot: menyebut jadwal/booking atau sudah booking. Warm: tanya harga, konsultasi, atau berbalas dengan CS.');
  block('Per kanal', groupHead('Kanal'), groupRows(group((c) => CHANNELS[c.channel] || 'WhatsApp')));
  block('Per sumber', groupHead('Sumber'), groupRows(group((c) => c.source || 'Belum diisi')));
  block('Per kode iklan', groupHead('Kode iklan'), groupRows(group((c) => c.ad_code || 'Tanpa kode')));
  block('Per iklan asal', groupHead('Iklan'), groupRows(group((c) => adLabel(c) || (c.campaign_guess ? `≈ ${c.campaign_guess} (perkiraan)` : 'Bukan dari iklan'))));
  block('Per cabang', groupHead('Cabang'), groupRows(group((c) => c.branch_name || 'Belum diisi')));
  block('Per CS', groupHead('CS'), groupRows(group((c) => c.assigned_to || 'Belum diambil')));
  block('Per label', ['Label', 'Leads', '% dari leads'], group((c) => {
    const ls = (c.label_ids ? String(c.label_ids).split(',') : []).map((id) => labelNames[id]).filter(Boolean);
    return ls.length ? ls : ['Tanpa label'];
  }).map(([k, g]) => [k, g.leads, pct(g.leads, total)]), 'Satu pelanggan bisa punya lebih dari satu label.');
  block('Alasan berhenti', ['Alasan', 'Leads', '% berhenti'], (() => {
    const st = rows.filter((c) => c.status === 'Berhenti');
    return group((c) => (c.status === 'Berhenti' ? c.stop_reason || 'Belum diisi' : [])).map(([k, g]) => [k, g.leads, pct(g.leads, st.length)]);
  })());

  audit(req.user, 'export', null, `${rows.length} baris`, { from, to, branch });
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="laporan-cs-${from}_${to}.xlsx"`);
  await wb.xlsx.write(res);
  res.end();
});

// ======================================================================
// Pekerjaan berkala
// ======================================================================
setInterval(blastTick, Number(process.env.BLAST_TICK_MS || 20000));
setInterval(() => { try { noReplyJob(); coolingJob(); autoAssignJob(); } catch (e) { console.error('Reminder job:', e); } }, JOB_TICK_MS);
initBot();
setInterval(() => { bot.tick().catch((e) => console.error('Bot:', e.message)); }, Number(process.env.BOT_TICK_MS || 1000));
setTimeout(() => { refreshTokens().then(thFetchMe).catch(() => {}); }, 5000);
setInterval(() => { refreshTokens().catch(() => {}); }, 12 * 3600000);
setTimeout(() => { try { noReplyJob(); } catch (e) { console.error(e); } }, 3000);

app.listen(PORT, () => console.log(`MAC Inbox jalan di port ${PORT}. Blast maksimal ${BLAST_PER_HOUR}/jam, jam ${BLAST_START_HOUR}-${BLAST_END_HOUR} WIB.`));
