/**
 * @file services/settings.service.js
 * @description Key/value settings table access: detection config, device diagnostics,
 *              JSON records and the calibrated threshold default.
 *
 * The settings table also stores sessions, device tokens, occupant records and password hashes,
 * so only CONFIG_KEYS + DIAG_KEYS may ever leave the server (see getConfigSettings).
 */
const { dbAll, dbRun } = require('../config/db');
const { writeAudit } = require('./audit.service');

/**
 * Loads the whole settings table as a plain object. Internal use only (contains secrets and PII).
 * @returns {Promise<Object<string, string>>}
 */
async function getSettings() {
  const rows = await dbAll('SELECT key, value FROM settings');
  const s = {};
  rows.forEach(r => s[r.key] = r.value);
  return s;
}

// ── Settings exposure (audit 2) ─────────────────────────────────────────────
// The settings table also stores sessions, device tokens, occupant PII and admin hashes.
// Only these keys may ever leave the server via GET /api/settings.
const CONFIG_KEYS = ['threshold','alert_duration','sustained_shake',
  'node_id','broker_ip','mqtt_port'];
// Only these may be changed via POST /api/settings — runtime detection settings that the
// ESP32 accepts over safe/cmd/*. Node ID / broker / port are firmware constants (config.h).
// confirm_samples removed (audit 3): firmware stores it but the detector never reads it.
const WRITABLE_KEYS = ['threshold','alert_duration','sustained_shake'];
// Same ranges the firmware accepts in mqtt_task.cpp — anything else is rejected, never stored.
const SETTING_RANGES = { threshold: [0.1, 20], sustained_shake: [1, 30], alert_duration: [1, 60] };
// Device-reported diagnostics (written only by mqtt-client.js, never by the UI).
const DIAG_KEYS = ['esp_ip','rssi','free_heap','uptime','uptime_ts','fw_version','ssid',
  'baseline_x','baseline_y','baseline_z','cal_samples','i2c_errors','devid','diag_ts','esp_link'];
// ── Calibrated trigger threshold default ────────────────────────────────────
// 0.90 m/s² sustained for 5 s: the operational threshold established in three controlled trials on the
// DOST-PHIVOLCS earthquake simulator (13 Oct 2026; thesis Section 1.2.2, Table 4). The earlier 1.5 m/s²
// was an uncalibrated draft figure (firmware/include/config.h still compiles 1.5 as its offline fallback).
// On boot: a missing threshold is seeded with 0.9, and a DB still holding the legacy 1.5 is moved to 0.9
// ONCE (marker key below), so a value a Super Admin sets later in Settings is never overwritten.
// mqtt-client.js re-sends the saved threshold to the ESP32 whenever the node comes back online.
const THRESHOLD_DEFAULT = '0.9';
const THRESHOLD_MIGRATION_KEY = 'migr_threshold_090';

/**
 * Seeds or migrates the trigger threshold to the calibrated 0.9 m/s² (runs once at boot).
 * A value a Super Admin set later is never overwritten (marker key migr_threshold_090).
 * @returns {Promise<void>} Never throws; problems are logged.
 */
async function ensureThresholdDefault() {
  try {
    const cur  = (await dbAll("SELECT value FROM settings WHERE key = 'threshold'"))[0];
    const done = (await dbAll('SELECT value FROM settings WHERE key = ?', [THRESHOLD_MIGRATION_KEY]))[0];
    let from = null;
    if (!cur || cur.value === undefined || cur.value === null || String(cur.value).trim() === '') from = '(unset)';
    else if (!done && Number(cur.value) === 1.5) from = String(cur.value);
    if (from !== null) {
      await dbRun('INSERT OR REPLACE INTO settings (key,value) VALUES (?,?)', ['threshold', THRESHOLD_DEFAULT]);
      writeAudit({ username: 'system', role: 'system', action: 'config.threshold.default', route: 'boot', method: '-',
        detail: `threshold ${from} -> ${THRESHOLD_DEFAULT} m/s2 (calibrated default)` });
      console.log(`[CONFIG] Trigger threshold ${from} → ${THRESHOLD_DEFAULT} m/s² (calibrated default)`);
    }
    if (!done) await dbRun('INSERT OR REPLACE INTO settings (key,value) VALUES (?,?)', [THRESHOLD_MIGRATION_KEY, new Date().toISOString()]);
  } catch (e) { console.warn('[CONFIG] Threshold default check skipped:', e.message); }
}

/**
 * The only settings that may be returned to the dashboard: detection config + device diagnostics.
 * @returns {Promise<Object<string, string>>} Empty values are left out.
 */
async function getConfigSettings() {
  const all = await getSettings(); const out = {};
  for (const k of [...CONFIG_KEYS, ...DIAG_KEYS]) if (all[k] !== undefined && all[k] !== '') out[k] = all[k];
  return out;
}
const DIAG_STALE_MS = 60000;   // diagnostics older than this are reported as stale, not live
/**
 * Milliseconds since a millisecond timestamp stored as text.
 * @param {string|number} ts
 * @returns {number|null} null when ts is not a number.
 */
function ageMs(ts) { const t = parseInt(ts); return Number.isFinite(t) ? Date.now() - t : null; }

/**
 * True when the ESP32 sent a sensor reading in the last 15 seconds.
 * @returns {Promise<boolean>}
 */
async function isOnline() {
  const rows = await dbAll('SELECT timestamp FROM sensor_readings ORDER BY id DESC LIMIT 1');
  if (!rows.length) return false;
  const last = new Date(rows[0].timestamp.replace(' ','T'));
  return (Date.now() - last.getTime()) < 15000;
}

/**
 * Reads a settings row that holds JSON.
 * @param {string} key
 * @returns {Promise<object|null>} null when missing or not valid JSON.
 */
async function getJsonSetting(key) {
  const r = await dbAll('SELECT value FROM settings WHERE key = ?', [key]);
  try { return r.length ? JSON.parse(r[0].value) : null; } catch { return null; }
}
/**
 * Writes (insert or replace) a settings row as JSON.
 * @param {string} key
 * @param {object} obj
 * @returns {Promise<void>}
 */
const putJsonSetting = (key, obj) =>
  dbRun('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)', [key, JSON.stringify(obj)]);

module.exports = {
  getSettings, CONFIG_KEYS, WRITABLE_KEYS, SETTING_RANGES, DIAG_KEYS, THRESHOLD_DEFAULT, THRESHOLD_MIGRATION_KEY,
  ensureThresholdDefault, getConfigSettings, DIAG_STALE_MS, ageMs, isOnline, getJsonSetting, putJsonSetting,
};
