#!/usr/bin/env node
/* ════════════════════════════════════════════════════════════════════════════
   SAFE — purge_floorplans.js
   Removes admin-uploaded floor plans from safe_data.db so the PWA Exit Map shows the
   official bundled SVGs (safe-alert/assets/floorplans/*.svg):
     DELETE FROM settings WHERE key LIKE 'floorplan_%';   -- floorplan_<floor> + floorplan_ver_<floor>

   Safety:
     1. Lists every stored plan first (floor, size, saved date). Nothing is deleted without --yes.
     2. Makes a full backup (backups/safe_data-<timestamp>-pre-floorplan-purge.db) with VACUUM INTO,
        which is consistent even while the server has the DB open.
     3. Deletes in ONE transaction.

   Usage (from C:\SAFE on Windows, or ~/SAFE on the VM):
     node tools/purge_floorplans.js          → list only (dry run)
     node tools/purge_floorplans.js --yes    → back up, then delete
   ════════════════════════════════════════════════════════════════════════════ */
'use strict';
const fs = require('fs');
const path = require('path');
let sqlite3;
try { sqlite3 = require('sqlite3'); }
catch (e) { console.error('sqlite3 is not installed. Run: npm install'); process.exit(1); }

const REPO = path.resolve(__dirname, '..');
const DB_PATH = path.join(REPO, 'safe_data.db');
const BACKUP_DIR = path.join(REPO, 'backups');
const DO_DELETE = process.argv.includes('--yes');

if (!fs.existsSync(DB_PATH)) { console.error('Database not found: ' + DB_PATH); process.exit(1); }
const db = new sqlite3.Database(DB_PATH, sqlite3.OPEN_READWRITE, err => {
  if (err) { console.error('Cannot open database: ' + err.message); process.exit(1); }
});
const all = (sql, p = []) => new Promise((ok, no) => db.all(sql, p, (e, r) => e ? no(e) : ok(r)));
const run = (sql, p = []) => new Promise((ok, no) => db.run(sql, p, function (e) { e ? no(e) : ok(this); }));

(async () => {
  try {
    const rows = await all("SELECT key, length(value) AS bytes, value FROM settings WHERE key LIKE 'floorplan_%' ORDER BY key");
    const plans = rows.filter(r => !r.key.startsWith('floorplan_ver_'));
    const vers  = Object.fromEntries(rows.filter(r => r.key.startsWith('floorplan_ver_'))
                    .map(r => [r.key.replace('floorplan_ver_', ''), r.value]));
    if (!rows.length) { console.log('No uploaded floor plans in the database. The Exit Map already uses the bundled SVGs.'); return; }

    console.log('Uploaded floor plans in safe_data.db:');
    for (const r of plans) {
      const floor = r.key.replace('floorplan_', '');
      console.log(`  ${floor.padEnd(7)} ${(r.bytes / 1024).toFixed(1).padStart(8)} KB   saved: ${vers[floor] || '(no date: legacy)'}`);
    }
    if (!DO_DELETE) { console.log('\nDry run. Re-run with --yes to back up the database and delete these records.'); return; }

    fs.mkdirSync(BACKUP_DIR, { recursive: true });
    const backup = path.join(BACKUP_DIR, `safe_data-${new Date().toISOString().replace(/[:.]/g, '-')}-pre-floorplan-purge.db`);
    await run('VACUUM INTO ?', [backup]);
    console.log('\nBackup saved: ' + backup);

    await run('BEGIN IMMEDIATE');
    const res = await run("DELETE FROM settings WHERE key LIKE 'floorplan_%'");
    await run('COMMIT');
    console.log(`Deleted ${res.changes} record(s). The Exit Map now shows the official SVG floor plans.`);
  } catch (e) {
    try { await run('ROLLBACK'); } catch (_) {}
    console.error('Failed: ' + e.message);
    process.exitCode = 1;
  } finally {
    db.close();
  }
})();
