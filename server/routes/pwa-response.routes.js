/**
 * @file routes/pwa-response.routes.js
 * @description Occupant safety responses during an event: I Am Safe and Need Help.
 *
 * The occupant identity comes from the device token, never from the request body. Each phone is
 * limited to 15 responses per minute.
 *
 * Exports a route table (see lib/router.js). Handler bodies are unchanged from the original server/api.js.
 */
const { dbAll, dbRun } = require('../config/db');
const { json, readBody } = require('../lib/http');
const { rateLimit } = require('../middleware/rate-limit');
const { ownerId, deviceToken, isRegisteredDevice } = require('../services/device.service');

/**
 * POST /api/pwa/safe
 *
 * Access: Public: no admin session (occupant phones authenticate by device token where needed).
 * Responds: 200, 401, 429 (JSON unless noted above).
 * Edge case: a malformed JSON body throws and is answered 500 { error } by middleware/error-handler.js.
 *
 * @param {import('http').IncomingMessage} req  Request (req.session is set by middleware/gate.js for admin routes).
 * @param {import('http').ServerResponse}  res
 * @param {string} route  URL path without the query string.
 * @returns {Promise<void>}
 */
async function markSafe(req, res, route) {
    const body = JSON.parse(await readBody(req));
    const tok = deviceToken(req, body);
    if (!(await isRegisteredDevice(tok))) {
      return json(res, { success: false, code: 'unregistered', message: 'Unregistered device' }, 401);
    }
    if (!rateLimit('safe:' + tok, 15, 60000)) {
      return json(res, { success: false, message: 'Too many requests' }, 429);
    }
    const sid = await ownerId(tok);   // TRUSTED identity from the device token, NOT body.student_id
    if (!sid) return json(res, { success: false, code: 'unregistered' }, 401);
    const occRow = await dbAll("SELECT value FROM settings WHERE key=?", [`occupant_${sid}`]);
    let prof = {}; try { prof = occRow.length ? JSON.parse(occRow[0].value) : {}; } catch {}
    await dbRun(
      `INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)`,
      [`headcount_${sid}`, JSON.stringify({
        name:       prof.name || body.name,
        student_id: sid,
        role:       prof.role || body.role,
        department: prof.department || body.department,
        floor:      prof.floor || body.floor,
        building:   prof.building || body.building,
        status:     'safe',
        is_drill:   body.is_drill || false,
        timestamp:  new Date().toISOString(),
      })]
    );
    console.log(`[PWA] I Am Safe: ${prof.name || body.name} (${sid})`);
    return json(res, { success: true });
}

/**
 * POST /api/pwa/help
 *
 * Access: Public: no admin session (occupant phones authenticate by device token where needed).
 * Responds: 200, 401, 429 (JSON unless noted above).
 * Edge case: a malformed JSON body throws and is answered 500 { error } by middleware/error-handler.js.
 *
 * @param {import('http').IncomingMessage} req  Request (req.session is set by middleware/gate.js for admin routes).
 * @param {import('http').ServerResponse}  res
 * @param {string} route  URL path without the query string.
 * @returns {Promise<void>}
 */
async function requestHelp(req, res, route) {
    const body = JSON.parse(await readBody(req));
    const tok = deviceToken(req, body);
    if (!(await isRegisteredDevice(tok))) {
      return json(res, { success: false, code: 'unregistered', message: 'Unregistered device' }, 401);
    }
    if (!rateLimit('help:' + tok, 15, 60000)) {
      return json(res, { success: false, message: 'Too many requests' }, 429);
    }
    const sid = await ownerId(tok);   // TRUSTED identity from the device token, NOT body.student_id
    if (!sid) return json(res, { success: false, code: 'unregistered' }, 401);
    const occRow = await dbAll("SELECT value FROM settings WHERE key=?", [`occupant_${sid}`]);
    let prof = {}; try { prof = occRow.length ? JSON.parse(occRow[0].value) : {}; } catch {}
    await dbRun(
      `INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)`,
      [`headcount_${sid}`, JSON.stringify({
        name:       prof.name || body.name,
        student_id: sid,
        role:       prof.role || body.role || '—',
        department: prof.department || body.department || '—',
        floor:      prof.floor || body.floor,
        building:   prof.building || body.building,
        status:     'help',
        timestamp:  new Date().toISOString(),
      })]
    );
    console.log(`[PWA] Need Help: ${prof.name || body.name} (${sid})`);
    return json(res, { success: true });
}

module.exports = [
  { method: 'POST', path: '/api/pwa/safe', handler: markSafe },
  { method: 'POST', path: '/api/pwa/help', handler: requestHelp },
];
