/**
 * @file routes/pwa-self.routes.js
 * @description Occupant self-service: data erasure and PII-free status.
 *
 * Both routes are authenticated by the phone's device token. Self-erasure implements the RA 10173
 * right to erasure.
 *
 * Exports a route table (see lib/router.js). Handler bodies are unchanged from the original server/api.js.
 */
const { dbAll, dbRun, dbChanges } = require('../config/db');
const { json, readBody } = require('../lib/http');
const { clientIp } = require('../middleware/rate-limit');
const { writeAudit } = require('../services/audit.service');
const { getJsonSetting } = require('../services/settings.service');
const { ownerId, deviceToken, isRegisteredDevice } = require('../services/device.service');

/**
 * POST /api/pwa/forget
 * occupant SELF-ERASURE (RA 10173 right to erasure); device-token authenticated
 *
 * Access: Public: no admin session (occupant phones authenticate by device token where needed).
 * Responds: 200, 401 (JSON unless noted above).
 * Edge case: a malformed JSON body throws and is answered 500 { error } by middleware/error-handler.js.
 *
 * @param {import('http').IncomingMessage} req  Request (req.session is set by middleware/gate.js for admin routes).
 * @param {import('http').ServerResponse}  res
 * @param {string} route  URL path without the query string.
 * @returns {Promise<void>}
 */
async function selfErase(req, res, route) {
    const raw = await readBody(req); const body = raw ? JSON.parse(raw) : {};
    const tok = deviceToken(req, body);
    if (!(await isRegisteredDevice(tok))) return json(res, { success: false, code: 'unregistered' }, 401);
    const sid = await ownerId(tok);
    if (sid) {
      const rec = await getJsonSetting(`occupant_${sid}`);
      if (rec && rec.auth && rec.auth.claim_ref) await dbRun("DELETE FROM settings WHERE key = ?", [rec.auth.claim_ref]);   // voucher revoked with the profile
      if (rec && rec.auth && rec.auth.sub_ref) await dbRun("DELETE FROM settings WHERE key = ?", [rec.auth.sub_ref]);
      await dbRun("DELETE FROM settings WHERE key = ?", [`occupant_${sid}`]);
      await dbRun("DELETE FROM settings WHERE key = ?", [`headcount_${sid}`]);
      await dbRun("DELETE FROM settings WHERE key LIKE 'devtoken_%' AND value = ?", [String(sid)]);
    } else {
      await dbRun("DELETE FROM settings WHERE key = ?", [`devtoken_${tok}`]);
    }
    // Stop emergency pushes to this phone too (only the exact token the phone sent is removed)
    let pushRemoved = false;
    if (typeof body.fcm_token === 'string' && body.fcm_token.length > 16) {
      pushRemoved = (await dbChanges("DELETE FROM settings WHERE key = ? AND value = ?",
        [`fcm_token_${body.fcm_token.slice(-16)}`, body.fcm_token])) > 0;
    }
    writeAudit({ username: sid || '-', role: 'occupant', action: 'occupant_self_erasure', route: '/api/pwa/forget', method: 'POST', ip: clientIp(req),
      detail: `profile, headcount, device link${pushRemoved ? ', push token' : ''} deleted` });
    console.log(`[PWA] Self-erase: occupant ${sid || '(token only)'}`);
    return json(res, { success: true });
}

/**
 * GET /api/pwa/status
 * → device registration + PII-FREE headcount (counts + caller's OWN status)
 *
 * Access: Public: no admin session (occupant phones authenticate by device token where needed).
 * Responds: 200 (JSON unless noted above).
 *
 * @param {import('http').IncomingMessage} req  Request (req.session is set by middleware/gate.js for admin routes).
 * @param {import('http').ServerResponse}  res
 * @param {string} route  URL path without the query string.
 * @returns {Promise<void>}
 */
async function deviceStatus(req, res, route) {
    const u = new URL('http://x' + req.url);
    const tok = u.searchParams.get('token') || deviceToken(req, {});
    const rows = await dbAll("SELECT value FROM settings WHERE key LIKE 'headcount_%'");
    const list = rows.map(r => { try { return JSON.parse(r.value); } catch { return null; } }).filter(Boolean);
    const safe = list.filter(p => p.status === 'safe').length;
    const help = list.filter(p => p.status === 'help').length;
    let me = null;
    const sid = await ownerId(tok);
    if (sid) { const mine = list.find(p => String(p.student_id) === String(sid)); if (mine) me = { status: mine.status }; }
    // registered_total: aggregate COUNT of registered occupants (no names/IDs/contacts) — lets the PWA
    // size its roll-call bar against everyone registered instead of only those who already replied.
    const regRows = await dbAll("SELECT COUNT(*) AS n FROM settings WHERE key LIKE 'occupant_%'");
    const registered_total = regRows[0]?.n || 0;
    return json(res, { registered: await isRegisteredDevice(tok), total: list.length, safe, help, me, registered_total });
}

module.exports = [
  { method: 'POST', path: '/api/pwa/forget', handler: selfErase },
  { method: 'GET', path: '/api/pwa/status', handler: deviceStatus },
];
