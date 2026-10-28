#!/usr/bin/env node
/**
 * @file server/purge-reconstructed-drills.js
 * @description One-time cleanup: permanently removes the drill_log rows rebuilt from telemetry
 * (is_reconstructed = 1, written by backfill-drills.js) so Reports only lists live-recorded drills.
 *
 * drill_log is append-only: the trigger drill_log_no_delete blocks every DELETE. This script lifts that
 * trigger, deletes ONLY is_reconstructed = 1 rows, restores the trigger and writes an audit_log entry,
 * all in one transaction (any failure rolls everything back, trigger included).
 * Live rows (is_reconstructed = 0) are never touched.
 *
 * Usage (on the machine that holds safe_data.db; safe while the SAFE server is running)
 *   node server/purge-reconstructed-drills.js                      dry run: counts only, writes nothing
 *   node server/purge-reconstructed-drills.js --apply              delete the reconstructed rows
 *   node server/purge-reconstructed-drills.js --apply --reset-seq  also restart ids at 1 when no rows remain
 */
const { dbAll, dbRun, dbChanges } = require('./config/db');
const { DRILL_SCHEMA, ensureDrillLog } = require('./services/drill.service');

const APPLY = process.argv.includes('--apply');
const RESET = process.argv.includes('--reset-seq');
const TRIGGER_SQL = DRILL_SCHEMA.find(s => /drill_log_no_delete/.test(s));

/** @returns {Promise<{total: number, recon: number, live: number}>} */
async function counts() {
  const [r] = await dbAll(`SELECT COUNT(*) AS total, COALESCE(SUM(is_reconstructed = 1), 0) AS recon FROM drill_log`);
  return { total: r.total, recon: r.recon, live: r.total - r.recon };
}

/** Main: report, and with --apply purge inside one transaction. */
async function main() {
  await ensureDrillLog();
  const before = await counts();
  console.log(`[PURGE] drill_log: ${before.total} row(s) · ${before.recon} reconstructed · ${before.live} live`);
  if (!APPLY) { console.log(`[PURGE] Dry run: ${before.recon} reconstructed row(s) would be deleted. Re-run with --apply.`); return; }
  if (!before.recon) { console.log('[PURGE] Nothing to delete.'); }

  let deleted = 0, seqReset = false;
  await dbRun('BEGIN IMMEDIATE');
  try {
    if (before.recon) {
      await dbRun('DROP TRIGGER IF EXISTS drill_log_no_delete');
      deleted = await dbChanges('DELETE FROM drill_log WHERE is_reconstructed = 1');
      await dbRun(TRIGGER_SQL);                                   // append-only guarantee back in place
    }
    const after = await counts();
    if (RESET && after.total === 0) { await dbRun(`DELETE FROM sqlite_sequence WHERE name = 'drill_log'`); seqReset = true; }
    if (deleted || seqReset) {
      await dbRun('INSERT INTO audit_log (ts, username, role, action, route, method, ip, detail) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        [new Date().toISOString(), 'cli', 'superadmin', 'drill_log.purge_reconstructed', 'server/purge-reconstructed-drills.js', 'CLI', 'local',
         `deleted ${deleted} reconstructed row(s)${seqReset ? '; id sequence reset' : ''}`]);
    }
    await dbRun('COMMIT');
  } catch (e) { await dbRun('ROLLBACK').catch(() => {}); throw e; }

  const after = await counts();
  const trig = await dbAll(`SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'trigger' AND name = 'drill_log_no_delete'`);
  const seq = await dbAll(`SELECT seq FROM sqlite_sequence WHERE name = 'drill_log'`);
  console.log(`[PURGE] Deleted ${deleted} reconstructed row(s). Remaining: ${after.total} (${after.live} live, ${after.recon} reconstructed).`);
  console.log(`[PURGE] Append-only trigger present: ${trig[0].n === 1 ? 'yes' : 'NO'} · id sequence: ${seq.length ? seq[0].seq : 'reset (next drill is id 1)'}`);
}

main().then(() => process.exit(0)).catch(e => { console.error('[PURGE] Failed, nothing changed:', e.message); process.exit(1); });
