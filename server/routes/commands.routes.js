/**
 * @file routes/commands.routes.js
 * @description Remote commands to the ESP32 node over MQTT.
 *
 * Each handler publishes one safe/cmd/* message through mqtt-client.js and answers 500 when the broker
 * is not connected.
 *
 * Exports a route table (see lib/router.js). Handler bodies are unchanged from the original server/api.js.
 */
const { json, readBody } = require('../lib/http');
const { publish: mqttPublish } = require('../mqtt-client');
const { writeAudit } = require('../services/audit.service');
const { clientIp } = require('../middleware/rate-limit');
const { noteDrillCommand } = require('../services/drill.service');

/**
 * ANY METHOD /api/cmd/calibrate
 *
 * Access: Super Admin only (superadmin).
 * Responds: 200, 500 (JSON unless noted above).
 *
 * @param {import('http').IncomingMessage} req  Request (req.session is set by middleware/gate.js for admin routes).
 * @param {import('http').ServerResponse}  res
 * @param {string} route  URL path without the query string.
 * @returns {Promise<void>}
 */
async function calibrate(req, res, route) {
    try {
      await mqttPublish('safe/cmd/calibrate', '1');
      return json(res, { success: true, message: 'Calibration command sent' });
    } catch(e) { return json(res, { success: false, message: e.message }, 500); }
}

/**
 * ANY METHOD /api/cmd/drill
 *
 * Access: GET: Super Admin only (superadmin); other methods: Building Safety Officer or Super Admin (buildingadmin+).
 * Responds: 200, 500 (JSON unless noted above).
 * Edge case: a malformed JSON body throws and is answered 500 { error } by middleware/error-handler.js.
 * Audit: besides gate.js's generic request row, writes drill.start / drill.stop with the outcome in `detail`,
 * and tells drill.service who issued it (drill_log.initiated_by for the node's next DRILL edge).
 *
 * @param {import('http').IncomingMessage} req  Request (req.session is set by middleware/gate.js for admin routes).
 * @param {import('http').ServerResponse}  res
 * @param {string} route  URL path without the query string.
 * @returns {Promise<void>}
 */
async function drill(req, res, route) {
    const body = JSON.parse(await readBody(req));
    const s = req.session || {};
    const audit = detail => writeAudit({
      username: s.user, role: s.role, action: body.active ? 'drill.start' : 'drill.stop',
      route, method: req.method, ip: clientIp(req), detail,
    });
    try {
      await mqttPublish('safe/cmd/drill', body.active ? '1' : '0');
      noteDrillCommand({ user: s.user, active: !!body.active });
      audit(`${body.active ? 'start' : 'stop'} command sent to node (safe/cmd/drill=${body.active ? 1 : 0})`);
      return json(res, { success: true, message: `Drill ${body.active ? 'started' : 'stopped'}` });
    } catch(e) {
      audit(`${body.active ? 'start' : 'stop'} command failed: ${String(e.message).slice(0, 120)}`);
      return json(res, { success: false, message: e.message }, 500);
    }
}

/**
 * ANY METHOD /api/cmd/restart
 *
 * Access: Super Admin only (superadmin).
 * Responds: 200, 500 (JSON unless noted above).
 *
 * @param {import('http').IncomingMessage} req  Request (req.session is set by middleware/gate.js for admin routes).
 * @param {import('http').ServerResponse}  res
 * @param {string} route  URL path without the query string.
 * @returns {Promise<void>}
 */
async function restartNode(req, res, route) {
    try {
      await mqttPublish('safe/cmd/restart', '1');
      return json(res, { success: true, message: 'Restart command sent' });
    } catch(e) { return json(res, { success: false, message: e.message }, 500); }
}

/**
 * ANY METHOD /api/cmd/wifi_reset
 *
 * Access: Super Admin only (superadmin).
 * Responds: 200, 500 (JSON unless noted above).
 *
 * @param {import('http').IncomingMessage} req  Request (req.session is set by middleware/gate.js for admin routes).
 * @param {import('http').ServerResponse}  res
 * @param {string} route  URL path without the query string.
 * @returns {Promise<void>}
 */
async function wifiReset(req, res, route) {
    try {
      await mqttPublish('safe/cmd/wifi_reset', '1');
      return json(res, { success: true, message: 'WiFi reset command sent' });
    } catch(e) { return json(res, { success: false, message: e.message }, 500); }
}

module.exports = [
  { method: '*', path: '/api/cmd/calibrate', handler: calibrate },
  { method: '*', path: '/api/cmd/drill', handler: drill },
  { method: '*', path: '/api/cmd/restart', handler: restartNode },
  { method: '*', path: '/api/cmd/wifi_reset', handler: wifiReset },
];
