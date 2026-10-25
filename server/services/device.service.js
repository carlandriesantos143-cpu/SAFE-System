/**
 * @file services/device.service.js
 * @description Occupant phone binding (device tokens).
 *
 * A device token is a random value stored as settings row `devtoken_<token>` = <occupant ID>.
 * It is the occupant's credential for I Am Safe / Need Help / profile edits / self-erasure.
 * One occupant = one phone: binding a new phone revokes the others.
 *
 * Revocation keeps a short, PII-free note of WHY a token stopped working (`devrevoked_<token>` =
 * { reason, at }), so the phone can show a factual message instead of always blaming an administrator:
 *   session_replaced  the same account signed in on another device
 *   removed_by_admin  a Building Safety Officer / Super Admin deleted the occupant
 *   reset_by_admin    an officer re-issued the occupant's access code (old phone signed out)
 * Client-initiated revocations (logout, self-erasure, switching accounts on the same phone) store no note.
 * Unknown / expired tokens report `session_expired` (see GET /api/pwa/status).
 *
 * Push tokens: `fcmowner_<last 16 of FCM token>` = device token links a phone's FCM token to its device
 * binding, so revoking the device token also stops emergency pushes to that phone.
 */
const crypto = require('crypto');
const { dbAll, dbRun, dbChanges } = require('../config/db');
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
    else if (cur) await revokeToken(callerTok, null);          // same phone, different account: no note
  }
  tok = tok || crypto.randomBytes(16).toString('hex');
  // One occupant = one phone: every OTHER device of this account is signed out, with the factual reason.
  await revokeOccupantTokens(occupantId, 'session_replaced', tok);
  await dbRun('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)', [`devtoken_${tok}`, String(occupantId)]);
  await dbRun('DELETE FROM settings WHERE key = ?', [`devrevoked_${tok}`]);   // a re-bound token is valid again
  return tok;
}

// ── Revocation (with reason) ────────────────────────────────
const REVOKE_REASONS = new Set(['session_replaced', 'removed_by_admin', 'reset_by_admin']);
const REVOKE_NOTE_TTL_MS = 30 * 24 * 3600 * 1000;   // notes are only needed until the phone next checks in

/**
 * Unbinds one device token, stops pushes to that phone, and (for server-side reasons) records why.
 * @param {string} tok Device token.
 * @param {string|null} reason One of REVOKE_REASONS, or null for client-initiated sign-outs.
 * @returns {Promise<number>} 1 when a binding was removed, else 0.
 */
async function revokeToken(tok, reason) {
  if (!tok) return 0;
  const n = await dbChanges('DELETE FROM settings WHERE key = ?', [`devtoken_${tok}`]);
  await unbindPushTokensOf(tok);
  if (n && reason && REVOKE_REASONS.has(reason)) {
    await dbRun('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)',
      [`devrevoked_${tok}`, JSON.stringify({ reason, at: new Date().toISOString() })]);
    await pruneRevocationNotes();
  }
  return n;
}

/**
 * Revokes every device token of one occupant (optionally keeping one).
 * @param {string} occupantId
 * @param {string|null} reason See revokeToken.
 * @param {string} [exceptTok] Token to keep (the phone that is signing in).
 * @returns {Promise<number>} Number of phones signed out.
 */
async function revokeOccupantTokens(occupantId, reason, exceptTok) {
  const rows = await dbAll("SELECT key FROM settings WHERE key LIKE 'devtoken_%' AND value = ?", [String(occupantId)]);
  let n = 0;
  for (const r of rows) {
    const tok = r.key.slice('devtoken_'.length);
    if (tok !== exceptTok) n += await revokeToken(tok, reason);
  }
  return n;
}

/**
 * Why a token stopped working, if the server revoked it.
 * @param {string} tok
 * @returns {Promise<string|null>} A REVOKE_REASONS value, or null (unknown / expired).
 */
async function revocationReason(tok) {
  if (!validTok(tok)) return null;
  const r = await dbAll('SELECT value FROM settings WHERE key = ?', [`devrevoked_${tok}`]);
  try { const v = r.length ? JSON.parse(r[0].value) : null; return v && REVOKE_REASONS.has(v.reason) ? v.reason : null; }
  catch { return null; }
}

/** Deletes revocation notes older than REVOKE_NOTE_TTL_MS. @returns {Promise<void>} */
async function pruneRevocationNotes() {
  const rows = await dbAll("SELECT key, value FROM settings WHERE key LIKE 'devrevoked_%'");
  for (const r of rows) {
    let at = NaN; try { at = Date.parse(JSON.parse(r.value).at); } catch {}
    if (!Number.isFinite(at) || Date.now() - at > REVOKE_NOTE_TTL_MS) await dbRun('DELETE FROM settings WHERE key = ?', [r.key]);
  }
}

// ── Push tokens linked to a device binding ──────────────────
/** @param {string} fcmToken @returns {string} Suffix used by the fcm_token_* / fcmowner_* keys. */
const pushKey = fcmToken => String(fcmToken).slice(-16);

/**
 * Links an FCM token to the phone's device token. A phone keeps ONE push token: older tokens of the same
 * device are deleted, so one phone never receives the same broadcast twice.
 * @param {string} devTok   Bound device token.
 * @param {string} fcmToken
 * @returns {Promise<number>} Older push tokens removed.
 */
async function bindPushToken(devTok, fcmToken) {
  const k = pushKey(fcmToken);
  const old = await dbAll("SELECT key FROM settings WHERE key LIKE 'fcmowner_%' AND value = ? AND key <> ?", [devTok, `fcmowner_${k}`]);
  for (const r of old) await deletePushToken(r.key.slice('fcmowner_'.length));
  await dbRun('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)', [`fcmowner_${k}`, devTok]);
  return old.length;
}

/**
 * Deletes every push token linked to a device token.
 * @param {string} devTok
 * @returns {Promise<number>} Push tokens removed.
 */
async function unbindPushTokensOf(devTok) {
  const rows = await dbAll("SELECT key FROM settings WHERE key LIKE 'fcmowner_%' AND value = ?", [devTok]);
  for (const r of rows) await deletePushToken(r.key.slice('fcmowner_'.length));
  return rows.length;
}

/**
 * Deletes one push token (by suffix, or by the full FCM token) and its device link.
 * @param {string} fcmTokenOrKey Full FCM token, or the 16-character key suffix.
 * @returns {Promise<number>} 1 when the push token existed.
 */
async function deletePushToken(fcmTokenOrKey) {
  const k = pushKey(fcmTokenOrKey);
  const n = await dbChanges('DELETE FROM settings WHERE key = ?', [`fcm_token_${k}`]);
  await dbRun('DELETE FROM settings WHERE key = ?', [`fcmowner_${k}`]);
  return n;
}

module.exports = { ownerId, deviceToken, isRegisteredDevice, bindDevice,
  revokeToken, revokeOccupantTokens, revocationReason, bindPushToken, unbindPushTokensOf, deletePushToken };
