#!/usr/bin/env node
/* ════════════════════════════════════════════════════════════════════════════
   SAFE — seed_occupants.js
   Inserts dummy occupant profiles straight into safe_data.db (settings table,
   key `occupant_<student_id>`), the same shape POST /api/pwa/register stores.
   Writing to SQLite directly means the public register route — and its per-IP
   rate limiter — is never touched.

   Generated accounts (n = 1 … 100):
     Name        Tester 01 … Tester 100
     Student ID  SAFE-2026-001 … SAFE-2026-100      → key occupant_SAFE-2026-XXX
     Contact     0900-000-0001 … 0900-000-0100
     Role        Student
     Department  College of Computer Studies (CCS)
     Building    Saint Benedict Hall
     Floor       Ground → 5th Floor, evenly split (20 per floor)
     Consent     true (RA 10173)

   Usage (from C:\SAFE):
     node seed_occupants.js              → insert / refresh the 100 test accounts
     node seed_occupants.js --dry-run    → print what would be inserted, write nothing
     node seed_occupants.js --remove     → delete ONLY keys LIKE 'occupant_SAFE-2026-%'
                                           (plus their headcount records)
   Re-running the seed overwrites the same 100 keys — it never duplicates.
   ════════════════════════════════════════════════════════════════════════════ */
'use strict';
const path = require('path');
let sqlite3;
try { sqlite3 = require('sqlite3'); }
catch (e) { console.error('sqlite3 is not installed. Run: npm install'); process.exit(1); }

const DB_PATH = path.join(__dirname, 'safe_data.db');
const args = process.argv.slice(2);
const has = f => args.includes(f);

const TOTAL      = 100;
const ID_PREFIX  = 'SAFE-2026-';
const KEY_PREFIX = `occupant_${ID_PREFIX}`;
// Floor values exactly as the PWA register pills / dashboard filters store them.
const FLOORS = ['Ground Floor', '2nd Floor', '3rd Floor', '4th Floor', '5th Floor'];

const pad = (n, w) => String(n).padStart(w, '0');

function makeOccupant(n) {                     // n = 1 … 100
  return {
    name:           `Tester ${pad(n, 2)}`,                   // Tester 01 … Tester 100
    student_id:     `${ID_PREFIX}${pad(n, 3)}`,              // SAFE-2026-001 … SAFE-2026-100
    contact_number: `0900-000-${pad(n, 4)}`,                 // 0900-000-0001 … 0900-000-0100
    role:           'Student',
    department:     'College of Computer Studies (CCS)',
    floor:          FLOORS[Math.floor((n - 1) / (TOTAL / FLOORS.length))] || '2nd Floor',  // 1–20 Ground … 81–100 5th
    building:       'Saint Benedict Hall',
    consent:        true,
    consent_ts:     new Date().toISOString(),
    seed:           true,
  };
}

const db = new sqlite3.Database(DB_PATH, sqlite3.OPEN_READWRITE, err => {
  if (err) { console.error(`Cannot open ${DB_PATH}: ${err.message}`); process.exit(1); }
});
db.configure('busyTimeout', 8000);            // the API server may be running — wait for its writes
const run = (sql, p = []) => new Promise((ok, no) => db.run(sql, p, function (e) { e ? no(e) : ok(this); }));
const all = (sql, p = []) => new Promise((ok, no) => db.all(sql, p, (e, r) => e ? no(e) : ok(r)));

(async () => {
  try {
    await run('CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT)');

    if (has('--remove')) {
      const rows = await all('SELECT key FROM settings WHERE key LIKE ?', [`${KEY_PREFIX}%`]);
      await run('BEGIN');
      for (const r of rows) {
        const id = r.key.slice('occupant_'.length);
        await run('DELETE FROM settings WHERE key = ?', [r.key]);
        await run('DELETE FROM settings WHERE key = ?', [`headcount_${id}`]);
      }
      await run('COMMIT');
      console.log(`Removed ${rows.length} seeded occupant(s) (keys LIKE '${KEY_PREFIX}%').`);
      return;
    }

    const people = Array.from({ length: TOTAL }, (_, i) => makeOccupant(i + 1));

    if (has('--dry-run')) {
      console.table([...people.slice(0, 3), ...people.slice(-2)].map(p =>
        ({ name: p.name, student_id: p.student_id, contact: p.contact_number, floor: p.floor })));
      console.log(`(dry run) would write ${people.length} occupants as ${KEY_PREFIX}001 … ${KEY_PREFIX}${pad(TOTAL, 3)} — nothing written.`);
      return;
    }

    await run('BEGIN');
    for (const p of people) {
      await run('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)', [`occupant_${p.student_id}`, JSON.stringify(p)]);
    }
    await run('COMMIT');

    const byFloor = people.reduce((m, p) => (m[p.floor] = (m[p.floor] || 0) + 1, m), {});
    const [{ n }] = await all("SELECT COUNT(*) AS n FROM settings WHERE key LIKE 'occupant_%'");
    console.log(`Seeded ${people.length} test occupants (Tester 01 … Tester ${TOTAL}) into ${DB_PATH}`);
    console.log('  by floor:', byFloor);
    console.log(`  total registered occupants now: ${n}`);
    console.log('Undo anytime with:  node seed_occupants.js --remove');
  } catch (e) {
    try { await run('ROLLBACK'); } catch (_) {}
    console.error('Seeding failed:', e.message);
    process.exitCode = 1;
  } finally {
    db.close();
  }
})();
