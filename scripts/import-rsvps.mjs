import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');
const inputPath = process.argv[2];
const dbPath = process.env.DB_PATH
  ? path.resolve(process.env.DB_PATH)
  : path.join(projectRoot, 'data', 'wedding_rsvps.sqlite');

if (!inputPath) {
  console.error('Usage: node scripts/import-rsvps.mjs <export.json|export.csv>');
  process.exit(1);
}

const raw = fs.readFileSync(inputPath, 'utf8').replace(/^\uFEFF/, '');
let records = [];

if (inputPath.endsWith('.json')) {
  const parsed = JSON.parse(raw);
  records = Array.isArray(parsed) ? parsed : parsed.results || parsed.rows || [];
} else if (inputPath.endsWith('.csv')) {
  const lines = raw.split(/\r?\n/).filter(Boolean);
  const headers = lines[0].split(',').map(h => h.trim().replace(/^"|"$/g, ''));
  for (const line of lines.slice(1)) {
    const cols = line.split(',').map(c => c.trim().replace(/^"|"$/g, ''));
    const obj = Object.fromEntries(headers.map((h, idx) => [h, cols[idx]]));
    records.push(obj);
  }
} else {
  console.error('Unsupported file type. Use .json or .csv');
  process.exit(1);
}

fs.mkdirSync(path.dirname(dbPath), { recursive: true });
const db = new DatabaseSync(dbPath);
db.exec(`
  CREATE TABLE IF NOT EXISTS wedding_rsvps (
    receipt_id TEXT PRIMARY KEY NOT NULL,
    guest_name TEXT NOT NULL CHECK(length(guest_name) BETWEEN 1 AND 50),
    party_size INTEGER NOT NULL CHECK(party_size BETWEEN 1 AND 999),
    submitted_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
`);

const stmt = db.prepare(`
  INSERT INTO wedding_rsvps(receipt_id, guest_name, party_size, submitted_at, updated_at)
  VALUES (?, ?, ?, COALESCE(?, CURRENT_TIMESTAMP), COALESCE(?, CURRENT_TIMESTAMP))
  ON CONFLICT(receipt_id) DO UPDATE SET
    guest_name = excluded.guest_name,
    party_size = excluded.party_size,
    updated_at = CASE WHEN excluded.updated_at > wedding_rsvps.updated_at THEN excluded.updated_at ELSE wedding_rsvps.updated_at END
`);

let imported = 0;
for (const r of records) {
  const receipt_id = String(r.receipt_id || '').trim();
  const guest_name = String(r.guest_name || '').trim();
  const party_size = Number(r.party_size);
  if (!receipt_id || !guest_name || !Number.isInteger(party_size) || party_size < 1) continue;
  stmt.run(receipt_id, guest_name, party_size, r.submitted_at || null, r.updated_at || null);
  imported++;
}

const summary = db.prepare('SELECT COUNT(*) AS count, COALESCE(SUM(party_size), 0) AS total FROM wedding_rsvps').get();
console.log(`Imported/merged ${imported} rows into ${dbPath}. Total submissions: ${summary.count}, total guests: ${summary.total}.`);
