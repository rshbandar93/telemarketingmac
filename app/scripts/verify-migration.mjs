#!/usr/bin/env node
// Uji migrasi pada SALINAN database, tanpa menyentuh database produksi.
//
//   node scripts/verify-migration.mjs <salinan.db> [folder-kerja]
//
// Langkah:
//  1. Backup konsisten salinan (VACUUM INTO) + integrity_check, lalu uji pulih: file hasil backup
//     dibuka dan isinya dibandingkan dengan sumber.
//  2. Potret "sebelum": jumlah baris per tabel, sidik ID per tabel, relasi (pesan→kontak, label, reminder),
//     dan sampel isi pesan lama (hash isi + waktu).
//  3. Jalankan skema dasar + migrasi berversi pada salinan.
//  4. Potret "sesudah" dan bandingkan. Keluar dengan kode 1 bila ada data lama yang berubah/hilang.
import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { initSchema, runMigrations, backupDatabase, appliedMigrations } from '../lib/schema.js';

const src = process.argv[2];
if (!src || !fs.existsSync(src)) { console.error('Pakai: node scripts/verify-migration.mjs <salinan.db> [folder-kerja]'); process.exit(2); }
const work = process.argv[3] || path.join(path.dirname(path.resolve(src)), `uji-migrasi-${Date.now()}`);
fs.mkdirSync(work, { recursive: true });
const copy = path.join(work, 'salinan-uji.db');
fs.copyFileSync(src, copy);
for (const ext of ['-wal', '-shm']) if (fs.existsSync(src + ext)) fs.copyFileSync(src + ext, copy + ext);

const KEYS = { contacts: 'chat_id', messages: 'id', labels: 'id', contact_labels: "chat_id || ':' || label_id", events: 'id', reminders: 'id',
  users: 'id', roles: 'id', branches: 'id', quick_replies: 'id', chat_aliases: 'alias', blasts: 'id', blast_items: 'id', devices: 'id', settings: 'key' };
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 16);
function snapshot(db) {
  const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name));
  const out = { counts: {}, ids: {}, relations: {}, samples: {}, contactsCore: null };
  for (const [t, k] of Object.entries(KEYS)) {
    if (!tables.has(t)) continue;
    out.counts[t] = db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n;
    out.ids[t] = sha(db.prepare(`SELECT ${k} AS k FROM ${t} ORDER BY 1`).all().map((r) => r.k).join('\n'));
  }
  const rel = (sql) => db.prepare(sql).get().n;
  out.relations = {
    pesan_tanpa_kontak: rel('SELECT COUNT(*) AS n FROM messages m WHERE NOT EXISTS (SELECT 1 FROM contacts c WHERE c.chat_id = m.chat_id)'),
    label_kontak_putus: rel('SELECT COUNT(*) AS n FROM contact_labels cl WHERE NOT EXISTS (SELECT 1 FROM labels l WHERE l.id = cl.label_id)'),
    reminder_tanpa_kontak: rel('SELECT COUNT(*) AS n FROM reminders r WHERE NOT EXISTS (SELECT 1 FROM contacts c WHERE c.chat_id = r.chat_id)'),
    pesan_per_kontak: sha(db.prepare('SELECT chat_id, COUNT(*) AS n FROM messages GROUP BY chat_id ORDER BY chat_id').all().map((r) => `${r.chat_id}:${r.n}`).join('\n')),
    pic_per_kontak: sha(db.prepare(`SELECT chat_id, COALESCE(assigned_to, '') AS a FROM contacts ORDER BY chat_id`).all().map((r) => `${r.chat_id}:${r.a}`).join('\n')),
    label_per_kontak: sha(db.prepare('SELECT chat_id, label_id FROM contact_labels ORDER BY 1, 2').all().map((r) => `${r.chat_id}:${r.label_id}`).join('\n')),
  };
  // Isi riwayat lama: seluruh pesan (hash isi + waktu + arah) dan 20 sampel yang bisa dibaca manusia.
  out.samples.messagesHash = sha(db.prepare(`SELECT id, chat_id, from_me, COALESCE(body, '') AS b, ts, COALESCE(sent_by, '') AS s FROM messages ORDER BY id`).all()
    .map((r) => `${r.id}|${r.chat_id}|${r.from_me}|${r.b}|${r.ts}|${r.s}`).join('\n'));
  out.samples.first20 = db.prepare(`SELECT id, ts, from_me, substr(COALESCE(body, ''), 1, 40) AS awal FROM messages ORDER BY ts LIMIT 20`).all();
  const cols = db.prepare('PRAGMA table_info(contacts)').all().map((c) => c.name);
  const core = ['chat_id', 'name', 'phone', 'source', 'ad_code', 'stage', 'status', 'assigned_to', 'first_in_at', 'first_reply_at', 'booking_status', 'booking_date', 'treatment_status', 'notes'].filter((c) => cols.includes(c));
  out.contactsCore = sha(db.prepare(`SELECT ${core.join(', ')} FROM contacts ORDER BY chat_id`).all().map((r) => JSON.stringify(r)).join('\n'));
  out.reminderCore = tables.has('reminders') ? sha(db.prepare('SELECT id, chat_id, type, status, due_at, outcome FROM reminders ORDER BY id').all().map((r) => JSON.stringify(r)).join('\n')) : null;
  out.eventsCore = sha(db.prepare(`SELECT id, type, user, ts, COALESCE(value, '') AS v FROM events ORDER BY id`).all().map((r) => JSON.stringify(r)).join('\n'));
  return out;
}
const diff = (a, b, p = '') => {
  const d = [];
  for (const k of new Set([...Object.keys(a || {}), ...Object.keys(b || {})])) {
    const x = a?.[k], y = b?.[k];
    if (x && typeof x === 'object' && !Array.isArray(x)) d.push(...diff(x, y, `${p}${k}.`));
    else if (JSON.stringify(x) !== JSON.stringify(y)) d.push(`${p}${k}: ${JSON.stringify(x)} → ${JSON.stringify(y)}`);
  }
  return d;
};

const report = { salinan: copy, folderKerja: work };
let db = new DatabaseSync(copy);
report.versiSebelum = appliedMigrations(db);
const before = snapshot(db);

// 1. Backup + uji pulih
const bfile = path.join(work, 'backup-uji.db');
backupDatabase(db, bfile, DatabaseSync);
const restored = new DatabaseSync(bfile, { readOnly: true });
const restoreDiff = diff(before, snapshot(restored));
restored.close();
report.ujiBackupPulih = restoreDiff.length ? { ok: false, beda: restoreDiff } : { ok: true, file: bfile };

// 2-3. Migrasi pada salinan
const t0 = Date.now();
initSchema(db);
const mig = runMigrations(db, { backupDir: path.join(work, 'backups'), DatabaseSync, log: () => {} });
report.migrasi = { diterapkan: mig.applied, backupOtomatis: mig.backup, durasiMs: Date.now() - t0 };
// Jalankan ulang: harus tidak melakukan apa-apa (idempoten).
initSchema(db);
const again = runMigrations(db, { backupDir: path.join(work, 'backups'), DatabaseSync, log: () => {} });
report.jalanUlang = { diterapkan: again.applied, ok: again.applied.length === 0 };
db.close();
db = new DatabaseSync(copy, { readOnly: true });
const after = snapshot(db);
const integrity = Object.values(db.prepare('PRAGMA integrity_check').get())[0];
const fk = db.prepare('PRAGMA foreign_key_check').all().length;
// Pengisian kolom baru (bukti dari data lama)
const cnt = (sql) => { try { return db.prepare(sql).get().n; } catch { return null; } };
report.pengisianKolomBaru = {
  pesan_sumber_pelanggan: cnt("SELECT COUNT(*) AS n FROM messages WHERE source = 'customer'"),
  pesan_sumber_inbox: cnt("SELECT COUNT(*) AS n FROM messages WHERE source = 'inbox'"),
  pesan_sumber_blast: cnt("SELECT COUNT(*) AS n FROM messages WHERE source = 'blast'"),
  pesan_keluar_sumber_tidak_diketahui: cnt('SELECT COUNT(*) AS n FROM messages WHERE from_me = 1 AND source IS NULL'),
  pesan_dengan_id_kunci_wa: cnt('SELECT COUNT(*) AS n FROM messages WHERE wa_key IS NOT NULL'),
  kontak_respons_manusia_pertama: cnt('SELECT COUNT(*) AS n FROM contacts WHERE human_first_reply_at IS NOT NULL'),
  kontak_booking_terkonfirmasi_ada_waktu: cnt('SELECT COUNT(*) AS n FROM contacts WHERE booking_confirmed_at IS NOT NULL'),
  kontak_terjadwal_tanpa_waktu_tidak_diketahui: cnt("SELECT COUNT(*) AS n FROM contacts WHERE booking_status IN ('Terjadwal','Datang') AND booking_confirmed_at IS NULL"),
};
db.close();
const changes = diff(before, after);
report.integrity = integrity;
report.foreignKeyErrors = fk;
report.jumlahBaris = Object.fromEntries(Object.keys(before.counts).map((t) => [t, `${before.counts[t]} → ${after.counts[t]}`]));
report.dataLamaBerubah = changes;
report.sampelRiwayatLama = before.samples.first20.slice(0, 5);
report.hasil = !changes.length && integrity === 'ok' && report.ujiBackupPulih.ok && report.jalanUlang.ok ? 'LULUS' : 'GAGAL';
console.log(JSON.stringify(report, null, 2));
process.exit(report.hasil === 'LULUS' ? 0 : 1);
