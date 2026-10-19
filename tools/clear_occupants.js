#!/usr/bin/env node
/* ════════════════════════════════════════════════════════════════════════════
   SAFE — clear_occupants.js
   Permanently deletes ALL occupant data from safe_data.db:
     DELETE FROM settings WHERE key LIKE 'occupant_%';    -- registered occupants
     DELETE FROM settings WHERE key LIKE 'headcount_%';   -- Safe / Need Help responses
     DELETE FROM settings WHERE key LIKE 'devtoken_%';    -- device links (phones must re-register)

   Safety:
     1. Makes a full backup first (backups/safe_data-<timestamp>.db) using SQLite's
        VACUUM INTO, which is consistent even while the server has the DB open.
     2. Runs the three deletes in ONE transaction (all or nothing).
     3. Prints the counts before and after so you can confirm occupants = 0.

   Usage (from C:\SAFE, on Windows):
     node tools/clear_occupants.js            → shows counts and asks you to type YES
     node tools/clear_occupants.js --yes      → no prompt
   Tip: stop the local API server first (Ctrl+C) for the cleanest run.
   ════════════════════════════════════════════════════════════════════════════ */
'use strict';
const fs = require('fs');
const path = require('path');
const REPO = path.resolve(__dirname, '..');
const readline = require('readline');
let sqlite3;
try { sqlite3 = require('sqlite3'); }
catch (e) { console.error('sqlite3 is not installed. Run: npm install'); process.exit(1); }

const DB_PATH = path.join(REPO, 'safe_data.db');
const BACKUP_DIR = path.join(REPO, 'backups');
const PATTERNS = ['occupant_%', 'headcount_%', 'devtoken_%'];

const db = new sqlite3.Database(DB_PATH, sqlite3.OPEN_READWRITE, err => {
  if (err) { console.error(`Cannot open ${DB_PATH}: ${err.message}`); process.exit(1); }
});
db.configure('busyTimeout', 10000);
const run = (sql, p = []) => new Promise((ok, no) => db.run(sql, p, function (e) { e ? no(e) : ok(this); }));
const get = (sql, p = []) => new Promise((ok, no) => db.get(sql, p, (e, r) => e ? no(e) : ok(r)));

async function counts() {
  const out = {};
  for (const p of PATTERNS) out[p] = (await get('SELECT COUNT(*) AS n FROM settings WHERE key LIKE ?', [p])).n;
  return out;
}
function ask(q) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise(res => rl.question(q, a => { rl.close(); res(a.trim()); }));
}

(async () => {
  try {
    const before = await counts();
    console.log('Before:', before);
    if (!process.argv.includes('--yes')) {
      const a = await ask('This permanently deletes ALL occupants, responses and device links. Type YES to continue: ');
      if (a !== 'YES') { console.log('Cancelled — nothing changed.'); return; }
    }
    fs.mkdirSync(BACKUP_DIR, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const backup = path.join(BACKUP_DIR, `safe_data-${stamp}.db`);
    await run('VACUUM INTO ?', [backup]);
    console.log('Backup written:', backup);

    await run('BEGIN IMMEDIATE');
    let removed = 0;
    for (const p of PATTERNS) removed += (await run('DELETE FROM settings WHERE key LIKE ?', [p])).changes;
    await run('COMMIT');

    const after = await counts();
    console.log(`Deleted ${removed} row(s). After:`, after);
    console.log(after['occupant_%'] === 0 ? '✓ Total occupants is now 0.' : '✗ Occupants remain — check the output above.');
  } catch (e) {
    try { await run('ROLLBACK'); } catch (_) {}
    console.error('Failed — nothing was deleted:', e.message);
    process.exitCode = 1;
  } finally {
    db.close();
  }
})();
