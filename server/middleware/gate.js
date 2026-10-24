/**
 * @file middleware/gate.js
 * @description The access gate every /api/ request passes before its route handler runs.
 *
 * Order of checks:
 *   1. Public routes (occupant PWA, login, heartbeat) and public GET reads (non-PII) pass through.
 *   2. The internal call from mqtt-client.js to POST /api/fcm/notify passes with the per-process key.
 *   3. Everything else needs an admin session (401) with a high enough role (403).
 * State-changing admin requests are always written to audit_log; reads of personal data are logged
 * at most once per 5 minutes per admin.
 */
const crypto = require('crypto');
const { SAFE_INTERNAL_KEY } = require('../config/env');
const { json } = require('../lib/http');
const { getSession } = require('./auth');
const { roleAtLeast, requiredRole } = require('./rbac');
const { clientIp } = require('./rate-limit');
const { writeAudit, AUDIT_READ, shouldAuditRead } = require('../services/audit.service');
// ── Public routes (no auth required) ─────────────────────────────────────
const PUBLIC = [
  '/api/auth/login',
  '/api/heartbeat',
  '/api/pwa/register',    // EDIT-ONLY profile update; requires a bound device token
  '/api/pwa/auth/mode',   // which sign-in options are on (no PII)
  '/api/pwa/auth/claim',  // single-use access code enrollment (rate-limited)
  '/api/pwa/auth/google', // OLFU Google Workspace SSO (refused in study mode)
  '/api/pwa/auth/logout', // unbind this device (device-token authenticated)
  '/api/pwa/safe',        // requires a registered device token
  '/api/pwa/help',        // requires a registered device token
  '/api/pwa/status',      // PII-free: counts + caller's own status only
  '/api/pwa/forget',      // occupant self-erasure (device-token authenticated)
  '/api/pwa/roles',       // non-PII dropdown lists (register form)
  '/api/pwa/departments',
  '/api/fcm/register',    // device push registration
];

// Non-PII data the occupant PWA legitimately READS (GET only). All writes stay admin-gated.
const PUBLIC_GET = [
  '/api/overview',        // system status / mode (seismic telemetry, no PII)
  '/api/events',          // earthquake event history (no PII)
  '/api/events/stats',    // event summary counts (no PII)
  '/api/manage/building', // building name / assembly area (public safety info)
  '/api/manage/contacts', // emergency hotlines / building contacts (public safety info)
];

/**
 * Runs the access checks for one /api/ request.
 * On success it sets req.session (admin routes only) and returns true.
 * On failure it has already answered 401 { error: 'Unauthorized' } or
 * 403 { error: 'Forbidden', code: 'insufficient_role', need } and returns false.
 * @param {import('http').IncomingMessage} req
 * @param {import('http').ServerResponse}  res
 * @param {string} route URL path without the query string.
 * @returns {Promise<boolean>} true = continue to the route handler.
 */
async function gate(req, res, route) {
  const isPublic =
    PUBLIC.includes(route) ||                                   // exact-match public routes
    (req.method === 'GET' && (PUBLIC_GET.includes(route) ||     // non-PII reads for the PWA
                              route.startsWith('/api/manage/floorplan/'))); // exit-map images (read)
  const isInternal = route === '/api/fcm/notify' && req.method === 'POST' &&
    typeof req.headers['x-safe-internal'] === 'string' &&
    req.headers['x-safe-internal'].length === SAFE_INTERNAL_KEY.length &&
    crypto.timingSafeEqual(Buffer.from(req.headers['x-safe-internal']), Buffer.from(SAFE_INTERNAL_KEY));
  if (!isPublic && !isInternal) {
    const sess = await getSession(req);
    if (!sess) { json(res, { error: 'Unauthorized' }, 401); return false; }
    const need = requiredRole(route, req.method);
    if (!roleAtLeast(sess.role, need)) {
      json(res, { error: 'Forbidden', code: 'insufficient_role', need }, 403); return false;
    }
    req.session = sess;
    // Finding J — log state changes always; PII reads throttled (5-min de-dupe per user+route)
    if (req.method !== 'GET') {
      writeAudit({ username: sess.user, role: sess.role, action: 'action', route, method: req.method, ip: clientIp(req) });
    } else if (AUDIT_READ.has(route) && shouldAuditRead(sess.user, route)) {
      writeAudit({ username: sess.user, role: sess.role, action: 'read', route, method: req.method, ip: clientIp(req) });
    }
  }
  return true;
}

module.exports = { PUBLIC, PUBLIC_GET, gate };
