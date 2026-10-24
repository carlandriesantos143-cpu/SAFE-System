/**
 * @file config/env.js
 * @description Server configuration in one place: file paths, ports, broker address, Firebase project,
 *              Google Workspace sign-in settings and the access-code pepper.
 *
 * Loads server/.env first (dotenv is optional). It also creates SAFE_INTERNAL_KEY, a random per-process
 * secret that mqtt-client.js (same process) sends in the `x-safe-internal` header when it calls
 * POST /api/fcm/notify. It MUST be set in process.env before mqtt-client.js is required, so
 * server/api.js requires this file first.
 *
 * Paths are resolved relative to the repository root (this file lives in server/config/).
 */
const path   = require('path');
const crypto = require('crypto');
try { require('dotenv').config({ path: path.join(__dirname, '..', '.env') }); } catch (e) { /* dotenv optional */ }
// Internal key so mqtt-client.js (same process) can call /api/fcm/notify after the RBAC gate.
// Without it the internal POST got 401 and earthquake/drill pushes failed silently.
// cloudflared also connects from 127.0.0.1, so a loopback check alone is NOT enough — the key is the guard.
const SAFE_INTERNAL_KEY = crypto.randomBytes(24).toString('hex');
process.env.SAFE_INTERNAL_KEY = SAFE_INTERNAL_KEY;

const DB_PATH        = path.join(__dirname, '..', '..', 'safe_data.db');
const PORT           = 8080;
const DASH_DIR       = path.join(__dirname, '..', '..', 'dashboard');
const PWA_DIR        = path.join(__dirname, '..', '..', 'safe-alert');
const FCM_PROJECT_ID = 'safe-system-34ac9';
const FCM_SA_PATH    = path.join(__dirname, '..', 'firebase-service-account.json');
const BROKER         = process.env.MQTT_HOST || '508c3c27fc4d4a7fa149ab3979e31d49.s1.eu.hivemq.cloud';
const BROKER_PORT    = process.env.MQTT_PORT || 8883;

// ── Google Workspace SSO + access codes ─────────────────────────────────────
const G_CLIENT_ID  = process.env.GOOGLE_CLIENT_ID || '';
// Comma-separated allow-list of OLFU Google Workspace domains, matched EXACTLY (no suffix match, so
// "evilfatima.edu.ph" or "fatima.edu.ph.example.com" can never pass). e.g. fatima.edu.ph,student.fatima.edu.ph
const G_ALLOWED_DOMAINS = String(process.env.GOOGLE_ALLOWED_HD || '').toLowerCase()
  .split(',').map(d => d.trim().replace(/^@/, '')).filter(Boolean);
const G_ALLOWED_HD = G_ALLOWED_DOMAINS.join(',');
const CLAIM_PEPPER = process.env.CLAIM_PEPPER || '';

module.exports = {
  SAFE_INTERNAL_KEY, DB_PATH, PORT, DASH_DIR, PWA_DIR, FCM_PROJECT_ID, FCM_SA_PATH, BROKER, BROKER_PORT,
  G_CLIENT_ID, G_ALLOWED_DOMAINS, G_ALLOWED_HD, CLAIM_PEPPER,
};
