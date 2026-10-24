/**
 * @file services/device.service.js
 * @description Occupant phone binding (device tokens).
 *
 * A device token is a random value stored as settings row `devtoken_<token>` = <occupant ID>.
 * It is the occupant's credential for I Am Safe / Need Help / profile edits / self-erasure.
 * One occupant = one phone: binding a new phone revokes the others.
 */
const crypto = require('crypto');
const { dbAll, dbRun } = require('../config/db');
const { validTok } = require('../lib/sanitize');

/**
 * Occupant ID a device token belongs to.
 * @param {string} tok Device token.
 * @returns {Promise<string|null>} null when the token is not bound.
 */
async function ownerId(tok) {
  const r = await dbAll("SELECT value FROM settings WHERE key=?", [`devtoken_${tok}`]);
  return r.length ? String(r[0].value) : null;
}

/**
 * Device token sent by the phone: `x-device-token` header first, then body.device_token.
 * @param {import('http').IncomingMessage} req
 * @param {object} [body] Parsed request body.
 * @returns {string} '' when none was sent.
 */
function deviceToken(req, body) {
  return req.headers['x-device-token'] || (body && body.device_token) || '';
}

/**
 * True when the token has a valid shape and is bound to an occupant.
 * @param {string} token
 * @returns {Promise<boolean>}
 */
async function isRegisteredDevice(token) {
  if (!token || !/^[a-z0-9-]{8,64}$/i.test(token)) return false;
  const rows = await dbAll("SELECT value FROM settings WHERE key = ?", [`devtoken_${token}`]);
  return rows.length > 0;
}

/**
 * Binds a phone to an occupant after identity was proven (access code or Google SSO).
 * The ONLY place a device token is created. Reuses the caller's token when it already belongs to this
 * occupant, otherwise mints a new one, and revokes every other token of this occupant.
 * @param {string} callerTok  Token the phone already holds ('' when none).
 * @param {string} occupantId Occupant (Student / Employee / Visitor) ID.
 * @returns {Promise<string>} The token the phone must keep.
 */
async function bindDevice(callerTok, occupantId) {
  let tok = null;
  if (validTok(callerTok)) {
    const cur = await ownerId(callerTok);
    if (cur === String(occupantId)) tok = callerTok;
    else if (cur) await dbRun('DELETE FROM settings WHERE key = ?', [`devtoken_${callerTok}`]);
  }
  tok = tok || crypto.randomBytes(16).toString('hex');
  await dbRun("DELETE FROM settings WHERE key LIKE 'devtoken_%' AND value = ? AND key <> ?", [String(occupantId), `devtoken_${tok}`]);
  await dbRun('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)', [`devtoken_${tok}`, String(occupantId)]);
  return tok;
}

module.exports = { ownerId, deviceToken, isRegisteredDevice, bindDevice };
