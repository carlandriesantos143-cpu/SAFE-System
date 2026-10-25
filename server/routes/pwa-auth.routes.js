/**
 * @file routes/pwa-auth.routes.js
 * @description Occupant enrollment with access codes, sign-in mode, logout and profile edits.
 *
 * Identity is proven by a single-use access code (or by Google SSO in pwa-sso.routes.js), never by a
 * typed ID. A successful claim binds the phone (device token) and burns the voucher.
 *
 * Exports a route table (see lib/router.js). Handler bodies are unchanged from the original server/api.js.
 */
const { dbAll, dbRun } = require('../config/db');
const { CLAIM_PEPPER, G_CLIENT_ID, G_ALLOWED_HD, G_ALLOWED_DOMAINS } = require('../config/env');
const { json, readJson } = require('../lib/http');
const { clipTxt, validTok, nowIso } = require('../lib/sanitize');
const { rateLimit, clientIp } = require('../middleware/rate-limit');
const { writeAudit } = require('../services/audit.service');
const { getJsonSetting, putJsonSetting } = require('../services/settings.service');
const { ownerId, deviceToken, bindDevice, revokeToken, unbindPushTokensOf, deletePushToken } = require('../services/device.service');
const { authMode, AUTH_MODES } = require('../services/sso.service');
const { occupantFields, authMethodOf, selfProfile, claimUsed, CODE_USED_MSG } = require('../services/occupant.service');
const TAX   = require('../occupant-taxonomy');
const CODES = require('../access-codes');

/**
 * GET /api/pwa/auth/mode
 * tells the PWA which sign-in options exist.
 * In 'study' mode google is null, so the page never even loads Google's script.
 *
 * Access: Public: no admin session (occupant phones authenticate by device token where needed).
 * Responds: 200 (JSON unless noted above).
 *
 * @param {import('http').IncomingMessage} req  Request (req.session is set by middleware/gate.js for admin routes).
 * @param {import('http').ServerResponse}  res
 * @param {string} route  URL path without the query string.
 * @returns {Promise<void>}
 */
async function signInOptions(req, res, route) {
    const mode = await authMode();
    const google = (mode !== 'study' && G_CLIENT_ID && G_ALLOWED_HD && CLAIM_PEPPER)
      // hd is only an account-chooser hint and accepts ONE domain; with several (student + staff) send none,
      // or students would be hidden from the chooser. The server check above is the real control.
      ? { client_id: G_CLIENT_ID, hd: G_ALLOWED_DOMAINS.length === 1 ? G_ALLOWED_DOMAINS[0] : undefined } : null;
    return json(res, { mode, google, codes: !!CLAIM_PEPPER }, 200, { 'Cache-Control': 'no-store' });
}

/**
 * POST /api/admin/auth-mode
 * { mode: 'study' | 'defense' | 'production' }
 *
 * Access: Super Admin only (superadmin).
 * Responds: 200, 400 (JSON unless noted above).
 *
 * @param {import('http').IncomingMessage} req  Request (req.session is set by middleware/gate.js for admin routes).
 * @param {import('http').ServerResponse}  res
 * @param {string} route  URL path without the query string.
 * @returns {Promise<void>}
 */
async function setAuthMode(req, res, route) {
    const body = await readJson(req);
    if (!body || !AUTH_MODES.includes(body.mode))
      return json(res, { success: false, message: 'mode must be study, defense or production' }, 400);
    const prev = await authMode();
    await dbRun("INSERT OR REPLACE INTO settings (key, value) VALUES ('auth_mode', ?)", [body.mode]);
    writeAudit({ username: req.session?.user, role: req.session?.role, action: 'auth.mode', route, method: 'POST', ip: clientIp(req), detail: `${prev} -> ${body.mode}` });
    console.log(`[AUTH] auth_mode ${prev} -> ${body.mode} by ${req.session?.user}`);
    return json(res, { success: true, mode: body.mode });
}

/**
 * POST /api/pwa/auth/claim
 * enroll with a single-use Visitor / Officer-Issued Access Code.
 * Payload: { code, consent, device_token }. The occupant record is pre-provisioned:
 * - Officer-issued (Manage → Add Occupant / Visitor): role, department and floor were set by the officer,
 * so code + consent is enough and anything else the phone sends is ignored.
 * - Pre-printed survey card (tools/seed_occupants.js) on its first use: the record holds only a placeholder
 * profile, so the server answers 400 profile_required and the phone asks for role, department and floor
 * once (the survey's demographic data). The voucher is burned only by the successful claim, so the
 * profile_required round trip does not use it up.
 * A code that any phone has already claimed is refused with 409 code_already_claimed, whoever asks.
 *
 * Access: Public: no admin session (occupant phones authenticate by device token where needed).
 * Responds: 200, 400, 404, 409, 429, 503 (JSON unless noted above).
 *
 * @param {import('http').IncomingMessage} req  Request (req.session is set by middleware/gate.js for admin routes).
 * @param {import('http').ServerResponse}  res
 * @param {string} route  URL path without the query string.
 * @returns {Promise<void>}
 */
async function claimAccessCode(req, res, route) {
    // Generous per-IP limit on purpose: the whole building shares one public IP over Wi-Fi.
    // A code carries ~39 bits, so guessing one at 60 tries/min is not practical.
    if (!rateLimit('claim:' + clientIp(req), 60, 60000))
      return json(res, { success: false, message: 'Too many attempts, please wait a minute' }, 429);
    if (!CLAIM_PEPPER) return json(res, { success: false, code: 'codes_disabled', message: 'Access codes are not configured on the server' }, 503);
    const raw = await readJson(req);
    if (!raw) return json(res, { success: false, message: 'Bad request' }, 400);
    const code = CODES.normCode(raw.code);
    if (code.length !== CODES.CODE_LEN)
      return json(res, { success: false, code: 'invalid_code', message: 'Enter the 8-character code printed on your card.' }, 400);
    const ck = CODES.claimKeyOf(code, CLAIM_PEPPER);
    const c = await getJsonSetting(ck);
    const BAD = { success: false, code: 'invalid_code', message: 'This access code is invalid or already in use.' };
    if (!c) {
      writeAudit({ username: '-', role: 'occupant', action: 'pwa.claim.fail', route, method: 'POST', ip: clientIp(req) });
      return json(res, BAD, 404);
    }
    const callerTok = deviceToken(req, raw);
    // Strict single use: already claimed by ANY phone (including this one before a logout) → burned for good.
    if (claimUsed(c)) {
      writeAudit({ username: c.occupant_id, role: 'occupant', action: 'pwa.claim.reuse-blocked', route, method: 'POST', ip: clientIp(req) });
      return json(res, { success: false, code: 'code_already_claimed', error: CODE_USED_MSG, message: CODE_USED_MSG }, 409);
    }
    if (raw.consent !== true)
      return json(res, { success: false, code: 'consent_required', message: 'Please agree to the Data Privacy Notice to continue.' }, 400);
    const stored = await getJsonSetting(`occupant_${c.occupant_id}`);
    const cur = stored || { name: c.alias, student_id: c.occupant_id };
    const officerSet = !!(stored && stored.added_by && !stored.seed);           // profile entered by a Safety Officer
    const storedOk = !occupantFields({}, cur, { allowContact: false }).error;   // stored role/department/floor are valid
    const needsProfile = !officerSet && (!storedOk || (cur.seed && !cur.consent_ts));
    const sent = ['role', 'department', 'floor'].some(k => raw[k] !== undefined && raw[k] !== null && raw[k] !== '');
    if (needsProfile && !sent)
      return json(res, { success: false, code: 'profile_required', alias: cur.name || c.alias,
        message: 'One more step: choose your role, department and floor.' }, 400);
    // Officer-issued records keep the officer's details; only survey cards take the phone's choices.
    const f = occupantFields(officerSet || !needsProfile ? {} : raw, cur, { allowContact: false });   // no phone numbers on the code path
    if (f.error) return json(res, { success: false, code: 'invalid_field', message: f.error }, 400);
    const rec = { ...cur, ...f, name: cur.name || c.alias, student_id: String(c.occupant_id),
                  consent: true, consent_ts: nowIso(), auth: { method: 'code', claim_ref: ck } };
    await putJsonSetting(`occupant_${c.occupant_id}`, rec);
    const tok = await bindDevice(callerTok, c.occupant_id);
    await putJsonSetting(ck, { ...c, used_by: tok, used_at: nowIso() });   // burned: never cleared again
    writeAudit({ username: c.occupant_id, role: 'occupant', action: 'pwa.claim', route, method: 'POST', ip: clientIp(req) });
    console.log(`[PWA] Access code enrolled: ${rec.name} (${rec.student_id})`);
    return json(res, { success: true, device_token: tok, profile: selfProfile(rec) });
}

/**
 * POST /api/pwa/auth/logout
 * unbind THIS phone.
 * Only this phone's device-token link is removed. The profile stays (unlike "Delete my data") and the
 * access-code voucher stays burned: an access-code occupant needs a re-issued code to sign in again.
 *
 * Access: Public: no admin session (occupant phones authenticate by device token where needed).
 * Responds: 200 (JSON unless noted above).
 *
 * @param {import('http').IncomingMessage} req  Request (req.session is set by middleware/gate.js for admin routes).
 * @param {import('http').ServerResponse}  res
 * @param {string} route  URL path without the query string.
 * @returns {Promise<void>}
 */
async function logoutDevice(req, res, route) {
    const raw = (await readJson(req)) || {};
    const tok = deviceToken(req, raw);
    const sid = validTok(tok) ? await ownerId(tok) : null;
    let pushRemoved = 0;
    if (sid) {
      pushRemoved = await unbindPushTokensOf(tok);   // push tokens linked to this phone
      await revokeToken(tok, null);                  // device link (no revocation note: the occupant chose to log out)
      console.log(`[PWA] Logout: device unbound from ${sid}`);
    }
    // The exact push token the phone sends is removed too (also covers tokens registered before device linking).
    // Only when it is bound to this device or to no device: a stranger cannot unsubscribe someone else's phone.
    if (typeof raw.fcm_token === 'string' && raw.fcm_token.length >= 32 && raw.fcm_token.length <= 4096) {
      const k = raw.fcm_token.slice(-16);
      const own = await dbAll('SELECT value FROM settings WHERE key = ?', [`fcmowner_${k}`]);
      const held = await dbAll('SELECT value FROM settings WHERE key = ?', [`fcm_token_${k}`]);
      if (held.length && held[0].value === raw.fcm_token && (!own.length || own[0].value === tok))
        pushRemoved += await deletePushToken(raw.fcm_token);
    }
    if (sid) writeAudit({ username: sid, role: 'occupant', action: 'pwa.logout', route, method: 'POST', ip: clientIp(req),
                          detail: pushRemoved ? 'device link + push token removed' : 'device link removed' });
    return json(res, { success: true, push_removed: pushRemoved > 0 });
}

/**
 * POST /api/pwa/register
 * EDIT-ONLY profile update.
 * It can no longer create an occupant or move an ID to another phone (the old hijack path).
 *
 * Access: Public: no admin session (occupant phones authenticate by device token where needed).
 * Responds: 200, 400, 401, 403, 429 (JSON unless noted above).
 *
 * @param {import('http').IncomingMessage} req  Request (req.session is set by middleware/gate.js for admin routes).
 * @param {import('http').ServerResponse}  res
 * @param {string} route  URL path without the query string.
 * @returns {Promise<void>}
 */
async function editOwnProfile(req, res, route) {
    if (!rateLimit('reg:' + clientIp(req), 40, 60000))
      return json(res, { success: false, message: 'Too many requests, please slow down' }, 429);
    const raw = await readJson(req);
    if (!raw) return json(res, { success: false, message: 'Bad request' }, 400);
    const tok = deviceToken(req, raw);
    const sid = validTok(tok) ? await ownerId(tok) : null;
    const cur = sid ? await getJsonSetting(`occupant_${sid}`) : null;
    if (!sid || !cur)
      return json(res, { success: false, code: 'verification_required', message: 'Sign in with your OLFU Google account or enter your Visitor Access Code first.' }, 401);
    const sentId = clipTxt(raw.student_id ?? raw.id, 32), sentName = clipTxt(raw.name, 80);
    if ((sentId && sentId !== String(sid)) || (sentName && sentName !== String(cur.name || ''))) {
      writeAudit({ username: sid, role: 'occupant', action: 'pwa.edit.identity-blocked', route, method: 'POST', ip: clientIp(req) });
      return json(res, { success: false, code: 'identity_locked', message: 'Name and ID cannot be changed.' }, 403);
    }
    const f = occupantFields(raw, cur, { allowContact: authMethodOf(cur) !== 'code' });
    if (f.error) return json(res, { success: false, code: 'invalid_field', message: f.error }, 400);
    if (authMethodOf(cur) === 'google') {   // the same account-type rules as the first sign-in
      const acctErr = TAX.checkAccountProfile(cur.auth && cur.auth.account_type, f.role, f.department);
      if (acctErr) return json(res, { success: false, code: 'invalid_field', message: acctErr }, 400);
    }
    const rec = { ...cur, ...f };
    await putJsonSetting(`occupant_${sid}`, rec);
    console.log(`[PWA] Profile updated: ${rec.name} (${sid})`);
    return json(res, { success: true, device_token: tok, profile: selfProfile(rec) });
}

module.exports = [
  { method: 'GET', path: '/api/pwa/auth/mode', handler: signInOptions },
  { method: 'POST', path: '/api/admin/auth-mode', handler: setAuthMode },
  { method: 'POST', path: '/api/pwa/auth/claim', handler: claimAccessCode },
  { method: 'POST', path: '/api/pwa/auth/logout', handler: logoutDevice },
  { method: 'POST', path: '/api/pwa/register', handler: editOwnProfile },
];
