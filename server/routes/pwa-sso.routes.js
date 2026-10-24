/**
 * @file routes/pwa-sso.routes.js
 * @description Occupant sign-in with an OLFU Google Workspace account.
 *
 * Refused in study mode. Only verified accounts on the GOOGLE_ALLOWED_HD domains pass. The Google
 * account is linked to one Student / Employee ID once; only a pseudonymous HMAC reference is stored.
 *
 * Exports a route table (see lib/router.js). Handler bodies are unchanged from the original server/api.js.
 */
const { dbAll, dbRun } = require('../config/db');
const { CLAIM_PEPPER, G_CLIENT_ID, G_ALLOWED_HD, G_ALLOWED_DOMAINS } = require('../config/env');
const { json, readJson } = require('../lib/http');
const { clipTxt, nowIso } = require('../lib/sanitize');
const { rateLimit, clientIp } = require('../middleware/rate-limit');
const { writeAudit } = require('../services/audit.service');
const { getJsonSetting, putJsonSetting } = require('../services/settings.service');
const { deviceToken, bindDevice } = require('../services/device.service');
const { authMode, ssoDomainProblem, gVerifier, ssoRef } = require('../services/sso.service');
const { occupantFields, selfProfile } = require('../services/occupant.service');
const TAX   = require('../occupant-taxonomy');

/**
 * POST /api/pwa/auth/google
 * enroll / sign in with an OLFU Google Workspace account.
 *
 * Access: Public: no admin session (occupant phones authenticate by device token where needed).
 * Responds: 200, 400, 401, 403, 409, 429, 503 (JSON unless noted above).
 *
 * @param {import('http').IncomingMessage} req  Request (req.session is set by middleware/gate.js for admin routes).
 * @param {import('http').ServerResponse}  res
 * @param {string} route  URL path without the query string.
 * @returns {Promise<void>}
 */
async function googleSignIn(req, res, route) {
    if (!rateLimit('sso:' + clientIp(req), 60, 60000))
      return json(res, { success: false, message: 'Too many attempts, please wait a minute' }, 429);
    if ((await authMode()) === 'study')
      return json(res, { success: false, code: 'sso_disabled', message: 'Google sign-in is turned off for this session. Use your Visitor Access Code.' }, 403);
    if (!G_CLIENT_ID || !G_ALLOWED_HD || !CLAIM_PEPPER)
      return json(res, { success: false, code: 'sso_not_configured', message: 'Google sign-in is not configured on the server.' }, 503);
    const raw = await readJson(req);
    if (!raw) return json(res, { success: false, message: 'Bad request' }, 400);
    let p;
    try { p = await gVerifier.verify(raw.credential); }
    catch (e) {
      writeAudit({ username: '-', role: 'occupant', action: 'pwa.sso.fail', route, method: 'POST', ip: clientIp(req), detail: String(e.message).slice(0, 80) });
      return json(res, { success: false, code: 'invalid_token', message: 'Google sign-in could not be verified. Please try again.' }, 401);
    }
    const domainProblem = ssoDomainProblem(p);
    if (domainProblem) {
      writeAudit({ username: '-', role: 'occupant', action: 'pwa.sso.domain-rejected', route, method: 'POST', ip: clientIp(req), detail: domainProblem });
      console.log(`[AUTH] SSO rejected: ${domainProblem}`);
      return json(res, { success: false, code: 'domain_not_allowed',
        message: `Use your OLFU Google account (${G_ALLOWED_DOMAINS.map(d => '@' + d).join(' or ')}). Personal accounts are not accepted.` }, 403);
    }
    const ref = ssoRef(p.sub);
    const acct = TAX.accountTypeOfEmail(p.email);   // 'student' | 'employee' | null (only the type is kept)
    const callerTok = deviceToken(req, raw);
    let sid = (await dbAll('SELECT value FROM settings WHERE key = ?', [ref]))[0]?.value || null;
    let cur = sid ? await getJsonSetting(`occupant_${sid}`) : null;
    if (sid && !cur) { await dbRun('DELETE FROM settings WHERE key = ?', [ref]); sid = null; }  // record was removed: link again
    if (!sid) {
      // First sign-in for this Google account: link one Student / Employee ID, exactly once.
      const wanted = clipTxt(raw.student_id, 32);
      if (!wanted || raw.consent !== true)
        return json(res, { success: false, code: 'profile_required', name: clipTxt(p.name, 80), account_type: acct || undefined,
                           message: 'Complete your profile to finish signing in.' }, 400);
      if (!/^[A-Za-z0-9-]{4,32}$/.test(wanted) || /^(SAFE|VIS)-/i.test(wanted))   // SAFE-* demo accounts, VIS-* visitor passes
        return json(res, { success: false, code: 'invalid_id', message: 'Enter your Student / Employee ID (letters, numbers and dashes only).' }, 400);
      if (acct === 'student' && !TAX.ACCOUNT_RULES.student.idPattern.test(wanted))
        return json(res, { success: false, code: 'invalid_id', message: 'Your Student ID must contain numbers only.' }, 400);
      const existing = await getJsonSetting(`occupant_${wanted}`);
      if (existing && (existing.seed || (existing.auth && existing.auth.sub_ref !== ref))) {
        writeAudit({ username: wanted, role: 'occupant', action: 'pwa.sso.id-conflict', route, method: 'POST', ip: clientIp(req) });
        return json(res, { success: false, code: 'id_taken', message: 'This ID is already linked to another account. Please contact the Building Safety Officer.' }, 409);
      }
      const f = occupantFields(raw, existing || {}, { allowContact: true });
      if (f.error) return json(res, { success: false, code: 'invalid_field', message: f.error }, 400);
      if (!f.contact_number) return json(res, { success: false, code: 'invalid_field', message: 'Contact number is required' }, 400);
      const acctErr = TAX.checkAccountProfile(acct, f.role, f.department);   // student → Student + college · employee → staff roles
      if (acctErr) return json(res, { success: false, code: 'invalid_field', message: acctErr }, 400);
      // A verified owner replaces an unverified (legacy, typed-ID) registration of the same ID.
      cur = { ...(existing || {}), ...f, student_id: wanted, consent: true, consent_ts: nowIso() };
      sid = wanted;
      await dbRun('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)', [ref, sid]);
    }
    const rec = { ...cur, name: clipTxt(p.name, 80) || cur.name, student_id: String(sid),
                  auth: { method: 'google', sub_ref: ref, ...(acct ? { account_type: acct } : {}) } };
    await putJsonSetting(`occupant_${sid}`, rec);
    const tok = await bindDevice(callerTok, sid);
    writeAudit({ username: sid, role: 'occupant', action: 'pwa.sso', route, method: 'POST', ip: clientIp(req) });
    console.log(`[PWA] Google SSO enrolled: ${rec.name} (${sid})`);
    return json(res, { success: true, device_token: tok, profile: selfProfile(rec) });
}

module.exports = [
  { method: 'POST', path: '/api/pwa/auth/google', handler: googleSignIn },
];
