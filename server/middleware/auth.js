/**
 * @file middleware/auth.js
 * @description Admin authentication: scrypt password hashing, admin accounts and session tokens.
 *
 * Admin accounts are settings rows `user_<username>` = { role, pass: "<salt>:<scrypt hash>" }.
 * Sessions are settings rows `session_<token>` = { user, role, exp } created by POST /api/auth/login
 * (8 hours) and sent back by the dashboard in the `x-safe-token` header.
 */
const crypto = require('crypto');
const { dbAll, dbRun } = require('../config/db');

/**
 * Hashes a password with scrypt and a random 16-byte salt.
 * @param {string} pw     Plain password.
 * @param {string} [salt] Hex salt (only passed when re-hashing for comparison).
 * @returns {string} "<salt>:<hash>" as stored in user_* records.
 */
function hashPw(pw, salt) { salt = salt || crypto.randomBytes(16).toString('hex');
  return `${salt}:${crypto.scryptSync(String(pw), salt, 32).toString('hex')}`; }

/**
 * Checks a password against a stored "<salt>:<hash>" value in constant time.
 * @param {string} pw     Plain password.
 * @param {string} stored Stored value from the user record.
 * @returns {boolean} false for a wrong password or a malformed stored value.
 */
function verifyPw(pw, stored) {
  try { const [salt, h] = String(stored).split(':');
    const c = crypto.scryptSync(String(pw), salt, 32).toString('hex');
    return crypto.timingSafeEqual(Buffer.from(h, 'hex'), Buffer.from(c, 'hex')); }
  catch { return false; }
}

// Failed "current password" checks on PUT /api/auth/profile/password, per account (in-memory)
const PW_FAIL_MAX = 5, PW_FAIL_WINDOW_MS = 15 * 60 * 1000;
const _pwFail = new Map();

/**
 * Counts recent failed current-password checks for one account and drops expired ones.
 * @param {string} k Key, e.g. "pwchg:<username>".
 * @returns {number} Failures inside the last 15 minutes.
 */
function pwFailCount(k) {
  const now = Date.now();
  const arr = (_pwFail.get(k) || []).filter(t => now - t < PW_FAIL_WINDOW_MS);
  if (arr.length) _pwFail.set(k, arr); else _pwFail.delete(k);
  return arr.length;
}

/**
 * Records one failed current-password check.
 * @param {string} k Key, e.g. "pwchg:<username>".
 * @returns {void}
 */
function pwFailNote(k) { pwFailCount(k); const arr = _pwFail.get(k) || []; arr.push(Date.now()); _pwFail.set(k, arr); }

/**
 * Clears the failure history after a successful password change.
 * @param {string} k Key, e.g. "pwchg:<username>".
 * @returns {void}
 */
function pwFailReset(k) { _pwFail.delete(k); }

/**
 * Loads an admin account.
 * @param {string} username
 * @returns {Promise<{role: string, pass: string}|null>} null when missing or unreadable.
 */
async function getUser(username) {
  const r = await dbAll("SELECT value FROM settings WHERE key=?", [`user_${username}`]);
  try { return r.length ? JSON.parse(r[0].value) : null; } catch { return null; }
}

/**
 * Resolves the admin session from the `x-safe-token` header. An expired session is deleted.
 * @param {import('http').IncomingMessage} req
 * @returns {Promise<{user: string, role: string, exp: number}|null>} null when absent, unknown or expired.
 */
async function getSession(req) {
  const token = req.headers['x-safe-token'];
  if (!token) return null;
  const r = await dbAll("SELECT value FROM settings WHERE key=?", [`session_${token}`]);
  if (!r.length) return null;
  let sn; try { sn = JSON.parse(r[0].value); } catch { return null; }
  if (sn.exp && Date.now() > sn.exp) { await dbRun("DELETE FROM settings WHERE key=?", [`session_${token}`]); return null; }
  return sn;
}

/**
 * True when the request carries a valid admin session.
 * @param {import('http').IncomingMessage} req
 * @returns {Promise<boolean>}
 */
async function isAuthorized(req) { return !!(await getSession(req)); }

module.exports = { hashPw, verifyPw, PW_FAIL_MAX, PW_FAIL_WINDOW_MS, pwFailCount, pwFailNote, pwFailReset, getUser, getSession, isAuthorized };
