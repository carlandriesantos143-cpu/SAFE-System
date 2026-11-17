// SAFE System — API Server v1.4
// Run: node api.js
// Occupant PWA: http://localhost:8080/  (redirects to /safe-alert/) · Admin dashboard: http://localhost:8080/admin

/**
 * @file server/api.js
 * @description Entry point of the SAFE server: HTTP server, static file routing and boot sequence.
 *
 * Request flow for /api/*:  middleware/gate.js (session + role)  →  lib/router.js  →  routes/*.routes.js
 * Everything else is served from dashboard/ or safe-alert/ by lib/http.js (path-traversal guarded).
 *
 * Entry routes (PWA-first):
 *   /                          302 → /safe-alert/          (occupants: the earthquake app is the front door)
 *   /admin, /admin/, /dashboard  302 → /dashboard/overview   (security guards, Safety Officers, IT)
 *   /dashboard/*               the admin dashboard (dashboard/ folder, extensionless clean URLs)
 *   /index.html, /login.html, /manage.html, /css/*, /js/* …  still served from dashboard/ (older bookmarks)
 *
 * Folder map:
 *   config/      env.js (paths, ports, secrets), db.js (SQLite), fcm.js (push)
 *   lib/         http.js (JSON/static helpers), router.js (route matching), sanitize.js (input helpers)
 *   middleware/  gate.js, auth.js (scrypt + sessions), rbac.js (roles), rate-limit.js, error-handler.js
 *   services/    audit, retention (RA 10173), settings, device tokens, SSO, occupant records
 *   routes/      one file per feature area; routes/index.js lists them all
 *   mqtt-client.js  HiveMQ (MQTT over TLS) ingest + safe/cmd/* publishing
 */
const http = require('http');
const path = require('path');
const { PORT, DASH_DIR, PWA_DIR } = require('./config/env');   // must load first: sets SAFE_INTERNAL_KEY
const mqttClient = require('./mqtt-client');
const { dbRun } = require('./config/db');
const { serveStatic, serveFile, redirect } = require('./lib/http');
const { matchRoute } = require('./lib/router');
const { gate } = require('./middleware/gate');
const { notFound, serverError } = require('./middleware/error-handler');
const { purgeRetention, PURGE_INTERVAL_MS } = require('./services/retention.service');
const { ensureThresholdDefault, getConfigSettings } = require('./services/settings.service');
const { sealLegacyCodes, loadBuildingName } = require('./services/occupant.service');
const { ensureDrillLog } = require('./services/drill.service');   // drill_log table (created if missing)
require('./services/sso.service');                                  // logs the sign-in configuration at boot
const ROUTES = require('./routes');

/**
 * Handles one /api/ request: access gate, then the matching route handler, else 404.
 * @param {import('http').IncomingMessage} req
 * @param {import('http').ServerResponse}  res
 * @param {string} route URL path without the query string.
 * @returns {Promise<void>} Rejections are answered 500 by the server callback below.
 */
async function api(req, res, route) {
  if (!(await gate(req, res, route))) return;
  const hit = matchRoute(ROUTES, req.method, route);
  if (!hit) return notFound(res);
  return hit.route.handler(req, res, route, hit.params);
}

// ── Server ──────────────────────────────────────────────────────────────────
http.createServer(async (req, res) => {
  const route = req.url.split('?')[0];
  const qs = req.url.includes('?') ? '?' + req.url.split('?').slice(1).join('?') : '';

  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin':'*',
      'Access-Control-Allow-Headers':'Content-Type,x-safe-token,x-device-token',
      'Access-Control-Allow-Methods':'GET,POST,OPTIONS',
    });
    return res.end();
  }

  if (route.startsWith('/api/')) {
    return api(req, res, route).catch(e => serverError(res, e));
  }

  // ── Trailing slash & broken relative asset normalizer para sa .html files ──
  if (route.includes('.html/')) {
    const clean = route.replace(/\.html\/.*$/, (m) => m === '.html/' ? '.html' : m.replace('.html/', '/'));
    if (clean === '/dashboard/index.html' || clean === '/dashboard/overview.html') {
      return redirect(res, '/dashboard/overview' + qs);
    }
    const cleanUrl = (clean.startsWith('/dashboard/') && clean.endsWith('.html'))
      ? clean.slice(0, -5)
      : clean;
    return redirect(res, cleanUrl + qs);
  }

  // ── Trailing slash normalizer para sa extensionless /dashboard/<page>/ ──
  if (route.startsWith('/dashboard/') && route !== '/dashboard/' && route.endsWith('/')) {
    const trimmed = route.replace(/\/+$/, '');
    if (trimmed === '/dashboard/index') return redirect(res, '/dashboard/overview' + qs);
    return redirect(res, trimmed + qs);
  }

  // ── Entry routes & Overview Clean URL (/dashboard/overview) ──
  if (route === '/') return redirect(res, '/safe-alert/');
  if (
    route === '/admin' ||
    route === '/admin/' ||
    route === '/dashboard' ||
    route === '/dashboard/' ||
    route === '/dashboard/index' ||
    route === '/dashboard/index.html' ||
    route === '/dashboard/overview.html'
  ) {
    return redirect(res, '/dashboard/overview' + qs);
  }

  // ── Clean URL redirect: itago ang .html sa lahat ng iba pang /dashboard/*.html pages ──
  if (route.startsWith('/dashboard/') && route.endsWith('.html')) {
    return redirect(res, route.slice(0, -5) + qs);
  }

  if (route === '/firebase-messaging-sw.js') {
    serveFile(res, path.join(PWA_DIR, 'firebase-messaging-sw.js'));
  } else if (route === '/manifest.json') {
    serveFile(res, path.join(PWA_DIR, 'manifest.json'));
  } else if (route === '/icon-192.png') {
    serveFile(res, path.join(PWA_DIR, 'icon-192.png'));
  } else if (route === '/icon-512.png') {
    serveFile(res, path.join(PWA_DIR, 'icon-512.png'));
  } else if (route.startsWith('/safe-alert/')) {
    const sub = route.replace('/safe-alert/', '') || 'index.html';
    serveStatic(res, PWA_DIR, sub);
  } else if (route.startsWith('/dashboard/')) {
    const rawSub = route.replace('/dashboard/', '');
    const sub = (!rawSub || rawSub === 'overview') ? 'index.html' : rawSub;
    serveStatic(res, DASH_DIR, sub);
  } else {
    serveStatic(res, DASH_DIR, (route === '/' || route === '/index.html') ? 'index.html' : route.slice(1));
  }

}).listen(PORT, '0.0.0.0', () => {
  console.log(`
╔══════════════════════════════════════════╗
║   SAFE System — Dashboard API v1.4       ║
╠══════════════════════════════════════════╣
║  Dashboard  → http://localhost:${PORT}/admin  ║
║  API        → http://localhost:${PORT}/api/  ║
║  PWA        → http://localhost:${PORT}/  (→ /safe-alert/) ║
║  MQTT cmds  → HiveMQ Cloud               ║
╚══════════════════════════════════════════╝`);
});

// Seed / migrate the calibrated 0.9 m/s² threshold before the MQTT client can re-sync settings to the node.
ensureThresholdDefault().then(sealLegacyCodes).finally(loadBuildingName).finally(ensureDrillLog).finally(() => mqttClient.start({ dbRun, getSettings: getConfigSettings }));

// ── DPA retention purge: on boot + every 6 h ──
purgeRetention('startup');
setInterval(() => purgeRetention('interval'), PURGE_INTERVAL_MS);