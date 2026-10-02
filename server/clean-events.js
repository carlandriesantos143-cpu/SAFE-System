// server/clean-events.js — SAFE pre-defense cleanup of the earthquake_events table.
//
// What it does (in one transaction):
//   1. Exports EVERY row of earthquake_events to server/earthquake_events_backup_<N>.csv
//   2. Deletes all rows and resets the AUTOINCREMENT sequence (next event = #1)
//   3. Optional: re-imports only REAL recorded triggers that pass sanity checks
//      (all peaks >= 0, max peak >= --min-peak, has a duration, on/after --keep-valid-since)
//      — original timestamps and peaks are kept; nothing is invented.
//   4. Prints a verification log.
//
// Usage (on the VM, from the repo root):
//   node server/clean-events.js --dry-run                          # preview only, no changes
//   node server/clean-events.js --yes                              # backup + empty table
//   node server/clean-events.js --yes --keep-valid-since=2026-07-01 --min-peak=1.0
//   SAFE_DB=/path/to/safe_data.db node server/clean-events.js ...  # custom DB path
//
// Tip: stop the API (or run during a quiet moment) so no new event lands mid-cleanup.
// Rollback: the CSV holds every original column (id, timestamp, peak_x, peak_y, peak_z, duration_s, event_num).

const path    = require('path');
const fs      = require('fs');
const sqlite3 = require('sqlite3');

const args    = Object.fromEntries(process.argv.slice(2).map(a => {
  const [k, v] = a.replace(/^--/, '').split('='); return [k, v === undefined ? true : v];
}));
const DRY     = !!args['dry-run'];
const YES     = !!args.yes;
const SINCE   = typeof args['keep-valid-since'] === 'string' ? args['keep-valid-since'] : null;
const MINPEAK = args['min-peak'] !== undefined ? parseFloat(args['min-peak']) : 1.0;
const DB_PATH = process.env.SAFE_DB || path.join(__dirname, '..', 'safe_data.db');

if (!DRY && !YES) {
  console.error('Refusing to modify the database without --yes (or use --dry-run to preview).');
  process.exit(1);
}
if (SINCE && !/^\d{4}-\d{2}-\d{2}$/.test(SINCE)) { console.error('--keep-valid-since must be YYYY-MM-DD'); process.exit(1); }
if (!Number.isFinite(MINPEAK) || MINPEAK < 0) { console.error('--min-peak must be a number >= 0'); process.exit(1); }
if (!fs.existsSync(DB_PATH)) { console.error('Database not found:', DB_PATH); process.exit(1); }

const db  = new sqlite3.Database(DB_PATH);
const all = (sql, p = []) => new Promise((ok, no) => db.all(sql, p, (e, r) => e ? no(e) : ok(r)));
const run = (sql, p = []) => new Promise((ok, no) => db.run(sql, p, function (e) { e ? no(e) : ok(this); }));

const csvCell = v => {
  if (v === null || v === undefined) return '';
  const s = String(v);
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
};
const isValid = r => {
  const px = +r.peak_x, py = +r.peak_y, pz = +r.peak_z;
  return [px, py, pz].every(Number.isFinite) && px >= 0 && py >= 0 && pz >= 0 &&
         Math.max(px, py, pz) >= MINPEAK && r.duration_s !== null &&
         (!SINCE || String(r.timestamp) >= SINCE);
};

(async () => {
  try {
    db.configure('busyTimeout', 10000);
    const rows = await all('SELECT id, timestamp, peak_x, peak_y, peak_z, duration_s, event_num FROM earthquake_events ORDER BY id ASC');
    const keep = SINCE ? rows.filter(isValid).sort((a, b) => String(a.timestamp).localeCompare(String(b.timestamp))) : [];
    const backup = path.join(__dirname, `earthquake_events_backup_${rows.length}.csv`);

    console.log('── SAFE clean-events ─────────────────────────────');
    console.log('Database        :', DB_PATH);
    console.log('Rows found      :', rows.length);
    console.log('Re-import rule  :', SINCE ? `real rows since ${SINCE}, peaks >= 0, max >= ${MINPEAK} m/s², has duration` : 'none (table left empty)');
    console.log('Rows to keep    :', keep.length);
    if (DRY) { console.log('\nDRY RUN — nothing written. Re-run with --yes to apply.'); return db.close(); }

    // 1) Backup first — abort everything if the CSV can't be written.
    const header = ['id', 'timestamp', 'peak_x', 'peak_y', 'peak_z', 'duration_s', 'event_num'];
    const csv = [header.join(',')].concat(rows.map(r => header.map(k => csvCell(r[k])).join(','))).join('\n') + '\n';
    fs.writeFileSync(backup, csv, { flag: 'wx' });   // 'wx' = never overwrite an existing backup
    const written = fs.readFileSync(backup, 'utf8').trim().split('\n').length - 1;
    if (written !== rows.length) throw new Error(`backup row mismatch (${written} vs ${rows.length})`);

    // 2–3) Purge, reset sequence, optional re-import — all-or-nothing.
    await run('BEGIN IMMEDIATE');
    try {
      await run('DELETE FROM earthquake_events');
      await run("DELETE FROM sqlite_sequence WHERE name = 'earthquake_events'");
      for (const r of keep)
        await run('INSERT INTO earthquake_events (timestamp, peak_x, peak_y, peak_z, duration_s, event_num) VALUES (?,?,?,?,?,?)',
                  [r.timestamp, r.peak_x, r.peak_y, r.peak_z, r.duration_s, r.event_num]);
      await run('COMMIT');
    } catch (e) { await run('ROLLBACK').catch(() => {}); throw e; }

    // 4) Verification
    const [{ n }]  = await all('SELECT COUNT(*) AS n FROM earthquake_events');
    const seq      = await all("SELECT seq FROM sqlite_sequence WHERE name = 'earthquake_events'");
    const [{ neg }] = await all('SELECT COUNT(*) AS neg FROM earthquake_events WHERE MIN(peak_x, peak_y, peak_z) < 0');
    console.log('\n✓ Backup written :', backup, `(${written} rows)`);
    console.log('✓ Rows now       :', n, n === keep.length ? '(matches plan)' : '(MISMATCH!)');
    console.log('✓ Sequence       :', seq.length ? `next id = ${seq[0].seq + 1}` : 'reset (next id = 1)');
    console.log('✓ Negative peaks :', neg);
    console.log('──────────────────────────────────────────────────');
    db.close();
    process.exit(n === keep.length ? 0 : 2);
  } catch (e) {
    console.error('✗ Cleanup failed — database unchanged if the error happened before COMMIT:', e.message);
    db.close(); process.exit(1);
  }
})();
