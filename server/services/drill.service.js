/**
 * @file services/drill.service.js
 * @description Durable earthquake-drill history (RFC review, Option C): the drill_log table, live capture
 * of every drill from the node's mode edges, the All-Clear headcount snapshot, and the read query for
 * GET /api/drills.
 *
 * Why a table of its own: drills never produce seismic events (the firmware stops reading the ADXL345 in
 * DRILL mode), so earthquake_events stays strictly sensor-detected. Before this, a drill left only a
 * 30-day trace in sensor_readings and an audit row without start/stop detail.
 *
 * Data rules
 * - Times are ISO 8601 UTC (like audit_log); the dashboard shows them in Asia/Manila.
 * - Fill-once / append-only: rows are never deleted, and the identity columns (started_at, source,
 *   initiated_by, is_reconstructed) can never be rewritten (enforced by SQLite triggers). Live updates only
 *   fill columns that are still NULL (ended_at / duration_s when the drill stops, the All-Clear snapshot).
 * - RA 10173: only aggregate headcount numbers are stored (responded / safe / help / registered_total);
 *   initiated_by is the signed-in admin's username, already recorded in audit_log.
 */
const { dbAll, dbRun } = require('../config/db');

/** Schema, created idempotently at boot (api.js) and by server/backfill-drills.js. */
const DRILL_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS drill_log (
     id               INTEGER PRIMARY KEY AUTOINCREMENT,
     started_at       TEXT NOT NULL,
     ended_at         TEXT,
     duration_s       REAL,
     source           TEXT NOT NULL CHECK (source IN ('dashboard', 'node button')),
     initiated_by     TEXT,
     allclear_at      TEXT,
     responded        INTEGER,
     safe             INTEGER,
     help             INTEGER,
     registered_total INTEGER,
     is_reconstructed BOOLEAN NOT NULL DEFAULT 0 CHECK (is_reconstructed IN (0, 1))
   )`,
  'CREATE INDEX IF NOT EXISTS idx_drill_started ON drill_log(started_at)',
  `CREATE TRIGGER IF NOT EXISTS drill_log_no_delete BEFORE DELETE ON drill_log
     BEGIN SELECT RAISE(ABORT, 'drill_log is append-only'); END`,
  `CREATE TRIGGER IF NOT EXISTS drill_log_fixed_identity
     BEFORE UPDATE OF started_at, source, initiated_by, is_reconstructed ON drill_log
     BEGIN SELECT RAISE(ABORT, 'drill_log identity columns are write-once'); END`,
];

/** Seconds between a dashboard POST /api/cmd/drill and the node's DRILL edge that still count as "dashboard". */
const CMD_WINDOW_MS = 15000;
/** A drill whose All-Clear never came is not attached to a later All-Clear (same cap as the incident window). */
const ALLCLEAR_WINDOW_MS = 6 * 3600 * 1000;

let ready = null;
/**
 * Creates the table, index and integrity triggers once per process.
 * @returns {Promise<void>}
 */
function ensureDrillLog() {
  if (!ready) {
    ready = DRILL_SCHEMA.reduce((p, sql) => p.then(() => dbRun(sql)), Promise.resolve())
      .then(() => console.log('[DRILL] drill_log ready'))
      .catch(e => { ready = null; console.warn('[DRILL] drill_log create:', e.message); });
  }
  return ready;
}

// Every write goes through one queue: MQTT messages are handled concurrently, and a fast
// DRILL → MONITORING bounce must never close the row before it was opened.
let queue = Promise.resolve();
/**
 * @param {function(): Promise<*>} task
 * @returns {Promise<*>}
 */
function serial(task) {
  const run = queue.then(() => ensureDrillLog()).then(task);
  queue = run.catch(e => console.warn('[DRILL]', e.message));
  return run;
}

let lastCommand = null;   // { user, active, at } from the most recent dashboard POST /api/cmd/drill
/**
 * Remembers who pressed Start / Stop drill on the dashboard, so the node's next DRILL edge is attributed.
 * @param {{user?: string, active: boolean}} cmd
 */
function noteDrillCommand(cmd) {
  lastCommand = { user: cmd && cmd.user ? String(cmd.user).slice(0, 64) : null, active: !!(cmd && cmd.active), at: Date.now() };
}

/** @returns {Promise<object|undefined>} The live (not reconstructed) drill that has not ended yet. */
async function openRow() {
  const rows = await dbAll(
    'SELECT id, started_at FROM drill_log WHERE ended_at IS NULL AND is_reconstructed = 0 ORDER BY id DESC LIMIT 1');
  return rows[0];
}

/**
 * The node entered DRILL: opens a row (dashboard command in the last 15 s → "dashboard", else "node button").
 * A row already open (server restarted mid-drill) is kept, never duplicated.
 * @returns {Promise<void>}
 */
function drillStarted() {
  return serial(async () => {
    if (await openRow()) return;
    const cmd = lastCommand && lastCommand.active && Date.now() - lastCommand.at <= CMD_WINDOW_MS ? lastCommand : null;
    if (cmd) lastCommand = null;            // one dashboard command attributes one drill, never a later button press
    await dbRun('INSERT INTO drill_log (started_at, source, initiated_by, is_reconstructed) VALUES (?, ?, ?, 0)',
      [new Date().toISOString(), cmd ? 'dashboard' : 'node button', cmd ? cmd.user : null]);
    console.log(`[DRILL] started (${cmd ? 'dashboard · ' + (cmd.user || '?') : 'node button'})`);
  });
}

/**
 * Closes the open row at `endedAt` and computes its duration in SQL.
 * @param {string} endedAt ISO UTC.
 * @returns {Promise<void>}
 */
async function closeOpen(endedAt) {
  await dbRun(
    `UPDATE drill_log SET ended_at = ?,
       duration_s = ROUND(MAX(0, (julianday(?) - julianday(started_at)) * 86400), 1)
     WHERE ended_at IS NULL AND is_reconstructed = 0`, [endedAt, endedAt]);
}

/** The node left DRILL (stopped from the dashboard, the green button, or an earthquake took over). @returns {Promise<void>} */
function drillEnded() {
  return serial(async () => {
    const row = await openRow();
    if (!row) return;
    await closeOpen(new Date().toISOString());
    console.log(`[DRILL] #${row.id} ended`);
  });
}

/**
 * First mode message after the server (re)started. If the node is no longer in DRILL, a drill left open by a
 * restart is closed at its last DRILL telemetry sample (not at "now", which would count the downtime).
 * @param {string} mode Mode the node reports now.
 * @returns {Promise<void>}
 */
function recoverOnBoot(mode) {
  return serial(async () => {
    const row = await openRow();
    if (!row || mode === 'DRILL') return;
    // sensor_readings.timestamp is server local time → convert to UTC on the machine that wrote it
    const last = await dbAll(
      `SELECT strftime('%Y-%m-%dT%H:%M:%SZ', MAX(timestamp), 'utc') AS t FROM sensor_readings
        WHERE mode = 'DRILL' AND timestamp >= datetime(?, 'localtime')`, [row.started_at]);
    await closeOpen((last[0] && last[0].t) || row.started_at);
    console.log(`[DRILL] #${row.id} closed after restart`);
  });
}

/**
 * All-Clear: stores the aggregate roll call on every drill of the incident it closes
 * (started after the previous All-Clear, within 6 h, not yet cleared). Never throws to the caller.
 * @param {{allclearAt: string, previousAllclear?: string|null, responded: number, safe: number, help: number, registeredTotal: number}} s
 * @returns {Promise<number>} Rows updated.
 */
function recordAllClear(s) {
  return serial(async () => {
    const floor = [s.previousAllclear, new Date(Date.parse(s.allclearAt) - ALLCLEAR_WINDOW_MS).toISOString()]
      .filter(Boolean).sort().pop();
    const rows = await dbAll(
      'SELECT id FROM drill_log WHERE is_reconstructed = 0 AND allclear_at IS NULL AND started_at > ? AND started_at <= ?',
      [floor, s.allclearAt]);
    for (const r of rows) {
      await dbRun(
        `UPDATE drill_log SET allclear_at = ?, responded = ?, safe = ?, help = ?, registered_total = ?
          WHERE id = ? AND allclear_at IS NULL`,
        [s.allclearAt, s.responded, s.safe, s.help, s.registeredTotal, r.id]);
    }
    if (rows.length) console.log(`[DRILL] All-Clear snapshot on drill(s) ${rows.map(r => '#' + r.id).join(', ')}`);
    return rows.length;
  }).catch(() => 0);
}

/** @returns {Promise<object[]>} Every drill, newest first (GET /api/drills). */
async function listDrills() {
  await ensureDrillLog();
  return dbAll(
    `SELECT id, started_at, ended_at, duration_s, source, initiated_by, allclear_at,
            responded, safe, help, registered_total, is_reconstructed
       FROM drill_log ORDER BY started_at DESC, id DESC`);
}

module.exports = {
  DRILL_SCHEMA, ensureDrillLog, noteDrillCommand, drillStarted, drillEnded, recoverOnBoot, recordAllClear, listDrills,
};
