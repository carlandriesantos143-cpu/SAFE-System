/**
 * @file routes/fcm.routes.js
 * @description Push notification registration and dispatch (Firebase Cloud Messaging v1).
 *
 * Phones register their FCM token here. /api/fcm/notify is called by mqtt-client.js (with the internal
 * key) when an earthquake or drill starts, or by a signed-in admin.
 *
 * Exports a route table (see lib/router.js). Handler bodies are unchanged from the original server/api.js.
 */
const { dbRun } = require('../config/db');
const { isRegisteredDevice, bindPushToken, deletePushToken } = require('../services/device.service');
const { sendFCMNotification } = require('../config/fcm');
const { json, readBody } = require('../lib/http');

/**
 * POST /api/fcm/register
 *
 * Access: Public: no admin session (occupant phones authenticate by device token where needed).
 * Responds: 200 (JSON unless noted above).
 * Edge case: a malformed JSON body throws and is answered 500 { error } by middleware/error-handler.js.
 *
 * @param {import('http').IncomingMessage} req  Request (req.session is set by middleware/gate.js for admin routes).
 * @param {import('http').ServerResponse}  res
 * @param {string} route  URL path without the query string.
 * @returns {Promise<void>}
 */
async function registerPushToken(req, res, route) {
    const body = JSON.parse(await readBody(req));
    const ok = t => typeof t === 'string' && t.length >= 32 && t.length <= 4096;
    if (ok(body.token)) {
      await dbRun(
        "INSERT OR REPLACE INTO settings (key,value) VALUES (?,?)",
        [`fcm_token_${body.token.slice(-16)}`, body.token]
      );
      // Link to the phone's device binding: revoking the binding (logout, other device, admin) stops pushes,
      // and the phone keeps ONE push token (older ones are dropped, so no duplicate banners).
      let dropped = 0;
      if (await isRegisteredDevice(body.device_token)) dropped = await bindPushToken(body.device_token, body.token);
      // The token this phone held before (e.g. from a second service-worker registration) is retired.
      if (ok(body.replaces) && body.replaces !== body.token) dropped += await deletePushToken(body.replaces);
      console.log('[FCM] Token registered:', body.token.slice(-10), dropped ? `(${dropped} older token(s) dropped)` : '');
    }
    return json(res, { success: true });
}

/**
 * POST /api/fcm/notify
 * called by Node-RED on earthquake event or drill
 *
 * Access: Building Safety Officer or Super Admin (buildingadmin+).
 * Responds: 200, 500 (JSON unless noted above).
 * Edge case: a malformed JSON body throws and is answered 500 { error } by middleware/error-handler.js.
 *
 * @param {import('http').IncomingMessage} req  Request (req.session is set by middleware/gate.js for admin routes).
 * @param {import('http').ServerResponse}  res
 * @param {string} route  URL path without the query string.
 * @returns {Promise<void>}
 */
async function sendQuakePush(req, res, route) {
    const body    = JSON.parse(await readBody(req));
    const peak    = body.peak || '—';
    const isDrill = body.mode === 'DRILL';
    try {
      await sendFCMNotification(
        isDrill ? '🔔 EARTHQUAKE DRILL' : '🚨 EARTHQUAKE DETECTED',
        isDrill
          ? 'This is a drill. Please follow evacuation procedures · Saint Benedict Hall'
          : `Peak: ${peak} m/s² · Saint Benedict Hall · Take cover immediately!`,
        { mode: isDrill ? 'DRILL' : 'EARTHQUAKE', peak: String(peak) }
      );
      return json(res, { success: true });
    } catch(e) {
      return json(res, { success: false, message: e.message }, 500);
    }
}

module.exports = [
  { method: 'POST', path: '/api/fcm/register', handler: registerPushToken },
  { method: 'POST', path: '/api/fcm/notify', handler: sendQuakePush },
];
