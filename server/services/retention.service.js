/**
 * @file services/retention.service.js
 * @description Data-retention purge (RA 10173 storage limitation). Runs at boot, every 6 hours,
 *              and on demand from POST /api/admin/purge.
 */
const { dbAll, dbRun, dbChanges } = require('../config/db');
const RETENTION = { HEADCOUNT_HOURS: 24, SENSOR_DAYS: 30, EVENT_DAYS: 365 };
const PURGE_INTERVAL_MS = 6 * 3600 * 1000;

/**
 * Deletes data older than its retention window:
 * headcount replies (24 h), expired admin sessions, sensor readings (30 days), earthquake events (365 days).
 * @param {string} [reason='auto'] Label written to the log ('startup', 'interval', 'manual:<user>').
 * @returns {Promise<{headcount: number, sensor: number, events: number}>} Rows removed per category.
 * Edge case: errors are logged and the partial counts are returned; it never throws.
 */
async function purgeRetention(reason='auto') {
  const out = { headcount: 0, sensor: 0, events: 0 };
  try {
    // 1) Headcount PII — delete records older than the retention window (their JSON has an ISO timestamp)
    const cutoff = Date.now() - RETENTION.HEADCOUNT_HOURS * 3600 * 1000;
    const hc = await dbAll("SELECT key, value FROM settings WHERE key LIKE 'headcount_%'");
    for (const r of hc) {
      let ts = null; try { ts = Date.parse(JSON.parse(r.value).timestamp); } catch {}
      if (!ts || ts < cutoff) { await dbRun("DELETE FROM settings WHERE key = ?", [r.key]); out.headcount++; }
    }
    // 1b) Expired admin sessions (getSession only deletes one when it is re-used)
    const ss = await dbAll("SELECT key, value FROM settings WHERE key LIKE 'session_%'");
    for (const r of ss) {
      let exp = 0; try { exp = JSON.parse(r.value).exp || 0; } catch {}
      if (!exp || Date.now() > exp) await dbRun("DELETE FROM settings WHERE key = ?", [r.key]);
    }
    // 2) Raw sensor stream + 3) event log — keep only the last N days
    out.sensor = await dbChanges("DELETE FROM sensor_readings WHERE timestamp < datetime('now','localtime',?)", [`-${RETENTION.SENSOR_DAYS} days`]);
    out.events = await dbChanges("DELETE FROM earthquake_events WHERE timestamp < datetime('now','localtime',?)", [`-${RETENTION.EVENT_DAYS} days`]);
    console.log(`[PURGE] (${reason}) headcount=${out.headcount}, sensor=${out.sensor}, events=${out.events}`);
  } catch (e) { console.warn('[PURGE] error:', e.message); }
  return out;
}

module.exports = { RETENTION, PURGE_INTERVAL_MS, purgeRetention };
