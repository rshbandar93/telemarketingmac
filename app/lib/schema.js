// ======================================================================
// Skema database MAC Inbox
// ======================================================================
// 1. initSchema(): skema dasar sampai v3.4. Aman dijalankan berulang (CREATE IF NOT EXISTS,
//    tambah kolom hanya bila belum ada). Ini yang dulu ada di server.js.
// 2. runMigrations(): perubahan mulai v3.5, berversi dan tercatat di tabel schema_migrations.
//    Sebelum migrasi yang tertunda dijalankan pada database berisi data, dibuat backup konsisten
//    (VACUUM INTO, termasuk isi WAL) lalu dicek integritasnya. Setiap migrasi berjalan dalam satu
//    transaksi dan setiap langkahnya mengecek dulu sehingga aman bila dijalankan ulang.
import fs from 'node:fs';
import path from 'node:path';

export function addColumn(db, table, column, def) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
  if (!cols.includes(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${def}`);
}
const hasTable = (db, name) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);

export function initSchema(db) {
  db.exec(`
  PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS contacts (
    chat_id TEXT PRIMARY KEY,
    name TEXT, phone TEXT,
    source TEXT, ad_code TEXT,
    stage INTEGER NOT NULL DEFAULT 1,
    status TEXT NOT NULL DEFAULT 'Aktif',
    stop_reason TEXT, follow_up TEXT, notes TEXT,
    assigned_to TEXT, assigned_at INTEGER,
    first_in_at INTEGER, first_reply_at INTEGER,
    last_msg_at INTEGER, last_preview TEXT,
    unread INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY,
    chat_id TEXT NOT NULL,
    from_me INTEGER NOT NULL,
    body TEXT, has_media INTEGER NOT NULL DEFAULT 0,
    media_url TEXT, media_type TEXT,
    ts INTEGER NOT NULL, sent_by TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_msg_chat ON messages(chat_id, ts);
  CREATE TABLE IF NOT EXISTS chat_aliases (alias TEXT PRIMARY KEY, chat_id TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS quick_replies (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, body TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS labels (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE, color TEXT NOT NULL DEFAULT 'gray');
  CREATE TABLE IF NOT EXISTS contact_labels (chat_id TEXT NOT NULL, label_id INTEGER NOT NULL, PRIMARY KEY (chat_id, label_id));
  CREATE TABLE IF NOT EXISTS events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    chat_id TEXT, type TEXT NOT NULL, user TEXT, ts INTEGER NOT NULL, value TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_events ON events(type, user, ts);
  CREATE INDEX IF NOT EXISTS idx_events_ts ON events(ts);
  CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);
  CREATE TABLE IF NOT EXISTS blasts (
    id INTEGER PRIMARY KEY AUTOINCREMENT, created_by TEXT, created_at INTEGER, text TEXT NOT NULL,
    filters TEXT, status TEXT NOT NULL DEFAULT 'running', last_error TEXT
  );
  CREATE TABLE IF NOT EXISTS blast_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT, blast_id INTEGER NOT NULL, chat_id TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending', attempted_at INTEGER, error TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_blast_items ON blast_items(status, attempted_at);
  CREATE TABLE IF NOT EXISTS roles (
    id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    perms TEXT NOT NULL DEFAULT '[]', locked INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_hash TEXT NOT NULL, role_id INTEGER NOT NULL, branch_id INTEGER,
    active INTEGER NOT NULL DEFAULT 1, created_at INTEGER
  );
  CREATE TABLE IF NOT EXISTS branches (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE COLLATE NOCASE);
  CREATE TABLE IF NOT EXISTS reminders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    chat_id TEXT NOT NULL, type TEXT NOT NULL, step TEXT, anchor_ts INTEGER,
    reason TEXT, due_at INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'pending',
    assigned_to TEXT, created_by TEXT, created_at INTEGER,
    done_at INTEGER, done_by TEXT, outcome TEXT, note TEXT, template_key TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_rem ON reminders(status, due_at);
  CREATE INDEX IF NOT EXISTS idx_rem_chat ON reminders(chat_id);
  CREATE TABLE IF NOT EXISTS devices (
    id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, token_hash TEXT NOT NULL UNIQUE,
    name TEXT, created_at INTEGER, last_seen_at INTEGER
  );
  `);
  const add = (t, c, d) => addColumn(db, t, c, d);
  add('contacts', 'first_reply_by', 'TEXT');
  add('contacts', 'opted_out', 'INTEGER NOT NULL DEFAULT 0');
  add('contacts', 'branch_id', 'INTEGER');
  add('contacts', 'last_in_at', 'INTEGER');
  add('contacts', 'last_out_at', 'INTEGER');
  add('contacts', 'wait_customer_since', 'INTEGER');
  add('contacts', 'no_reply_stopped', 'INTEGER');
  add('contacts', 'booking_status', "TEXT NOT NULL DEFAULT 'Belum'");
  add('contacts', 'booking_date', 'TEXT');
  add('contacts', 'booking_at', 'INTEGER');
  add('contacts', 'treatment_status', "TEXT NOT NULL DEFAULT 'Belum'");
  add('contacts', 'treatment_type', 'TEXT');
  add('contacts', 'treatment_date', 'TEXT');
  add('contacts', 'therapist', 'TEXT');
  add('labels', 'wa_label_id', 'TEXT');
  add('labels', 'wa_synced', 'INTEGER NOT NULL DEFAULT 0');
  add('events', 'detail', 'TEXT');
  add('contacts', 'channel', "TEXT NOT NULL DEFAULT 'wa'");
  add('contacts', 'handle', 'TEXT');
  add('contacts', 'temp', "TEXT NOT NULL DEFAULT 'cold'");
  add('contacts', 'temp_manual', 'INTEGER NOT NULL DEFAULT 0');
  add('contacts', 'temp_peak', 'INTEGER NOT NULL DEFAULT 1');
  add('contacts', 'temp_at', 'INTEGER');
  add('messages', 'ext_ref', 'TEXT');
  add('messages', 'context', 'TEXT');
  add('messages', 'status', 'TEXT');
  db.exec('CREATE INDEX IF NOT EXISTS idx_contacts_channel ON contacts(channel)');
  // v3.4: asal iklan
  for (const col of ['ad_id', 'ad_title', 'ad_body', 'ad_url', 'ad_app', 'ad_thumb', 'ad_greeting', 'ad_campaign', 'ctwa_clid']) add('contacts', col, 'TEXT');
  add('contacts', 'ad_at', 'INTEGER');
  db.exec('CREATE TABLE IF NOT EXISTS raw_events (id INTEGER PRIMARY KEY AUTOINCREMENT, chat_id TEXT, ts INTEGER, kind TEXT, payload TEXT)');
  db.exec('CREATE TABLE IF NOT EXISTS wa_events (id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER, status TEXT, prev TEXT, note TEXT)');
  // v3.3: pembagian otomatis
  add('users', 'auto_assign', 'INTEGER NOT NULL DEFAULT 1');
  add('users', 'on_duty', 'INTEGER NOT NULL DEFAULT 1');
  add('users', 'last_auto_at', 'INTEGER');
  // v3.3: tahap "1 jam" tidak dipakai lagi.
  db.prepare("UPDATE reminders SET status = 'superseded', note = 'Aturan reminder diubah ke 3/6/24 jam', done_at = ? WHERE type = 'no_reply' AND status = 'pending' AND step = '1 jam'").run(Date.now());
  // Isi kolom waktu untuk data versi lama.
  db.exec(`UPDATE contacts SET
    last_in_at = (SELECT MAX(ts) FROM messages m WHERE m.chat_id = contacts.chat_id AND m.from_me = 0),
    last_out_at = (SELECT MAX(ts) FROM messages m WHERE m.chat_id = contacts.chat_id AND m.from_me = 1)
    WHERE last_in_at IS NULL AND last_out_at IS NULL`);
}

// ID pesan WhatsApp dari WAHA berbentuk "true_6281..@c.us_3EB0ABC..." (kirim) atau "3EB0ABC..."
// (beberapa respons). Bagian terakhir adalah ID kunci pesan dari WhatsApp: itu yang dipakai
// untuk mencegah pesan ganda dari jalur berbeda (kirim dari inbox, webhook, histori).
export function waKeyOf(id) {
  const s = String(id || '');
  if (!s || s.startsWith('local_') || s.startsWith('ig_') || s.startsWith('th_')) return null;
  const parts = s.split('_');
  const k = parts[parts.length - 1];
  return /^[A-Za-z0-9]{8,64}$/.test(k) ? k.toUpperCase() : null;
}

export const MIGRATIONS = [
  {
    version: '2026.12.03-1',
    name: 'Sumber pesan (pelanggan / CS inbox / WhatsApp langsung / bot) dan ID kunci WhatsApp',
    up(db) {
      addColumn(db, 'messages', 'source', 'TEXT');       // customer | inbox | wa_direct | bot | blast | NULL = tidak diketahui
      addColumn(db, 'messages', 'wa_key', 'TEXT');
      addColumn(db, 'messages', 'sender_device', 'TEXT'); // perangkat pengirim bila bisa dipastikan (mis. HP utama klinik)
      // Isi hanya bila buktinya ada di data lama:
      db.exec("UPDATE messages SET source = 'customer' WHERE source IS NULL AND from_me = 0");
      db.exec("UPDATE messages SET source = 'blast' WHERE source IS NULL AND from_me = 1 AND sent_by = 'Blast'");
      db.exec("UPDATE messages SET source = 'inbox' WHERE source IS NULL AND from_me = 1 AND sent_by IS NOT NULL");
      // from_me = 1 tanpa sent_by: bisa dari HP atau versi lama → tetap NULL (tidak diketahui).
      const upd = db.prepare('UPDATE messages SET wa_key = ? WHERE id = ?');
      for (const r of db.prepare("SELECT id FROM messages WHERE wa_key IS NULL AND chat_id NOT LIKE 'ig:%' AND chat_id NOT LIKE 'th:%'").all()) {
        const k = waKeyOf(r.id);
        if (k) upd.run(k, r.id);
      }
      db.exec('CREATE INDEX IF NOT EXISTS idx_msg_wakey ON messages(wa_key)');
    },
  },
  {
    version: '2026.12.03-2',
    name: 'Waktu SLA terpisah (bot, pengalihan, manusia, booking terkonfirmasi) dan status bot per percakapan',
    up(db) {
      for (const [c, d] of [['bot_state', 'TEXT'], ['bot_first_answer_at', 'INTEGER'], ['handoff_at', 'INTEGER'], ['handoff_reason', 'TEXT'],
        ['handoff_summary', 'TEXT'], ['human_first_reply_at', 'INTEGER'], ['booking_confirmed_at', 'INTEGER'], ['booking_request', 'TEXT'],
        ['ad_check', 'TEXT'], ['bot_msgs', 'INTEGER NOT NULL DEFAULT 0']]) addColumn(db, 'contacts', c, d);
      // Sebelum v3.5 belum ada bot: balasan pertama yang tercatat pasti dari manusia.
      db.exec('UPDATE contacts SET human_first_reply_at = first_reply_at WHERE human_first_reply_at IS NULL AND first_reply_at IS NOT NULL');
      // Booking terkonfirmasi hanya bila status & waktunya tercatat; selain itu dibiarkan kosong (tidak diketahui).
      db.exec("UPDATE contacts SET booking_confirmed_at = booking_at WHERE booking_confirmed_at IS NULL AND booking_at IS NOT NULL AND booking_status IN ('Terjadwal', 'Datang')");
    },
  },
  {
    version: '2026.12.03-3',
    name: 'Bot: antrean jawaban, katalog resmi, FAQ, info cabang',
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS bot_jobs (
          id INTEGER PRIMARY KEY AUTOINCREMENT, chat_id TEXT NOT NULL, due_at INTEGER NOT NULL,
          status TEXT NOT NULL DEFAULT 'pending', trigger_msg_id TEXT, mode TEXT,
          created_at INTEGER, started_at INTEGER, done_at INTEGER, result TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_bot_jobs ON bot_jobs(status, due_at);
        CREATE INDEX IF NOT EXISTS idx_bot_jobs_chat ON bot_jobs(chat_id, status);
        CREATE TABLE IF NOT EXISTS bot_catalog (
          id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL DEFAULT 'service',
          name TEXT NOT NULL, price INTEGER, price_note TEXT, package TEXT, branch_id INTEGER,
          terms TEXT, ad_ids TEXT, keywords TEXT, active INTEGER NOT NULL DEFAULT 1, updated_at INTEGER
        );
        CREATE TABLE IF NOT EXISTS bot_faq (
          id INTEGER PRIMARY KEY AUTOINCREMENT, question TEXT NOT NULL, keywords TEXT, answer TEXT NOT NULL,
          active INTEGER NOT NULL DEFAULT 1, updated_at INTEGER
        );`);
      addColumn(db, 'branches', 'address', 'TEXT');
      addColumn(db, 'branches', 'maps_url', 'TEXT');
      addColumn(db, 'branches', 'hours_note', 'TEXT');
    },
  },
  {
    version: '2026.12.03-4',
    name: 'Balasan otomatis WhatsApp Business/Meta dan perkiraan campaign',
    up(db) {
      // Tidak ada pengisian mundur: pesan lama baru ditandai "balasan otomatis" setelah admin
      // mendaftarkan teksnya (lihat /api/auto-replies), karena data lama tidak membawa tandanya.
      addColumn(db, 'contacts', 'campaign_guess', 'TEXT');     // nama campaign perkiraan (bukan dari data iklan)
      addColumn(db, 'contacts', 'campaign_guess_via', 'TEXT'); // asal perkiraan: balasan otomatis / pesan pertama
    },
  },
  {
    version: '2026.12.05-1',
    name: 'Cache data iklan dari Meta Marketing API',
    up(db) {
      // Satu baris per ID iklan: nama campaign/ad set/iklan dan materi iklan (judul, teks, gambar kecil).
      // Tidak berisi data pasien. Diisi saat chat dari iklan masuk, bila token Meta Ads tersedia.
      db.exec(`CREATE TABLE IF NOT EXISTS meta_ads (
        ad_id TEXT PRIMARY KEY, campaign TEXT, adset TEXT, ad_name TEXT, title TEXT, body TEXT,
        thumb TEXT, status TEXT, fetched_at INTEGER, error TEXT)`);
    },
  },
];

// Setiap start: lengkapi kolom v3.5 untuk baris yang ditulis versi lama (mis. setelah rollback lalu
// upgrade lagi). Aturannya sama dengan migrasi: hanya diisi bila buktinya ada.
export function reconcile(db) {
  const cols = db.prepare('PRAGMA table_info(messages)').all().map((c) => c.name);
  if (!cols.includes('source')) return 0;
  let n = 0;
  n += db.prepare("UPDATE messages SET source = 'customer' WHERE source IS NULL AND from_me = 0").run().changes;
  n += db.prepare("UPDATE messages SET source = 'blast' WHERE source IS NULL AND from_me = 1 AND sent_by = 'Blast'").run().changes;
  n += db.prepare("UPDATE messages SET source = 'inbox' WHERE source IS NULL AND from_me = 1 AND sent_by IS NOT NULL").run().changes;
  const upd = db.prepare('UPDATE messages SET wa_key = ? WHERE id = ?');
  for (const r of db.prepare("SELECT id FROM messages WHERE wa_key IS NULL AND chat_id NOT LIKE 'ig:%' AND chat_id NOT LIKE 'th:%' AND ts > ?").all(Date.now() - 90 * 86400000)) {
    const k = waKeyOf(r.id); if (k) { upd.run(k, r.id); n++; }
  }
  return n;
}

export function appliedMigrations(db) {
  if (!hasTable(db, 'schema_migrations')) return [];
  return db.prepare('SELECT version FROM schema_migrations ORDER BY version').all().map((r) => r.version);
}

// Backup konsisten: VACUUM INTO membaca snapshot transaksi (termasuk halaman yang masih di WAL)
// dan menulis satu file .db utuh. Hasilnya dicek dengan integrity_check.
export function backupDatabase(db, file, DatabaseSync) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (fs.existsSync(file)) fs.unlinkSync(file);
  db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
  if (DatabaseSync) {
    const b = new DatabaseSync(file, { readOnly: true });
    try {
      const ok = b.prepare('PRAGMA integrity_check').get();
      if (Object.values(ok)[0] !== 'ok') throw new Error('Backup tidak lolos integrity_check');
    } finally { b.close(); }
  }
  return file;
}

export function runMigrations(db, { backupDir, DatabaseSync, log = console.log } = {}) {
  db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (version TEXT PRIMARY KEY, name TEXT, applied_at INTEGER)');
  const done = new Set(appliedMigrations(db));
  const pending = MIGRATIONS.filter((m) => !done.has(m.version));
  if (!pending.length) return { applied: [], backup: null };
  let backup = null;
  const hasData = db.prepare('SELECT COUNT(*) AS n FROM contacts').get().n > 0;
  if (hasData && backupDir) {
    const stamp = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15);
    backup = backupDatabase(db, path.join(backupDir, `sebelum-migrasi-${pending[0].version}-${stamp}.db`), DatabaseSync);
    log(`Backup sebelum migrasi: ${backup}`);
  }
  const applied = [];
  for (const m of pending) {
    db.exec('BEGIN IMMEDIATE');
    try {
      m.up(db);
      db.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)').run(m.version, m.name, Date.now());
      db.exec('COMMIT');
      applied.push(m.version);
      log(`Migrasi ${m.version}: ${m.name}`);
    } catch (e) {
      db.exec('ROLLBACK');
      throw new Error(`Migrasi ${m.version} gagal dan dibatalkan: ${e.message}`);
    }
  }
  return { applied, backup };
}
