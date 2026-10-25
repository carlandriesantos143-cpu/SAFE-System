/**
 * @file routes/occupants.routes.js
 * @description Occupant registry for Building Safety Officers.
 *
 * Add occupants and visitors (issuing a single-use access code), list them with their code status,
 * view or re-issue a passcode, and remove an occupant (revoking the phone and headcount record). Also
 * serves the role and department lists.
 *
 * Exports a route table (see lib/router.js). Handler bodies are unchanged from the original server/api.js.
 */
const { dbAll, dbRun, dbChanges } = require('../config/db');
const { CLAIM_PEPPER } = require('../config/env');
const { json, readJson } = require('../lib/http');
const { clipTxt, nowIso } = require('../lib/sanitize');
const { clientIp } = require('../middleware/rate-limit');
const { writeAudit } = require('../services/audit.service');
const { getJsonSetting, putJsonSetting } = require('../services/settings.service');
const { occupantFields, nextVisitorId, authMethodOf, claimUsed } = require('../services/occupant.service');
const TAX   = require('../occupant-taxonomy');
const CODES = require('../access-codes');
const { revokeOccupantTokens } = require('../services/device.service');

/**
 * POST /api/pwa/occupant
 * add an occupant and issue a single-use access code.
 * The code is returned ONCE (only its HMAC is stored); hand it to the occupant to enroll their phone.
 * kind: "visitor" → no ID typed by the officer: the server assigns VIS-YYYY-NNN and binds
 * role "Visitor / Guest" + department "Others: Visitor"; the officer only gives a name, floor and optional contact.
 *
 * Access: Building Safety Officer or Super Admin (buildingadmin+).
 * Responds: 200, 400, 409, 503 (JSON unless noted above).
 *
 * @param {import('http').IncomingMessage} req  Request (req.session is set by middleware/gate.js for admin routes).
 * @param {import('http').ServerResponse}  res
 * @param {string} route  URL path without the query string.
 * @returns {Promise<void>}
 */
async function addOccupant(req, res, route) {
    if (!CLAIM_PEPPER) return json(res, { success: false, message: 'CLAIM_PEPPER is not configured on the server' }, 503);
    const raw = await readJson(req);
    if (!raw) return json(res, { success: false, message: 'Bad request' }, 400);
    const isVisitor = raw.kind === 'visitor';
    const name = clipTxt(raw.name, 80);
    if (!name) return json(res, { success: false, message: isVisitor ? 'Visitor name is required' : 'Full name is required' }, 400);
    let id;
    if (isVisitor) {
      id = await nextVisitorId();
    } else {
      id = clipTxt(raw.student_id, 32);
      if (!/^[A-Za-z0-9-]{3,32}$/.test(id)) return json(res, { success: false, message: 'ID may use letters, numbers and dashes only' }, 400);
      if (/^VIS-/i.test(id)) return json(res, { success: false, message: 'IDs starting with VIS- are reserved for visitor passes' }, 400);
      if (await getJsonSetting(`occupant_${id}`)) return json(res, { success: false, message: 'An occupant with this ID already exists' }, 409);
    }
    const src = isVisitor
      ? { role: TAX.ROLES.Visitor, department: TAX.OTHERS_PREFIX + 'Visitor', floor: raw.floor, contact_number: raw.contact_number }
      : raw;
    const f = occupantFields(src, {}, { allowContact: true });
    if (f.error) return json(res, { success: false, message: f.error }, 400);
    const code = CODES.newAccessCode(), ck = CODES.claimKeyOf(code, CLAIM_PEPPER);
    await putJsonSetting(ck, { occupant_id: id, alias: name, issued_by: req.session?.user || '-', issued_at: nowIso(), used_by: null, used_at: null,
                               code_enc: CODES.sealCode(code, CLAIM_PEPPER) });   // encrypted copy for Manage → View Passcode
    await putJsonSetting(`occupant_${id}`, { name, student_id: id, ...f, consent: false, consent_ts: null,
      ...(isVisitor ? { visitor: true } : {}),
      added_by: req.session?.user || '-', auth: { method: 'code', claim_ref: ck } });
    writeAudit({ username: req.session?.user, role: req.session?.role, action: isVisitor ? 'occupant.add-visitor+code' : 'occupant.add+code', route, method: 'POST', ip: clientIp(req), detail: id });
    // Returned once for the officer's passcode window; the list then shows it as code_status "unclaimed"
    return json(res, { success: true, student_id: id, access_code: code, kind: isVisitor ? 'visitor' : 'occupant', code_status: 'unclaimed' }, 200, { 'Cache-Control': 'no-store' });
}

/**
 * GET /api/pwa/occupants
 * code_status: "enrolled" (a phone is bound) · "unclaimed" (a valid access code is waiting) ·
 * "used" (the code was claimed and is burned, no phone bound now: re-issue needed) · "none".
 * The code itself is never in this list; staff fetch it one at a time (GET /api/manage/occupants/:id/code, audited).
 *
 * Access: Building Safety Officer or Super Admin (buildingadmin+).
 * Responds: 200 (JSON unless noted above).
 *
 * @param {import('http').IncomingMessage} req  Request (req.session is set by middleware/gate.js for admin routes).
 * @param {import('http').ServerResponse}  res
 * @param {string} route  URL path without the query string.
 * @returns {Promise<void>}
 */
async function listOccupants(req, res, route) {
    const rows = await dbAll(`SELECT value FROM settings WHERE key LIKE 'occupant_%'`);
    const bound  = new Set((await dbAll("SELECT value FROM settings WHERE key LIKE 'devtoken_%'")).map(r => String(r.value)));
    const claims = new Map((await dbAll("SELECT key, value FROM settings WHERE key LIKE 'claim_%'")).map(r => {
      let used = false; try { used = claimUsed(JSON.parse(r.value)); } catch {}
      return [r.key, used];
    }));
    const occupants = rows.map(r => {
      try {
        const o = JSON.parse(r.value); const m = authMethodOf(o);
        const ck = o.auth && o.auth.claim_ref;
        o.code_status = bound.has(String(o.student_id)) ? 'enrolled'
          : !(ck && claims.has(ck)) ? 'none' : claims.get(ck) ? 'used' : 'unclaimed';
        delete o.auth; delete o.access_code; o.auth_method = m; return o;
      } catch { return null; }
    }).filter(Boolean);
    return json(res, occupants);
}

/**
 * ANY METHOD /api/manage/occupants/:id/(code|regenerate-code)
 * GET  /api/manage/occupants/:id/code             → { code, name, floor, student_id }   (audited, no-store)
 * → { code }  old code revoked, new code sealed + audited
 * View refuses a code that can no longer be used: 409 enrolled (a phone is bound) or 410 code_used (burned).
 * Re-issue is the re-enrollment path (lost or replaced phone, or after a logout): it burns the old voucher
 * and signs out any phone still linked to this occupant, so only the new code can enroll a phone.
 *
 * Access: Building Safety Officer or Super Admin (buildingadmin+).
 * Responds: 200, 400, 404, 405, 409, 410, 503 (JSON unless noted above).
 *
 * @param {import('http').IncomingMessage} req  Request (req.session is set by middleware/gate.js for admin routes).
 * @param {import('http').ServerResponse}  res
 * @param {string} route  URL path without the query string.
 * @param {RegExpMatchArray} params  Match of the route pattern: [1] = occupant ID, [2] = action.
 * @returns {Promise<void>}
 */
async function occupantPasscode(req, res, route, params) {
  const pcm = params;   // the route regex match: [full, id, action]
    let id; try { id = decodeURIComponent(pcm[1]); } catch { id = ''; }
    const action = pcm[2];
    if (!/^[A-Za-z0-9-]{3,32}$/.test(id)) return json(res, { success: false, message: 'Invalid occupant ID' }, 400);
    if (!CLAIM_PEPPER) return json(res, { success: false, message: 'CLAIM_PEPPER is not configured on the server' }, 503);
    const rec = await getJsonSetting(`occupant_${id}`);
    if (!rec) return json(res, { success: false, message: 'Occupant not found' }, 404);
    const ck = rec.auth && rec.auth.claim_ref;
    const claim = ck ? await getJsonSetting(ck) : null;
    const enrolled = (await dbAll("SELECT key FROM settings WHERE key LIKE 'devtoken_%' AND value = ?", [String(id)])).length > 0;
    const who = { username: req.session?.user, role: req.session?.role, route, ip: clientIp(req) };

    if (action === 'code' && req.method === 'GET') {
      if (enrolled)
        return json(res, { success: false, code: 'enrolled', message: 'This code was used and a phone is linked to this occupant. If that phone was lost or replaced, re-issue a code: the linked phone will be signed out.' }, 409);
      if (claimUsed(claim))
        return json(res, { success: false, code: 'code_used', message: 'This code was already used and cannot be used again (for example, the occupant logged out). Re-issue a code to enroll their phone.' }, 410);
      if (!claim) return json(res, { success: false, code: 'no_code', message: authMethodOf(rec) === 'google'
        ? 'This occupant signs in with an OLFU Google account, not an access code.'
        : 'No access code is on file for this occupant. Use Re-issue to create one.' }, 404);
      const code = CODES.openCode(claim.code_enc, CLAIM_PEPPER);
      if (!code) return json(res, { success: false, code: 'not_retrievable',
        message: 'This code was issued before passcodes could be viewed. Re-issue it to get a viewable code (the old one stops working).' }, 410);
      writeAudit({ ...who, action: 'occupant.code.view', method: 'GET', detail: id });
      return json(res, { success: true, code, name: rec.name, floor: rec.floor, student_id: id }, 200, { 'Cache-Control': 'no-store' });
    }

    if (action === 'regenerate-code' && req.method === 'POST') {
      if (authMethodOf(rec) === 'google')
        return json(res, { success: false, code: 'google_account', message: 'This occupant signs in with an OLFU Google account, not an access code.' }, 400);
      if (claim) await dbRun('DELETE FROM settings WHERE key = ?', [ck]);   // old HMAC claim key invalidated
      const unbound = await revokeOccupantTokens(id, 'reset_by_admin');   // lost / old phone signed out (factual notice on that phone)
      const code = CODES.newAccessCode(), nk = CODES.claimKeyOf(code, CLAIM_PEPPER);
      await putJsonSetting(nk, { occupant_id: id, alias: rec.name, issued_by: req.session?.user || '-', issued_at: nowIso(),
                                 used_by: null, used_at: null, code_enc: CODES.sealCode(code, CLAIM_PEPPER) });
      const next = { ...rec, auth: { ...(rec.auth || {}), method: 'code', claim_ref: nk } };
      delete next.access_code;                                              // no plaintext on the record
      await putJsonSetting(`occupant_${id}`, next);
      writeAudit({ ...who, action: 'occupant.code.regenerate', method: 'POST', detail: id + (unbound ? ` (${unbound} linked phone signed out)` : '') });
      console.log(`[MANAGE] Access code re-issued: ${id}`);
      return json(res, { success: true, code, student_id: id }, 200, { 'Cache-Control': 'no-store' });
    }
    return json(res, { success: false, message: 'Method not allowed' }, 405);
}

/**
 * DELETE /api/pwa/occupant/:param
 *
 * Access: Building Safety Officer or Super Admin (buildingadmin+).
 * Responds: 200, 404 (JSON unless noted above).
 *
 * @param {import('http').IncomingMessage} req  Request (req.session is set by middleware/gate.js for admin routes).
 * @param {import('http').ServerResponse}  res
 * @param {string} route  URL path without the query string.
 * @returns {Promise<void>}
 */
async function deleteOccupant(req, res, route) {
    const id  = decodeURIComponent(route.replace('/api/pwa/occupant/', ''));
    const key = `occupant_${id}`;
    const rows = await dbAll('SELECT key FROM settings WHERE key = ?', [key]);
    if (!rows.length) return json(res, { success: false, message: 'Occupant not found' }, 404);
    const rec = await getJsonSetting(key);
    if (rec && rec.auth && rec.auth.claim_ref) await dbRun('DELETE FROM settings WHERE key = ?', [rec.auth.claim_ref]);   // card revoked
    if (rec && rec.auth && rec.auth.sub_ref)   await dbRun('DELETE FROM settings WHERE key = ?', [rec.auth.sub_ref]);
    await dbRun('DELETE FROM settings WHERE key = ?', [key]);
    // Revoke this occupant's device token(s) so a removed user can no longer post safe/help
    // (their PWA will detect it and force re-registration), and drop their headcount record.
    // The phone is told "removed_by_admin" ONLY here (GET /api/pwa/status → reason); pushes to it stop too.
    await revokeOccupantTokens(id, 'removed_by_admin');
    await dbRun('DELETE FROM settings WHERE key = ?', [`headcount_${id}`]);
    console.log(`[MANAGE] Occupant removed + token revoked: ${id}`);
    return json(res, { success: true });
}

/**
 * ANY METHOD /api/pwa/roles
 * + /api/pwa/departments — same labels the PWA and dashboard store (occupant-taxonomy.js)
 *
 * Access: Public: no admin session (occupant phones authenticate by device token where needed).
 * Responds: 200 (JSON unless noted above).
 *
 * @param {import('http').IncomingMessage} req  Request (req.session is set by middleware/gate.js for admin routes).
 * @param {import('http').ServerResponse}  res
 * @param {string} route  URL path without the query string.
 * @returns {Promise<void>}
 */
async function listRoles(req, res, route) {
  return json(res, Object.values(TAX.ROLES));
}

/**
 * ANY METHOD /api/pwa/departments
 *
 * Access: Public: no admin session (occupant phones authenticate by device token where needed).
 * Responds: 200 (JSON unless noted above).
 *
 * @param {import('http').IncomingMessage} req  Request (req.session is set by middleware/gate.js for admin routes).
 * @param {import('http').ServerResponse}  res
 * @param {string} route  URL path without the query string.
 * @returns {Promise<void>}
 */
async function listDepartments(req, res, route) {
  return json(res, Object.values(TAX.DEPTS));
}

module.exports = [
  { method: 'POST', path: '/api/pwa/occupant', handler: addOccupant },
  { method: 'GET', path: '/api/pwa/occupants', handler: listOccupants },
  { method: '*', pattern: /^\/api\/manage\/occupants\/([^/]+)\/(code|regenerate-code)$/, handler: occupantPasscode },
  { method: 'DELETE', prefix: '/api/pwa/occupant/', handler: deleteOccupant },
  { method: '*', path: '/api/pwa/roles', handler: listRoles },
  { method: '*', path: '/api/pwa/departments', handler: listDepartments },
];
