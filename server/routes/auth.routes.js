/**
 * @file routes/auth.routes.js
 * @description Admin sign-in and self-service password change.
 *
 * Super Admin and Building Safety Officer accounts sign in here and receive an 8-hour session token
 * (x-safe-token).
 *
 * Exports a route table (see lib/router.js). Handler bodies are unchanged from the original server/api.js.
 */
const crypto = require('crypto');
const { dbAll, dbRun } = require('../config/db');
const { json, readBody } = require('../lib/http');
const { hashPw, verifyPw, getUser, pwFailCount, pwFailNote, pwFailReset, PW_FAIL_MAX } = require('../middleware/auth');
const { clientIp } = require('../middleware/rate-limit');
const { writeAudit } = require('../services/audit.service');

/**
 * POST /api/auth/login
 * role-aware, hashed. Accounts come ONLY from user_* records
 * (no hardcoded or legacy plaintext fallback — removed before defense).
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
async function login(req, res, route) {
    const body = JSON.parse(await readBody(req));
    const username = body.username, password = body.password;
    if (typeof username !== 'string' || typeof password !== 'string' || !username || !password)
      return json(res, { success: false }, 401);
    const user = await getUser(username);
    if (!user || !verifyPw(password, user.pass)) {
      writeAudit({ username: username || '-', role: (user && user.role) || '-', action: 'login.fail', route: '/api/auth/login', method: 'POST', ip: clientIp(req) });
      return json(res, { success: false }, 401);
    }
    const token = crypto.randomBytes(32).toString('hex');
    const exp = Date.now() + 8 * 3600 * 1000;   // 8-hour session
    await dbRun("INSERT OR REPLACE INTO settings (key,value) VALUES (?,?)",
                [`session_${token}`, JSON.stringify({ user: username, role: user.role, exp })]);
    writeAudit({ username, role: user.role, action: 'login.success', route: '/api/auth/login', method: 'POST', ip: clientIp(req) });
    return json(res, { success: true, token, role: user.role, username });
}

/**
 * POST /api/auth/change
 * RETIRED. It changed the signed-in user's password without verifying the
 * current password server-side. Replaced by PUT /api/auth/profile/password (My Profile).
 *
 * Access: Super Admin only (superadmin).
 * Responds: 410 (JSON unless noted above).
 *
 * @param {import('http').IncomingMessage} req  Request (req.session is set by middleware/gate.js for admin routes).
 * @param {import('http').ServerResponse}  res
 * @param {string} route  URL path without the query string.
 * @returns {Promise<void>}
 */
async function retiredPasswordChange(req, res, route) {
    return json(res, { success: false, code: 'endpoint_retired', message: 'Use PUT /api/auth/profile/password (My Profile).' }, 410);
}

/**
 * PUT /api/auth/profile/password
 * self-service password change for the SIGNED-IN admin
 * (Super Admin and Building Safety Officer). The current password must verify before the
 * new one is hashed. Failed checks are rate-limited per account (PW_FAIL_MAX per 15 min).
 *
 * Access: Building Safety Officer or Super Admin (buildingadmin+).
 * Responds: 200, 400, 401, 403, 429 (JSON unless noted above).
 *
 * @param {import('http').IncomingMessage} req  Request (req.session is set by middleware/gate.js for admin routes).
 * @param {import('http').ServerResponse}  res
 * @param {string} route  URL path without the query string.
 * @returns {Promise<void>}
 */
async function changeOwnPassword(req, res, route) {
    const uname = req.session && req.session.user;
    if (!uname) return json(res, { success: false, message: 'Unauthorized' }, 401);
    let body;
    try { body = JSON.parse((await readBody(req)) || '{}'); }
    catch { return json(res, { success: false, message: 'Invalid JSON body' }, 400); }
    const cur = body.currentPassword, next = body.newPassword, confirm = body.confirmPassword;
    if (typeof cur !== 'string' || !cur || typeof next !== 'string' || !next)
      return json(res, { success: false, code: 'missing_fields', message: 'Current password and new password are required.' }, 400);
    if (next.length < 6)
      return json(res, { success: false, code: 'weak_password', message: 'New password must be at least 6 characters.' }, 400);
    if (confirm !== undefined && confirm !== next)
      return json(res, { success: false, code: 'confirm_mismatch', message: 'New password and confirmation do not match.' }, 400);
    if (next === cur)
      return json(res, { success: false, code: 'same_password', message: 'New password must be different from the current password.' }, 400);
    const failKey = 'pwchg:' + uname;
    if (pwFailCount(failKey) >= PW_FAIL_MAX)
      return json(res, { success: false, code: 'too_many_attempts', message: 'Too many incorrect attempts. Try again in 15 minutes.' }, 429);
    const user = await getUser(uname);
    if (!user || !verifyPw(cur, user.pass)) {
      pwFailNote(failKey);
      writeAudit({ username: uname, role: req.session.role, action: 'password.change.fail', route, method: req.method, ip: clientIp(req) });
      return json(res, { success: false, code: 'invalid_current_password', message: 'Current password is incorrect.' }, 403);
    }
    pwFailReset(failKey);
    user.pass = hashPw(next);
    await dbRun("INSERT OR REPLACE INTO settings (key,value) VALUES (?,?)", [`user_${uname}`, JSON.stringify(user)]);
    // Sign out the account's OTHER sessions; the session making this request stays valid.
    const ownKey = `session_${req.headers['x-safe-token'] || ''}`;
    let revoked = 0;
    const sess = await dbAll("SELECT key, value FROM settings WHERE key LIKE 'session_%'");
    for (const sx of sess) {
      try {
        if (JSON.parse(sx.value).user === uname && sx.key !== ownKey) {
          await dbRun("DELETE FROM settings WHERE key = ?", [sx.key]); revoked++;
        }
      } catch {}
    }
    writeAudit({ username: uname, role: req.session.role, action: 'password.change', route, method: req.method, ip: clientIp(req) });
    console.log(`[AUTH] '${uname}' changed own password; ${revoked} other session(s) revoked`);
    return json(res, { success: true, revoked });
}

module.exports = [
  { method: 'POST', path: '/api/auth/login', handler: login },
  { method: 'POST', path: '/api/auth/change', handler: retiredPasswordChange },
  { method: 'PUT', path: '/api/auth/profile/password', handler: changeOwnPassword },
];
