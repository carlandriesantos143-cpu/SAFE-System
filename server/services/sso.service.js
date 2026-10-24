/**
 * @file services/sso.service.js
 * @description Occupant sign-in policy: auth mode (study / defense / production) and
 *              OLFU Google Workspace SSO checks.
 */
const crypto = require('crypto');
const { dbAll } = require('../config/db');
const { createVerifier } = require('../google-verify');
const { G_CLIENT_ID, G_ALLOWED_DOMAINS, G_ALLOWED_HD, CLAIM_PEPPER } = require('../config/env');
// ── Occupant enrollment & identity (anti-spoofing) ───────────────────────────
// Identity is proven by OLFU Google Workspace SSO or by a single-use access code, never by a typed ID.
// auth_mode (settings): 'study' = access codes only, SSO refused server-side (RDIC/IERC: no real PII);
// 'defense' = codes + SSO; 'production' = SSO + officer-issued codes. Missing/invalid → 'study' (fail closed).

/**
 * Reason a verified Google account is NOT an allowed OLFU Workspace account.
 * Both the Workspace `hd` claim and the e-mail domain must be on GOOGLE_ALLOWED_HD (exact match).
 * @param {{hd?: string, email?: string, email_verified?: boolean}} p Verified ID-token payload.
 * @returns {string|null} null when allowed, otherwise a short reason for the audit log.
 */
function ssoDomainProblem(p) {
  const hd = String(p.hd || '').toLowerCase();
  const email = String(p.email || '').toLowerCase();
  const emailDomain = email.includes('@') ? email.slice(email.lastIndexOf('@') + 1) : '';
  if (p.email_verified !== true) return 'email not verified';
  if (!hd) return `personal Google account (no hd; ${emailDomain || 'no email'})`;
  if (!G_ALLOWED_DOMAINS.includes(hd)) return `hd not allowed (${hd})`;
  if (!G_ALLOWED_DOMAINS.includes(emailDomain)) return `email domain not allowed (${emailDomain || 'none'})`;
  return null;
}
const gVerifier    = createVerifier({ clientId: G_CLIENT_ID });
const AUTH_MODES   = ['study', 'defense', 'production'];
if (!CLAIM_PEPPER) console.warn('[AUTH] CLAIM_PEPPER missing in server/.env: access codes and SSO linking are disabled');
if (!G_CLIENT_ID || !G_ALLOWED_HD) console.warn('[AUTH] GOOGLE_CLIENT_ID / GOOGLE_ALLOWED_HD missing: Google sign-in is disabled');
console.log(`[AUTH] Google ID token verifier: ${gVerifier.engine}`);

/**
 * Current occupant sign-in mode from settings.auth_mode.
 * @returns {Promise<'study'|'defense'|'production'>} 'study' when missing or invalid (fail closed).
 */
async function authMode() {
  const r = await dbAll("SELECT value FROM settings WHERE key='auth_mode'");
  return AUTH_MODES.includes(r[0]?.value) ? r[0].value : 'study';
}

/**
 * Pseudonymous settings key for a Google account (the raw `sub` and the e-mail are never stored).
 * @param {string} sub Google account subject ID.
 * @returns {string} "guser_<hmac>".
 */
// Pseudonymous link key for a Google account (raw `sub` and the email are never stored)
const ssoRef = sub => 'guser_' + crypto.createHmac('sha256', CLAIM_PEPPER).update('sso:' + sub).digest('hex');

module.exports = { AUTH_MODES, authMode, ssoDomainProblem, gVerifier, ssoRef };
