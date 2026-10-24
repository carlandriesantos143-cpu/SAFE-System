/**
 * @file routes/settings.routes.js
 * @description Detection settings (threshold, sustained shake, alert duration).
 *
 * Reads expose only CONFIG_KEYS and DIAG_KEYS. Writes accept only WRITABLE_KEYS within the firmware
 * ranges, store them, and publish each one to the ESP32 over MQTT (safe/cmd/*).
 *
 * Exports a route table (see lib/router.js). Handler bodies are unchanged from the original server/api.js.
 */
const { dbRun } = require('../config/db');
const { json, readBody } = require('../lib/http');
const { getConfigSettings, WRITABLE_KEYS, SETTING_RANGES } = require('../services/settings.service');
const { publish: mqttPublish } = require('../mqtt-client');

/**
 * GET /api/settings
 *
 * Access: Building Safety Officer or Super Admin (buildingadmin+).
 * Responds: 200 (JSON unless noted above).
 *
 * @param {import('http').IncomingMessage} req  Request (req.session is set by middleware/gate.js for admin routes).
 * @param {import('http').ServerResponse}  res
 * @param {string} route  URL path without the query string.
 * @returns {Promise<void>}
 */
async function readSettings(req, res, route) {
    return json(res, await getConfigSettings());   // never sessions, tokens, PII or password hashes
}

/**
 * POST /api/settings
 *
 * Access: Super Admin only (superadmin).
 * Responds: 200, 400 (JSON unless noted above).
 * Edge case: a malformed JSON body throws and is answered 500 { error } by middleware/error-handler.js.
 *
 * @param {import('http').IncomingMessage} req  Request (req.session is set by middleware/gate.js for admin routes).
 * @param {import('http').ServerResponse}  res
 * @param {string} route  URL path without the query string.
 * @returns {Promise<void>}
 */
async function saveSettings(req, res, route) {
    const body = JSON.parse(await readBody(req));
    const clean = {};
    for (const [k,v] of Object.entries(body)) {
      if (!WRITABLE_KEYS.includes(k)) continue;      // runtime settings only — no user_*, session_*, broker, etc.
      const n = Number(v), [lo, hi] = SETTING_RANGES[k];
      if (!Number.isFinite(n) || n < lo || n > hi)
        return json(res, { success: false, message: `${k} must be between ${lo} and ${hi}` }, 400);
      clean[k] = k === 'threshold' ? String(Math.round(n * 100) / 100) : String(Math.round(n));
    }
    for (const [k,v] of Object.entries(clean))
      await dbRun('INSERT OR REPLACE INTO settings (key,value) VALUES (?,?)', [k, v]);
    let sent = true;
    try {
      if (clean.threshold)       await mqttPublish('safe/cmd/threshold', clean.threshold);
      if (clean.alert_duration)  await mqttPublish('safe/cmd/alert_duration', clean.alert_duration);
      if (clean.sustained_shake) await mqttPublish('safe/cmd/sustained_shake', clean.sustained_shake);
    } catch(e) { sent = false; console.warn('[MQTT] Could not publish:', e.message); }
    return json(res, { success: true, sent });
}

module.exports = [
  { method: 'GET', path: '/api/settings', handler: readSettings },
  { method: 'POST', path: '/api/settings', handler: saveSettings },
];
