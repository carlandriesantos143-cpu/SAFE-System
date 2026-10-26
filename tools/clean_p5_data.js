#!/usr/bin/env node
/* ════════════════════════════════════════════════════════════════════════════
   SAFE — clean_p5_data.js   (audit blueprint Phase 5: data cleanup)
   1. Deletes the five legacy floor-plan rows saved under URL-encoded keys
      ("floorplan_Ground%20Floor" … "floorplan_5th%20Floor"). Nothing reads them since the
      floor keys became ground / 2nd / 3rd / 4th / 5th.
   2. Replaces settings.building_info with the normalized record below (+ updated_at).

   Safety:
     - Dry run unless --yes. --dry-run prints exactly what would change.
     - Before any write: copies safe_data.db (+ -wal and -shm when present) to
       backups/safe_data-pre-p5-<timestamp>.db[-wal|-shm], then opens the copy read-only and runs
       PRAGMA integrity_check. If the copy or the check fails, the script stops with nothing changed.
     - Refuses to run while the database looks busy (WAL written in the last 2 minutes);
       stop the local API server first, or pass --force if you are sure nothing is writing.
     - Delete + update + verification run in ONE transaction (BEGIN IMMEDIATE … COMMIT). Any failed
       check rolls everything back.
     - The LIKE pattern escapes "_" and "%" so only keys ending in the literal text "%20Floor" match;
       normalized keys (floorplan_ground, floorplan_ver_ground, …) are counted before and after and
       must be unchanged.

   Usage (from C:\SAFE on Windows, or ~/SAFE on the VM):
     node tools/clean_p5_data.js --dry-run   → preview only (also the default with no flag)
     node tools/clean_p5_data.js --yes       → back up, then clean
   Restart the API server afterwards so it reloads the building name.
   Driver: Node's built-in node:sqlite when available (Node 22.13+), else the sqlite3 package.
   ════════════════════════════════════════════════════════════════════════════ */
'use strict';
const fs = require('fs');
const path = require('path');
const { textField } = require('../server/lib/sanitize');   // same field rules as POST /api/manage/building

const REPO       = path.resolve(__dirname, '..');
const DB_PATH    = path.join(REPO, 'safe_data.db');
const BACKUP_DIR = path.join(REPO, 'backups');
const args   = process.argv.slice(2);
const YES    = args.includes('--yes');
const DRY    = args.includes('--dry-run') || !YES;
const FORCE  = args.includes('--force');
const BUSY_MS = 2 * 60 * 1000;

// Literal "%20Floor" suffix after "floorplan_"; never a version stamp row.
const LEGACY_WHERE = "key LIKE 'floorplan\\_%\\%20Floor' ESCAPE '\\' AND key NOT LIKE 'floorplan\\_ver\\_%' ESCAPE '\\'";
const NORMAL_KEYS  = ['ground', '2nd', '3rd', '4th', '5th'].flatMap(f => [`floorplan_${f}`, `floorplan_ver_${f}`]);

const BUILDING = {
  name:     'Saint Benedict Hall',
  address:  '120 McArthur Highway, Valenzuela City, Metro Manila',
  drrmo:    'Ground Floor Security Post / Campus Safety Office',
  assembly: 'Open Grounds & Parking Area of Tamaraw Building (Tamaraw Hills)',
};
const LIMITS = { name: 80, address: 160, drrmo: 160, assembly: 160 };

// ── Driver: node:sqlite (sync) or sqlite3 (async), behind one async interface ──
/**
 * @param {string} file
 * @param {{readOnly?: boolean}} [o]
 * @returns {Promise<{all: Function, get: Function, run: Function, close: Function, driver: string}>}
 */
async function openDb(file, o = {}) {
  try {
    const origEmit = process.emitWarning;                  // hide the one-line ExperimentalWarning
    process.emitWarning = (w, ...r) => (String(w).includes('SQLite') ? undefined : origEmit.call(process, w, ...r));
    const { DatabaseSync } = require('node:sqlite');
    process.emitWarning = origEmit;
    const db = new DatabaseSync(file, { readOnly: !!o.readOnly });
    db.exec('PRAGMA busy_timeout=5000');
    return {
      driver: 'node:sqlite',
      all:   async (sql, p = []) => db.prepare(sql).all(...p),
      get:   async (sql, p = []) => db.prepare(sql).get(...p),
      run:   async (sql, p = []) => db.prepare(sql).run(...p).changes,
      close: async () => db.close(),
    };
  } catch (e) {
    if (e && e.code !== 'ERR_UNKNOWN_BUILTIN_MODULE' && !/node:sqlite/.test(e.message)) throw e;
  }
  let sqlite3;
  try { sqlite3 = require('sqlite3'); }
  catch (e) { throw new Error('No SQLite driver: use Node 22.13+ (node:sqlite) or run npm install (sqlite3).'); }
  const db = await new Promise((ok, no) => {
    const d = new sqlite3.Database(file, o.readOnly ? sqlite3.OPEN_READONLY : sqlite3.OPEN_READWRITE, e => e ? no(e) : ok(d));
  });
  db.configure('busyTimeout', 5000);
  return {
    driver: 'sqlite3',
    all:   (sql, p = []) => new Promise((ok, no) => db.all(sql, p, (e, r) => e ? no(e) : ok(r))),
    get:   (sql, p = []) => new Promise((ok, no) => db.get(sql, p, (e, r) => e ? no(e) : ok(r))),
    run:   (sql, p = []) => new Promise((ok, no) => db.run(sql, p, function (e) { e ? no(e) : ok(this.changes); })),
    close: () => new Promise(ok => db.close(() => ok())),
  };
}

/** Validates BUILDING with the server's rules and returns the JSON to store. */
function buildingRecord() {
  const out = {};
  for (const [k, n] of Object.entries(LIMITS)) {
    const f = textField(BUILDING[k], n);
    if (f.error || !f.value) throw new Error(`building_info.${k} ${f.error || 'is empty'}`);
    if (f.value !== BUILDING[k]) throw new Error(`building_info.${k} contains characters the server strips (< > " \`)`);
    out[k] = f.value;
  }
  out.updated_at = new Date().toISOString();
  return out;
}

/**
 * Copies the database files, then checks that the copy opens and passes integrity_check.
 * @returns {Promise<string[]>} Paths written.
 */
async function backup(stamp) {
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  const base = path.join(BACKUP_DIR, `safe_data-pre-p5-${stamp}.db`);
  const written = [];
  for (const suffix of ['', '-wal', '-shm']) {
    const src = DB_PATH + suffix;
    if (!fs.existsSync(src)) continue;
    fs.copyFileSync(src, base + suffix, fs.constants.COPYFILE_EXCL);
    if (fs.statSync(base + suffix).size !== fs.statSync(src).size) throw new Error(`size mismatch copying ${path.basename(src)}`);
    written.push(base + suffix);
  }
  const copy = await openDb(base, { readOnly: true });
  try {
    const ic = await copy.get('PRAGMA integrity_check');
    const verdict = ic && Object.values(ic)[0];
    if (verdict !== 'ok') throw new Error(`backup integrity_check: ${verdict}`);
    const n = (await copy.get("SELECT COUNT(*) AS n FROM settings WHERE key='building_info'")).n;
    if (n !== 1) throw new Error('backup has no building_info row');
  } finally { await copy.close(); }
  return written;
}

const countNormal = async db => (await db.get(
  `SELECT COUNT(*) AS n FROM settings WHERE key IN (${NORMAL_KEYS.map(() => '?').join(',')})`, NORMAL_KEYS)).n;

(async () => {
  if (args.includes('--yes') && args.includes('--dry-run')) { console.error('Use either --dry-run or --yes, not both.'); process.exit(2); }
  if (!fs.existsSync(DB_PATH)) { console.error('Database not found: ' + DB_PATH); process.exit(1); }

  const record = buildingRecord();
  const db = await openDb(DB_PATH, { readOnly: DRY });
  let inTx = false;
  try {
    const legacy = await db.all(`SELECT key, length(value) AS bytes FROM settings WHERE ${LEGACY_WHERE} ORDER BY key`);
    const normalBefore = await countNormal(db);
    const cur = await db.get("SELECT value FROM settings WHERE key='building_info'");

    console.log(`SAFE Phase 5 cleanup · ${DRY ? 'DRY RUN (nothing will change)' : 'EXECUTE'} · driver ${db.driver}`);
    console.log(`Database: ${DB_PATH}\n`);
    console.log(`Legacy floor-plan rows to delete: ${legacy.length}`);
    legacy.forEach(r => console.log(`  - ${r.key.padEnd(28)} ${(r.bytes / 1024).toFixed(1).padStart(7)} KB`));
    console.log(`Normalized floor-plan rows (kept): ${normalBefore}`);
    console.log('\nbuilding_info now:\n  ' + (cur ? cur.value : '(none)'));
    console.log('building_info after:\n  ' + JSON.stringify(record));

    if (DRY) { console.log('\nDry run complete. Re-run with --yes to back up and apply.'); return; }

    const walAge = fs.existsSync(DB_PATH + '-wal') ? Date.now() - fs.statSync(DB_PATH + '-wal').mtimeMs : Infinity;
    if (walAge < BUSY_MS && !FORCE) {
      throw new Error(`the database was written ${Math.round(walAge / 1000)} s ago. Stop the API server, or re-run with --force.`);
    }

    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    let files;
    try { files = await backup(stamp); }
    catch (e) { throw new Error(`backup failed, nothing changed: ${e.message}`); }
    console.log('\nBackup (verified, integrity_check = ok):');
    files.forEach(f => console.log('  ' + path.relative(REPO, f)));

    await db.run('BEGIN IMMEDIATE'); inTx = true;
    const deleted = await db.run(`DELETE FROM settings WHERE ${LEGACY_WHERE}`);
    await db.run("INSERT OR REPLACE INTO settings (key, value) VALUES ('building_info', ?)", [JSON.stringify(record)]);
    // verify inside the transaction; any mismatch rolls back
    const left = (await db.get(`SELECT COUNT(*) AS n FROM settings WHERE ${LEGACY_WHERE}`)).n;
    const pctLeft = (await db.get("SELECT COUNT(*) AS n FROM settings WHERE key LIKE '%\\%20Floor' ESCAPE '\\'")).n;
    const normalAfter = await countNormal(db);
    const stored = JSON.parse((await db.get("SELECT value FROM settings WHERE key='building_info'")).value);
    if (deleted !== legacy.length) throw new Error(`deleted ${deleted} rows, expected ${legacy.length}`);
    if (left !== 0 || pctLeft !== 0) throw new Error(`${pctLeft} "%20Floor" row(s) still present`);
    if (normalAfter !== normalBefore) throw new Error(`normalized floor-plan rows changed ${normalBefore} → ${normalAfter}`);
    if (JSON.stringify(stored) !== JSON.stringify(record)) throw new Error('building_info read-back does not match');
    await db.run('COMMIT'); inTx = false;

    const ic = Object.values(await db.get('PRAGMA quick_check'))[0];
    console.log('\nVerification:');
    console.log(`  Rows deleted:                  ${deleted}`);
    console.log(`  Remaining "%20Floor" keys:     ${pctLeft}`);
    console.log(`  Normalized floor-plan rows:    ${normalBefore} → ${normalAfter} (unchanged)`);
    console.log(`  quick_check:                   ${ic}`);
    console.log(`  building_info:                 ${JSON.stringify(stored)}`);
    console.log('\nDone. Restart the API server so it reloads the building name.');
  } catch (e) {
    if (inTx) { try { await db.run('ROLLBACK'); console.error('Rolled back: no rows were changed.'); } catch (_) {} }
    console.error('Failed: ' + e.message);
    process.exitCode = 1;
  } finally {
    await db.close();
  }
})();
