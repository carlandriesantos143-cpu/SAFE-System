/**
 * @file config/db.js
 * @description SQLite connection and the three promise helpers every module uses.
 *
 * Opens safe_data.db in WAL mode (readers never block the 5 Hz MQTT writer) and makes sure the
 * audit_log table exists. All queries in the system go through dbAll / dbRun / dbChanges with
 * `?` placeholders (prepared parameters), never string concatenation of user input.
 * If the sqlite3 package is missing, the helpers resolve empty results instead of crashing, so the
 * alert server can still boot.
 */
const { DB_PATH } = require('./env');
// ── SQLite ──────────────────────────────────────────────────────────────────
let db;
try {
  const sqlite3 = require('sqlite3').verbose();
  db = new sqlite3.Database(DB_PATH, err => {
    if (err) console.error('[DB] Cannot open:', err.message);
    else     console.log('[DB] Connected →', DB_PATH);
  });
  // Concurrency + latency tuning (5Hz MQTT writes vs 1Hz dashboard reads)
  // Schema + tuning must run in order: serialize() guarantees the audit_log
  // table exists before its index (avoids a boot-time "no such table" crash),
  // and each callback swallows errors so a DDL hiccup never kills the process.
  db.serialize(() => {
    db.run('PRAGMA journal_mode=WAL');    // readers don't block the writer
    db.run('PRAGMA synchronous=NORMAL');  // safe w/ WAL, less fsync stall
    db.run('PRAGMA busy_timeout=3000');   // wait on a lock instead of throwing SQLITE_BUSY
    // Finding J — accountability trail (DPA RA 10173)
    db.run('CREATE TABLE IF NOT EXISTS audit_log (id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT, username TEXT, role TEXT, action TEXT, route TEXT, method TEXT, ip TEXT, detail TEXT)',
      e => { if (e) console.warn('[DB] audit_log create:', e.message); });
    db.run('CREATE INDEX IF NOT EXISTS idx_audit_ts ON audit_log(ts)',
      e => { if (e) console.warn('[DB] audit_log index:', e.message); });
  });
} catch(e) {
  console.warn('[DB] sqlite3 not found — run: npm install sqlite3');
}

/**
 * Runs a SELECT and resolves every row.
 * @param {string} sql      SQL with `?` placeholders.
 * @param {Array}  [params] Values bound to the placeholders.
 * @returns {Promise<object[]>} Rows (empty array when there are none or the DB is unavailable).
 */
function dbAll(sql, params=[]) {
  return new Promise((ok, fail) => {
    if (!db) return ok([]);
    db.all(sql, params, (err, rows) => err ? fail(err) : ok(rows||[]));
  });
}

/**
 * Runs an INSERT / UPDATE / DELETE / DDL statement.
 * @param {string} sql      SQL with `?` placeholders.
 * @param {Array}  [params] Values bound to the placeholders.
 * @returns {Promise<void>} Rejects with the SQLite error on failure.
 */
function dbRun(sql, params=[]) {
  return new Promise((ok, fail) => {
    if (!db) return ok();
    db.run(sql, params, err => err ? fail(err) : ok());
  });
}

/**
 * Same as dbRun but resolves the number of rows the statement changed.
 * Used where the caller reports counts (retention purge, unbound phones, removed push tokens).
 * @param {string} sql      SQL with `?` placeholders.
 * @param {Array}  [params] Values bound to the placeholders.
 * @returns {Promise<number>} Affected row count (0 when the DB is unavailable).
 */
// like dbRun but resolves the number of affected rows (for purge reporting)
function dbChanges(sql, params=[]) {
  return new Promise((ok, fail) => {
    if (!db) return ok(0);
    db.run(sql, params, function (err) { err ? fail(err) : ok(this.changes || 0); });
  });
}

/**
 * Tells whether the sqlite3 driver loaded (reported as `db` by GET /api/heartbeat).
 * @returns {boolean}
 */
const hasDb = () => !!db;

module.exports = { dbAll, dbRun, dbChanges, hasDb };
