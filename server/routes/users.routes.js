/**
 * @file routes/users.routes.js
 * @description Admin account management (Super Admin only).
 *
 * List, create, edit and delete Super Admin / Building Safety Officer accounts. Guards prevent self-
 * demotion, self-deletion and removing the last Super Admin. Role or password changes revoke the
 * target account's sessions.
 *
 * Exports a route table (see lib/router.js). Handler bodies are unchanged from the original server/api.js.
 */
const { dbAll, dbRun } = require('../config/db');
const { json, readBody } = require('../lib/http');
const { USERNAME_RX } = require('../lib/sanitize');
const { hashPw, getUser } = require('../middleware/auth');

/**
 * GET /api/auth/users
 * manage admin accounts (superadmin-gated by requiredRole)
 *
 * Access: Super Admin only (superadmin).
 * Responds: 200 (JSON unless noted above).
 *
 * @param {import('http').IncomingMessage} req  Request (req.session is set by middleware/gate.js for admin routes).
 * @param {import('http').ServerResponse}  res
 * @param {string} route  URL path without the query string.
 * @returns {Promise<void>}
 */
async function listUsers(req, res, route) {
    const rows = await dbAll("SELECT key,value FROM settings WHERE key LIKE 'user_%'");
    const users = rows.map(r => { try { const u = JSON.parse(r.value); return { username: r.key.replace('user_', ''), role: u.role }; } catch { return null; } }).filter(Boolean);
    return json(res, users);
}

/**
 * POST /api/auth/users
 *
 * Access: Super Admin only (superadmin).
 * Responds: 200, 400, 409 (JSON unless noted above).
 * Edge case: a malformed JSON body throws and is answered 500 { error } by middleware/error-handler.js.
 *
 * @param {import('http').IncomingMessage} req  Request (req.session is set by middleware/gate.js for admin routes).
 * @param {import('http').ServerResponse}  res
 * @param {string} route  URL path without the query string.
 * @returns {Promise<void>}
 */
async function createUser(req, res, route) {
    const { username, password, role } = JSON.parse(await readBody(req));
    if (!username || !password || !['superadmin', 'buildingadmin'].includes(role))
      return json(res, { success: false, message: 'username, password, role(superadmin|buildingadmin) required' }, 400);
    if (typeof username !== 'string' || !USERNAME_RX.test(username))
      return json(res, { success: false, code: 'invalid_username', message: 'Username must be 3-64 characters: letters, numbers, dot, underscore, @ or hyphen.' }, 400);
    if (typeof password !== 'string' || password.length < 6)
      return json(res, { success: false, code: 'weak_password', message: 'Password must be at least 6 characters.' }, 400);
    // Create only. Editing an existing account goes through PUT /api/auth/users/:username,
    // so "Add" can never silently overwrite another admin's password or role.
    if (await getUser(username))
      return json(res, { success: false, code: 'user_exists', message: 'An account with this username already exists.' }, 409);
    await dbRun("INSERT INTO settings (key,value) VALUES (?,?)", [`user_${username}`, JSON.stringify({ role, pass: hashPw(password) })]);
    console.log(`[AUTH] Created user '${username}' (${role})`);
    return json(res, { success: true });
}

/**
 * PUT /api/auth/users/:param
 * edit an admin account's role and/or reset its password
 * (superadmin-gated by requiredRole). A blank/omitted password keeps the current hash.
 *
 * Access: Super Admin only (superadmin).
 * Responds: 200, 400, 404 (JSON unless noted above).
 *
 * @param {import('http').IncomingMessage} req  Request (req.session is set by middleware/gate.js for admin routes).
 * @param {import('http').ServerResponse}  res
 * @param {string} route  URL path without the query string.
 * @returns {Promise<void>}
 */
async function updateUser(req, res, route) {
    const username = decodeURIComponent(route.replace('/api/auth/users/', ''));
    if (!username) return json(res, { success: false, message: 'username required' }, 400);
    let body;
    try { body = JSON.parse((await readBody(req)) || '{}'); }
    catch { return json(res, { success: false, message: 'Invalid JSON body' }, 400); }
    const role = body.role;
    const password = body.password;
    if (role !== undefined && !['superadmin', 'buildingadmin'].includes(role))
      return json(res, { success: false, message: 'role must be superadmin or buildingadmin' }, 400);
    if (password !== undefined && password !== null && typeof password !== 'string')
      return json(res, { success: false, message: 'password must be a string' }, 400);
    const passChanged = typeof password === 'string' && password.length > 0;
    if (passChanged && password.length < 6)
      return json(res, { success: false, message: 'Password must be at least 6 characters.' }, 400);
    const target = await getUser(username);
    if (!target) return json(res, { success: false, message: 'User not found' }, 404);
    const newRole = role || target.role;
    const roleChanged = newRole !== target.role;
    if (!roleChanged && !passChanged) return json(res, { success: true, changed: false, role: target.role });
    const isSelf = !!(req.session && req.session.user === username);
    // Guard 1: never change your own role (prevents mid-session self-demotion / lockout)
    if (roleChanged && isSelf)
      return json(res, { success: false, message: 'You cannot change your own role.' }, 400);
    // Guard 1b: your own password changes go through My Profile, which verifies the current password
    if (passChanged && isSelf)
      return json(res, { success: false, code: 'use_profile', message: 'Use My Profile to change your own password.' }, 400);
    // Guard 2: never remove the Super Admin role from the LAST Super Admin (prevents total lockout)
    if (roleChanged && target.role === 'superadmin') {
      const rows = await dbAll("SELECT value FROM settings WHERE key LIKE 'user_%'");
      const supers = rows.filter(r => { try { return JSON.parse(r.value).role === 'superadmin'; } catch { return false; } }).length;
      if (supers <= 1) return json(res, { success: false, message: 'Cannot remove the Super Admin role from the last Super Admin.' }, 400);
    }
    const updated = Object.assign({}, target, { role: newRole, pass: passChanged ? hashPw(password) : target.pass });
    await dbRun("INSERT OR REPLACE INTO settings (key,value) VALUES (?,?)", [`user_${username}`, JSON.stringify(updated)]);
    // Sessions store the role at login, so revoke the target's sessions to apply the change now.
    // When a user resets their own password, the session making this request is kept.
    const ownKey = `session_${req.headers['x-safe-token'] || ''}`;
    let revoked = 0;
    const sess = await dbAll("SELECT key, value FROM settings WHERE key LIKE 'session_%'");
    for (const sx of sess) {
      try {
        if (JSON.parse(sx.value).user === username && sx.key !== ownKey) {
          await dbRun("DELETE FROM settings WHERE key = ?", [sx.key]); revoked++;
        }
      } catch {}
    }
    console.log(`[AUTH] Updated user '${username}'${roleChanged ? ` role ${target.role} -> ${newRole}` : ''}${passChanged ? ' (password reset)' : ''}; ${revoked} session(s) revoked`);
    return json(res, { success: true, changed: true, role: newRole, revoked });
}

/**
 * DELETE /api/auth/users/:param
 * revoke an admin account (superadmin-gated by requiredRole)
 *
 * Access: Super Admin only (superadmin).
 * Responds: 200, 400, 404 (JSON unless noted above).
 *
 * @param {import('http').IncomingMessage} req  Request (req.session is set by middleware/gate.js for admin routes).
 * @param {import('http').ServerResponse}  res
 * @param {string} route  URL path without the query string.
 * @returns {Promise<void>}
 */
async function deleteUser(req, res, route) {
    const username = decodeURIComponent(route.replace('/api/auth/users/', ''));
    if (!username) return json(res, { success: false, message: 'username required' }, 400);
    // Guard 1: never delete your own account (prevents mid-session lockout)
    if (req.session && req.session.user === username)
      return json(res, { success: false, message: 'You cannot delete your own account.' }, 400);
    const target = await getUser(username);
    if (!target) return json(res, { success: false, message: 'User not found' }, 404);
    // Guard 2: never delete the LAST Super Admin (prevents total lockout)
    if (target.role === 'superadmin') {
      const rows = await dbAll("SELECT value FROM settings WHERE key LIKE 'user_%'");
      const supers = rows.filter(r => { try { return JSON.parse(r.value).role === 'superadmin'; } catch { return false; } }).length;
      if (supers <= 1) return json(res, { success: false, message: 'Cannot delete the last Super Admin.' }, 400);
    }
    await dbRun("DELETE FROM settings WHERE key = ?", [`user_${username}`]);
    // Revoke that user's active sessions so access is cut immediately
    const sess = await dbAll("SELECT key, value FROM settings WHERE key LIKE 'session_%'");
    for (const sx of sess) { try { if (JSON.parse(sx.value).user === username) await dbRun("DELETE FROM settings WHERE key = ?", [sx.key]); } catch {} }
    console.log(`[AUTH] Deleted user '${username}'`);
    return json(res, { success: true });
}

module.exports = [
  { method: 'GET', path: '/api/auth/users', handler: listUsers },
  { method: 'POST', path: '/api/auth/users', handler: createUser },
  { method: 'PUT', prefix: '/api/auth/users/', handler: updateUser },
  { method: 'DELETE', prefix: '/api/auth/users/', handler: deleteUser },
];
