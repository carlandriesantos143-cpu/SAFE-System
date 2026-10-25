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
const { getJsonSetting, isOnline } = require('../services/settings.service');
const { ownerId, deviceToken, isRegisteredDevice, revokeToken, revokeOccupantTokens, revocationReason, deletePushToken } = require('../services/device.service');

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
      await revokeOccupantTokens(sid, null);   // device links + their push tokens
    } else {
      await revokeToken(tok, null);
    }
    // Stop emergency pushes to this phone too (only the exact token the phone sent is removed)
    let pushRemoved = false;
    if (typeof body.fcm_token === 'string' && body.fcm_token.length > 16) {
      const held = await dbAll("SELECT value FROM settings WHERE key = ?", [`fcm_token_${body.fcm_token.slice(-16)}`]);
      pushRemoved = held.length > 0 && held[0].value === body.fcm_token && (await deletePushToken(body.fcm_token)) > 0;
    }
    writeAudit({ username: sid || '-', role: 'occupant', action: 'occupant_self_erasure', route: '/api/pwa/forget', method: 'POST', ip: clientIp(req),
      detail: `profile, headcount, device link${pushRemoved ? ', push token' : ''} deleted` });
    console.log(`[PWA] Self-erase: occupant ${sid || '(token only)'}`);
    return json(res, { success: true });
}

// An incident nobody closed (no All Clear) stops holding the check-in open after this long,
// matching the 6 h expiry of the phone's offline response queue (safe-alert/js/core/responses.js).
const INCIDENT_MAX_OPEN_MS = 6 * 3600 * 1000;

/**
 * PII-free check-in window state for the occupant PWA.
 * Open while the live node mode is EARTHQUAKE / DRILL, and afterwards until All Clear is announced.
 * @returns {Promise<{open: boolean, live_mode: string|null, opened_at: string|null, allclear_at: string|null}>}
 */
async function incidentState() {
    const rows = await dbAll("SELECT key, value FROM settings WHERE key IN ('incident_open_ts', 'allclear_ts')");
    const s = {}; rows.forEach(r => { s[r.key] = r.value; });
    const latest = (await dbAll('SELECT mode FROM sensor_readings ORDER BY id DESC LIMIT 1'))[0];
    // A mode from a node that stopped reporting is history, not live state (same rule as /api/overview).
    const liveMode = (latest && (latest.mode === 'EARTHQUAKE' || latest.mode === 'DRILL') && await isOnline()) ? latest.mode : null;
    const opened  = Date.parse(s.incident_open_ts || '');
    const cleared = Date.parse(s.allclear_ts || '');
    const awaitingAllClear = Number.isFinite(opened)
      && (!Number.isFinite(cleared) || opened > cleared)
      && (Date.now() - opened) < INCIDENT_MAX_OPEN_MS;
    return {
      open:        !!liveMode || awaitingAllClear,
      live_mode:   liveMode,
      opened_at:   s.incident_open_ts || null,
      allclear_at: s.allclear_ts || null,
    };
}

/**
 * GET /api/pwa/status
 * → device registration + PII-FREE headcount (counts + caller's OWN status) + check-in window (incident)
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
    // incident: whether the check-in window is open (EARTHQUAKE / DRILL until All Clear). Timestamps only, no PII.
    // reason (only when not registered): why THIS token stopped working, so the phone shows a factual notice.
    const registered = await isRegisteredDevice(tok);
    const out = { registered, total: list.length, safe, help, me, registered_total, incident: await incidentState() };
    if (!registered) out.reason = (await revocationReason(tok)) || 'session_expired';
    return json(res, out);
}

module.exports = [
  { method: 'POST', path: '/api/pwa/forget', handler: selfErase },
  { method: 'GET', path: '/api/pwa/status', handler: deviceStatus },
];
