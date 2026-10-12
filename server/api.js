// SAFE System — API Server v1.4
// Run: node api.js
// Dashboard: http://localhost:8080

const http     = require('http');
const path     = require('path');
const fs       = require('fs');
const crypto   = require('crypto');
const https    = require('https');
// Internal key so mqtt-client.js (same process) can call /api/fcm/notify after the RBAC gate.
// Without it the internal POST got 401 and earthquake/drill pushes failed silently.
// cloudflared also connects from 127.0.0.1, so a loopback check alone is NOT enough — the key is the guard.
const SAFE_INTERNAL_KEY = crypto.randomBytes(24).toString('hex');
process.env.SAFE_INTERNAL_KEY = SAFE_INTERNAL_KEY;
const mqttClient = require('./mqtt-client');

const DB_PATH        = path.join(__dirname, '..', 'safe_data.db');
const PORT           = 8080;
const DASH_DIR       = path.join(__dirname, '..', 'dashboard');
const PWA_DIR        = path.join(__dirname, '..', 'safe-alert');
const FCM_PROJECT_ID = 'safe-system-34ac9';
const FCM_SA_PATH    = path.join(__dirname, 'firebase-service-account.json');
const BROKER         = process.env.MQTT_HOST || '508c3c27fc4d4a7fa149ab3979e31d49.s1.eu.hivemq.cloud';
const BROKER_PORT    = process.env.MQTT_PORT || 8883;

// ── SQLite ──────────────────────────────────────────────────────────────────
let db;
try {
  const sqlite3 = require('sqlite3').verbose();
  db = new sqlite3.Database(DB_PATH, err => {
    if (err) console.error('[DB] Cannot open:', err.message);
    else     console.log('[DB] Connected →', DB_PATH);
  });
  // Concurrency + latency tuning (5Hz MQTT writes vs 1Hz dashboard reads)
  // Schema + tuning must run in order: serialize() guarantees the audit_log
  // table exists before its index (avoids a boot-time "no such table" crash),
  // and each callback swallows errors so a DDL hiccup never kills the process.
  db.serialize(() => {
    db.run('PRAGMA journal_mode=WAL');    // readers don't block the writer
    db.run('PRAGMA synchronous=NORMAL');  // safe w/ WAL, less fsync stall
    db.run('PRAGMA busy_timeout=3000');   // wait on a lock instead of throwing SQLITE_BUSY
    // Finding J — accountability trail (DPA RA 10173)
    db.run('CREATE TABLE IF NOT EXISTS audit_log (id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT, username TEXT, role TEXT, action TEXT, route TEXT, method TEXT, ip TEXT, detail TEXT)',
      e => { if (e) console.warn('[DB] audit_log create:', e.message); });
    db.run('CREATE INDEX IF NOT EXISTS idx_audit_ts ON audit_log(ts)',
      e => { if (e) console.warn('[DB] audit_log index:', e.message); });
  });
} catch(e) {
  console.warn('[DB] sqlite3 not found — run: npm install sqlite3');
}

function dbAll(sql, params=[]) {
  return new Promise((ok, fail) => {
    if (!db) return ok([]);
    db.all(sql, params, (err, rows) => err ? fail(err) : ok(rows||[]));
  });
}

function dbRun(sql, params=[]) {
  return new Promise((ok, fail) => {
    if (!db) return ok();
    db.run(sql, params, err => err ? fail(err) : ok());
  });
}
// like dbRun but resolves the number of affected rows (for purge reporting)
function dbChanges(sql, params=[]) {
  return new Promise((ok, fail) => {
    if (!db) return ok(0);
    db.run(sql, params, function (err) { err ? fail(err) : ok(this.changes || 0); });
  });
}

// ── Audit log (Finding J) ──────────────────────────────────────────────────
function writeAudit(row) {
  dbRun("INSERT INTO audit_log (ts,username,role,action,route,method,ip,detail) VALUES (?,?,?,?,?,?,?,?)",
    [ new Date().toISOString(), row.username||'-', row.role||'-', row.action||'action',
      row.route||'-', row.method||'-', row.ip||'-', row.detail||null ]).catch(()=>{});
}
// PII-read routes worth logging (throttled so a 15s poll doesn't flood the log)
const AUDIT_READ = new Set(['/api/pwa/headcount','/api/pwa/occupants','/api/auth/users','/api/audit-log']);
const _piiSeen = new Map();
function shouldAuditRead(user, route) {
  const k = user + '|' + route, now = Date.now(), last = _piiSeen.get(k) || 0;
  if (now - last < 5*60*1000) return false;
  _piiSeen.set(k, now); return true;
}

// ── DPA retention purge (RA 10173 — storage limitation) ─────────────────────
const RETENTION = { HEADCOUNT_HOURS: 24, SENSOR_DAYS: 30, EVENT_DAYS: 365 };
const PURGE_INTERVAL_MS = 6 * 3600 * 1000;
async function purgeRetention(reason='auto') {
  const out = { headcount: 0, sensor: 0, events: 0 };
  try {
    // 1) Headcount PII — delete records older than the retention window (their JSON has an ISO timestamp)
    const cutoff = Date.now() - RETENTION.HEADCOUNT_HOURS * 3600 * 1000;
    const hc = await dbAll("SELECT key, value FROM settings WHERE key LIKE 'headcount_%'");
    for (const r of hc) {
      let ts = null; try { ts = Date.parse(JSON.parse(r.value).timestamp); } catch {}
      if (!ts || ts < cutoff) { await dbRun("DELETE FROM settings WHERE key = ?", [r.key]); out.headcount++; }
    }
    // 1b) Expired admin sessions (getSession only deletes one when it is re-used)
    const ss = await dbAll("SELECT key, value FROM settings WHERE key LIKE 'session_%'");
    for (const r of ss) {
      let exp = 0; try { exp = JSON.parse(r.value).exp || 0; } catch {}
      if (!exp || Date.now() > exp) await dbRun("DELETE FROM settings WHERE key = ?", [r.key]);
    }
    // 2) Raw sensor stream + 3) event log — keep only the last N days
    out.sensor = await dbChanges("DELETE FROM sensor_readings WHERE timestamp < datetime('now','localtime',?)", [`-${RETENTION.SENSOR_DAYS} days`]);
    out.events = await dbChanges("DELETE FROM earthquake_events WHERE timestamp < datetime('now','localtime',?)", [`-${RETENTION.EVENT_DAYS} days`]);
    console.log(`[PURGE] (${reason}) headcount=${out.headcount}, sensor=${out.sensor}, events=${out.events}`);
  } catch (e) { console.warn('[PURGE] error:', e.message); }
  return out;
}

// ── MQTT Publish via native client (mqtt-client.js) ──
const mqttPublish = mqttClient.publish;

// ── FCM V1 via Service Account ───────────────────────────────────────────────
async function getFCMAccessToken() {
  const sa      = JSON.parse(fs.readFileSync(FCM_SA_PATH));
  const now     = Math.floor(Date.now() / 1000);
  const header  = Buffer.from(JSON.stringify({ alg:'RS256', typ:'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify({
    iss:   sa.client_email,
    sub:   sa.client_email,
    aud:   'https://oauth2.googleapis.com/token',
    iat:   now,
    exp:   now + 3600,
    scope: 'https://www.googleapis.com/auth/firebase.messaging',
  })).toString('base64url');

  const sign = crypto.createSign('RSA-SHA256');
  sign.update(`${header}.${payload}`);
  const sig = sign.sign(sa.private_key, 'base64url');
  const jwt = `${header}.${payload}.${sig}`;

  const params = new URLSearchParams({
    grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
    assertion:  jwt,
  });

  return new Promise((ok, fail) => {
    const req2 = https.request({
      hostname: 'oauth2.googleapis.com',
      path:     '/token',
      method:   'POST',
      headers:  { 'Content-Type': 'application/x-www-form-urlencoded' },
    }, res2 => {
      let d = '';
      res2.on('data', c => d += c);
      res2.on('end', () => {
        try { ok(JSON.parse(d).access_token); }
        catch { fail(new Error('FCM token parse error')); }
      });
    });
    req2.on('error', fail);
    req2.write(params.toString());
    req2.end();
  });
}

async function sendFCMNotification(title, body, data = {}) {
  const rows = await dbAll("SELECT key, value FROM settings WHERE key LIKE 'fcm_token_%'");
  if (!rows.length) { console.log('[FCM] No registered devices'); return; }
  const keyByToken = new Map(rows.map(r => [r.value, r.key]));

  let accessToken;
  try { accessToken = await getFCMAccessToken(); }
  catch(e) { console.error('[FCM] Token error:', e.message); return; }

  for (const row of rows) {
    const token   = row.value;
    const payload = JSON.stringify({
      message: {
        token,
        data: { ...data, title, body },
        android: { priority: 'high' },
        webpush: {
          headers: { Urgency: 'high' },
        },
      },
    });

    await new Promise((ok) => {
      const req2 = https.request({
        hostname: 'fcm.googleapis.com',
        path:     `/v1/projects/${FCM_PROJECT_ID}/messages:send`,
        method:   'POST',
        headers:  {
          'Content-Type':  'application/json',
          'Authorization': `Bearer ${accessToken}`,
        },
      }, res2 => {
        let d = '';
        res2.on('data', c => d += c);
        res2.on('end', async () => {
          // Auto-cleanup: burahin ang patay na token (404 / unregistered)
          if (res2.statusCode === 404 || /NotRegistered|Unregistered/i.test(d)) {
            const key = keyByToken.get(token);
            if (key) {
              await dbRun('DELETE FROM settings WHERE key = ?', [key]);
              console.log('[FCM] Pruned dead token:', token.slice(-10));
            }
          } else {
            console.log('[FCM] Sent to:', token.slice(-10), '→', d.slice(0,40));
          }
          ok();
        });
      });
      
      req2.on('error', e => { console.error('[FCM] Send error:', e.message); ok(); });
      req2.write(payload);
      req2.end();
    });
  }
}

// ── HTTP helpers ────────────────────────────────────────────────────────────
function json(res, data, status=200, extraHeaders={}) {
  res.writeHead(status, {
    ...extraHeaders,
    'Content-Type':'application/json',
    'Access-Control-Allow-Origin':'*',
    'Access-Control-Allow-Methods':'GET,POST,PUT,DELETE,OPTIONS',
    'Access-Control-Allow-Headers':'Content-Type,x-safe-token,x-device-token',
  });
  res.end(JSON.stringify(data));
}

// Path-traversal guard (audit 3): "/safe-alert/../server/.env" or "/../safe_data.db" used to be served
// straight from disk (MQTT creds, Firebase key, DB with PII). Only files INSIDE the web root are served.
function serveStatic(res, baseDir, rel) {
  let decoded;
  try { decoded = decodeURIComponent(rel); } catch { res.writeHead(400); return res.end('Bad request'); }
  const base = path.resolve(baseDir);
  const fp = path.resolve(base, '.' + path.sep + decoded);
  if (fp !== base && !fp.startsWith(base + path.sep)) { res.writeHead(404); return res.end('Not found'); }
  if (/(^|[\\/])\./.test(path.relative(base, fp))) { res.writeHead(404); return res.end('Not found'); }  // no dotfiles (.env, .bak-*)
  if (/\.bak[^\\/]*$/i.test(fp)) { res.writeHead(404); return res.end('Not found'); }                      // never serve backups
  return serveFile(res, fp);
}
function serveFile(res, fp) {
  const ext = path.extname(fp);
  const mime = {
    '.html':'text/html',
    '.css':'text/css',
    '.js':'application/javascript',
    '.png':'image/png',
    '.svg':'image/svg+xml',
    '.json':'application/json',
  }[ext] || 'text/plain';
  // Cache policy: never let Cloudflare or the browser pin a stale service worker,
  // HTML, JS or CSS — always revalidate so code updates take effect immediately.
  // Images can be cached for a day.
  let cache = 'no-cache';
  if (fp.endsWith('firebase-messaging-sw.js')) cache = 'no-cache, no-store, must-revalidate';
  else if (ext === '.png' || ext === '.ico' || ext === '.svg') cache = 'public, max-age=86400';
  fs.readFile(fp, (err, data) => {
    if (err) { res.writeHead(404); res.end('Not found'); return; }
    res.writeHead(200, {'Content-Type':mime, 'Cache-Control':cache});
    res.end(data);
  });
}

function readBody(req) {
  return new Promise(ok => { let b=''; req.on('data',d=>b+=d); req.on('end',()=>ok(b)); });
}

async function getSettings() {
  const rows = await dbAll('SELECT key, value FROM settings');
  const s = {};
  rows.forEach(r => s[r.key] = r.value);
  return s;
}

// ── Settings exposure (audit 2) ─────────────────────────────────────────────
// The settings table also stores sessions, device tokens, occupant PII and admin hashes.
// Only these keys may ever leave the server via GET /api/settings.
const CONFIG_KEYS = ['threshold','alert_duration','sustained_shake',
  'node_id','broker_ip','mqtt_port'];
// Only these may be changed via POST /api/settings — runtime detection settings that the
// ESP32 accepts over safe/cmd/*. Node ID / broker / port are firmware constants (config.h).
// confirm_samples removed (audit 3): firmware stores it but the detector never reads it.
const WRITABLE_KEYS = ['threshold','alert_duration','sustained_shake'];
// Same ranges the firmware accepts in mqtt_task.cpp — anything else is rejected, never stored.
const SETTING_RANGES = { threshold: [0.1, 20], sustained_shake: [1, 30], alert_duration: [1, 60] };
// Device-reported diagnostics (written only by mqtt-client.js, never by the UI).
const DIAG_KEYS = ['esp_ip','rssi','free_heap','uptime','uptime_ts','fw_version','ssid',
  'baseline_x','baseline_y','baseline_z','cal_samples','i2c_errors','devid','diag_ts','esp_link'];
async function getConfigSettings() {
  const all = await getSettings(); const out = {};
  for (const k of [...CONFIG_KEYS, ...DIAG_KEYS]) if (all[k] !== undefined && all[k] !== '') out[k] = all[k];
  return out;
}
const DIAG_STALE_MS = 60000;   // diagnostics older than this are reported as stale, not live
function ageMs(ts) { const t = parseInt(ts); return Number.isFinite(t) ? Date.now() - t : null; }

async function isOnline() {
  const rows = await dbAll('SELECT timestamp FROM sensor_readings ORDER BY id DESC LIMIT 1');
  if (!rows.length) return false;
  const last = new Date(rows[0].timestamp.replace(' ','T'));
  return (Date.now() - last.getTime()) < 15000;
}

// ── Auth helpers ────────────────────────────────────────────────────────────
async function isAuthorized(req) { return !!(await getSession(req)); }

// ── RBAC: password hashing, sessions, roles ─────────────────────────────────
function hashPw(pw, salt) { salt = salt || crypto.randomBytes(16).toString('hex');
  return `${salt}:${crypto.scryptSync(String(pw), salt, 32).toString('hex')}`; }
function verifyPw(pw, stored) {
  try { const [salt, h] = String(stored).split(':');
    const c = crypto.scryptSync(String(pw), salt, 32).toString('hex');
    return crypto.timingSafeEqual(Buffer.from(h, 'hex'), Buffer.from(c, 'hex')); }
  catch { return false; }
}
// Username rule for NEW accounts (existing accounts are left as they are)
const USERNAME_RX = /^[A-Za-z0-9._@-]{3,64}$/;
// Failed "current password" checks on PUT /api/auth/profile/password, per account (in-memory)
const PW_FAIL_MAX = 5, PW_FAIL_WINDOW_MS = 15 * 60 * 1000;
const _pwFail = new Map();
function pwFailCount(k) {
  const now = Date.now();
  const arr = (_pwFail.get(k) || []).filter(t => now - t < PW_FAIL_WINDOW_MS);
  if (arr.length) _pwFail.set(k, arr); else _pwFail.delete(k);
  return arr.length;
}
function pwFailNote(k) { pwFailCount(k); const arr = _pwFail.get(k) || []; arr.push(Date.now()); _pwFail.set(k, arr); }
async function getUser(username) {
  const r = await dbAll("SELECT value FROM settings WHERE key=?", [`user_${username}`]);
  try { return r.length ? JSON.parse(r[0].value) : null; } catch { return null; }
}
async function getSession(req) {
  const token = req.headers['x-safe-token'];
  if (!token) return null;
  const r = await dbAll("SELECT value FROM settings WHERE key=?", [`session_${token}`]);
  if (!r.length) return null;
  let sn; try { sn = JSON.parse(r[0].value); } catch { return null; }
  if (sn.exp && Date.now() > sn.exp) { await dbRun("DELETE FROM settings WHERE key=?", [`session_${token}`]); return null; }
  return sn;
}
const ROLE_RANK = { buildingadmin: 1, superadmin: 2 };
const roleAtLeast = (role, min) => (ROLE_RANK[role] || 0) >= (ROLE_RANK[min] || 99);
function requiredRole(route, method) {
  const rules = [
    [/^\/api\/pwa\/headcount$/,        'GET',    'buildingadmin'],
    [/^\/api\/pwa\/occupants$/,        'GET',    'buildingadmin'],
    [/^\/api\/pwa\/occupant\//,        'DELETE', 'buildingadmin'],
    [/^\/api\/pwa\/headcount\/clear$/, 'POST',   'buildingadmin'],
    [/^\/api\/pwa\/headcount\//,       'DELETE', 'buildingadmin'],
    [/^\/api\/pwa\/allclear$/,         'POST',   'buildingadmin'],
    [/^\/api\/cmd\/drill$/,            'POST',   'buildingadmin'],
    [/^\/api\/manage\//,               null,     'buildingadmin'],
    [/^\/api\/fcm\/notify$/,           'POST',   'buildingadmin'],
    [/^\/api\/(overview|events|diagnostics|settings)$/, 'GET', 'buildingadmin'],
    [/^\/api\/events\/stats$/,         'GET',    'buildingadmin'],
    [/^\/api\/sensor\/(latest|history)$/, 'GET',  'buildingadmin'],   // telemetry for DRRMO (was falling through to superadmin)
    [/^\/api\/settings$/,              'POST',   'superadmin'],
    [/^\/api\/cmd\/(calibrate|restart|wifi_reset)$/, 'POST', 'superadmin'],
    [/^\/api\/auth\/profile\/password$/, 'PUT', 'buildingadmin'],   // self-service: every signed-in admin
    [/^\/api\/auth\/(change|users)/,   null,     'superadmin'],
    [/^\/api\/audit-log$/,             'GET',    'superadmin'],
    [/^\/api\/admin\/purge$/,          'POST',   'superadmin'],
  ];
  for (const [rx, m, role] of rules) if (rx.test(route) && (!m || m === method)) return role;
  return 'superadmin';
}
async function ownerId(tok) {
  const r = await dbAll("SELECT value FROM settings WHERE key=?", [`devtoken_${tok}`]);
  return r.length ? String(r[0].value) : null;
}

// ── PWA occupant security: rate limiting + per-device token ──────────────────
// Rate limit PER DEVICE TOKEN (not per IP): a whole building shares one public
// IP over Wi-Fi during a quake, so per-IP limiting would block everyone.
const _rl = new Map();
function rateLimit(bucket, max, windowMs) {
  const now = Date.now();
  const arr = (_rl.get(bucket) || []).filter(t => now - t < windowMs);
  arr.push(now);
  _rl.set(bucket, arr);
  if (_rl.size > 5000) { for (const [k, v] of _rl) if (!v.some(t => now - t < windowMs)) _rl.delete(k); } // prune
  return arr.length <= max;
}
function clientIp(req) {
  return (req.headers['x-forwarded-for'] || '').split(',')[0].trim()
      || req.socket?.remoteAddress || 'unknown';
}
function deviceToken(req, body) {
  return req.headers['x-device-token'] || (body && body.device_token) || '';
}
async function isRegisteredDevice(token) {
  if (!token || !/^[a-z0-9-]{8,64}$/i.test(token)) return false;
  const rows = await dbAll("SELECT value FROM settings WHERE key = ?", [`devtoken_${token}`]);
  return rows.length > 0;
}

// ── API handlers ────────────────────────────────────────────────────────────
async function api(req, res, route) {

  // ── Public routes (no auth required) ─────────────────────────────────────
  const PUBLIC = [
    '/api/auth/login',
    '/api/heartbeat',
    '/api/pwa/register',    // rate-limited; device-scoped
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
    if (!sess) return json(res, { error: 'Unauthorized' }, 401);
    const need = requiredRole(route, req.method);
    if (!roleAtLeast(sess.role, need)) {
      return json(res, { error: 'Forbidden', code: 'insufficient_role', need }, 403);
    }
    req.session = sess;
    // Finding J — log state changes always; PII reads throttled (5-min de-dupe per user+route)
    if (req.method !== 'GET') {
      writeAudit({ username: sess.user, role: sess.role, action: 'action', route, method: req.method, ip: clientIp(req) });
    } else if (AUDIT_READ.has(route) && shouldAuditRead(sess.user, route)) {
      writeAudit({ username: sess.user, role: sess.role, action: 'read', route, method: req.method, ip: clientIp(req) });
    }
  }

  // POST /api/auth/login — role-aware, hashed. Accounts come ONLY from user_* records
  // (no hardcoded or legacy plaintext fallback — removed before defense).
  if (route === '/api/auth/login' && req.method === 'POST') {
    const body = JSON.parse(await readBody(req));
    const username = body.username, password = body.password;
    if (typeof username !== 'string' || typeof password !== 'string' || !username || !password)
      return json(res, { success: false }, 401);
    const user = await getUser(username);
    if (!user || !verifyPw(password, user.pass)) {
      writeAudit({ username: username || '-', role: (user && user.role) || '-', action: 'login.fail', route: '/api/auth/login', method: 'POST', ip: clientIp(req) });
      return json(res, { success: false }, 401);
    }
    const token = crypto.randomBytes(32).toString('hex');
    const exp = Date.now() + 8 * 3600 * 1000;   // 8-hour session
    await dbRun("INSERT OR REPLACE INTO settings (key,value) VALUES (?,?)",
                [`session_${token}`, JSON.stringify({ user: username, role: user.role, exp })]);
    writeAudit({ username, role: user.role, action: 'login.success', route: '/api/auth/login', method: 'POST', ip: clientIp(req) });
    return json(res, { success: true, token, role: user.role, username });
  }

  // POST /api/auth/change — RETIRED. It changed the signed-in user's password without verifying the
  // current password server-side. Replaced by PUT /api/auth/profile/password (My Profile).
  if (route === '/api/auth/change' && req.method === 'POST') {
    return json(res, { success: false, code: 'endpoint_retired', message: 'Use PUT /api/auth/profile/password (My Profile).' }, 410);
  }

  // PUT /api/auth/profile/password — self-service password change for the SIGNED-IN admin
  // (Super Admin and Building Safety Officer). The current password must verify before the
  // new one is hashed. Failed checks are rate-limited per account (PW_FAIL_MAX per 15 min).
  if (route === '/api/auth/profile/password' && req.method === 'PUT') {
    const uname = req.session && req.session.user;
    if (!uname) return json(res, { success: false, message: 'Unauthorized' }, 401);
    let body;
    try { body = JSON.parse((await readBody(req)) || '{}'); }
    catch { return json(res, { success: false, message: 'Invalid JSON body' }, 400); }
    const cur = body.currentPassword, next = body.newPassword, confirm = body.confirmPassword;
    if (typeof cur !== 'string' || !cur || typeof next !== 'string' || !next)
      return json(res, { success: false, code: 'missing_fields', message: 'Current password and new password are required.' }, 400);
    if (next.length < 6)
      return json(res, { success: false, code: 'weak_password', message: 'New password must be at least 6 characters.' }, 400);
    if (confirm !== undefined && confirm !== next)
      return json(res, { success: false, code: 'confirm_mismatch', message: 'New password and confirmation do not match.' }, 400);
    if (next === cur)
      return json(res, { success: false, code: 'same_password', message: 'New password must be different from the current password.' }, 400);
    const failKey = 'pwchg:' + uname;
    if (pwFailCount(failKey) >= PW_FAIL_MAX)
      return json(res, { success: false, code: 'too_many_attempts', message: 'Too many incorrect attempts. Try again in 15 minutes.' }, 429);
    const user = await getUser(uname);
    if (!user || !verifyPw(cur, user.pass)) {
      pwFailNote(failKey);
      writeAudit({ username: uname, role: req.session.role, action: 'password.change.fail', route, method: req.method, ip: clientIp(req) });
      return json(res, { success: false, code: 'invalid_current_password', message: 'Current password is incorrect.' }, 403);
    }
    _pwFail.delete(failKey);
    user.pass = hashPw(next);
    await dbRun("INSERT OR REPLACE INTO settings (key,value) VALUES (?,?)", [`user_${uname}`, JSON.stringify(user)]);
    // Sign out the account's OTHER sessions; the session making this request stays valid.
    const ownKey = `session_${req.headers['x-safe-token'] || ''}`;
    let revoked = 0;
    const sess = await dbAll("SELECT key, value FROM settings WHERE key LIKE 'session_%'");
    for (const sx of sess) {
      try {
        if (JSON.parse(sx.value).user === uname && sx.key !== ownKey) {
          await dbRun("DELETE FROM settings WHERE key = ?", [sx.key]); revoked++;
        }
      } catch {}
    }
    writeAudit({ username: uname, role: req.session.role, action: 'password.change', route, method: req.method, ip: clientIp(req) });
    console.log(`[AUTH] '${uname}' changed own password; ${revoked} other session(s) revoked`);
    return json(res, { success: true, revoked });
  }

  // GET/POST /api/auth/users — manage admin accounts (superadmin-gated by requiredRole)
  if (route === '/api/auth/users' && req.method === 'GET') {
    const rows = await dbAll("SELECT key,value FROM settings WHERE key LIKE 'user_%'");
    const users = rows.map(r => { try { const u = JSON.parse(r.value); return { username: r.key.replace('user_', ''), role: u.role }; } catch { return null; } }).filter(Boolean);
    return json(res, users);
  }
  if (route === '/api/auth/users' && req.method === 'POST') {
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

  // PUT /api/auth/users/:username — edit an admin account's role and/or reset its password
  // (superadmin-gated by requiredRole). A blank/omitted password keeps the current hash.
  if (route.startsWith('/api/auth/users/') && req.method === 'PUT') {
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

  // DELETE /api/auth/users/:username — revoke an admin account (superadmin-gated by requiredRole)
  if (route.startsWith('/api/auth/users/') && req.method === 'DELETE') {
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

  // GET /api/heartbeat
  if (route === '/api/heartbeat') {
    const online = await isOnline();
    return json(res, { ok: true, ts: new Date().toISOString(), db: !!db, online, uptime: process.uptime() });
  }

  // GET /api/overview
  if (route === '/api/overview') {
    const latest   = (await dbAll('SELECT * FROM sensor_readings ORDER BY id DESC LIMIT 1'))[0] || null;
    const evtRow   = (await dbAll('SELECT COUNT(*) as total, MAX(timestamp) as last_ts FROM earthquake_events'))[0] || null;
    const lastEv   = (await dbAll('SELECT * FROM earthquake_events ORDER BY timestamp DESC LIMIT 1'))[0] || null;
    const online   = await isOnline();
    const settings = await getSettings();
    let lastPing   = null;
    if (latest) {
      const diff = Math.floor((Date.now() - new Date(latest.timestamp.replace(' ','T')).getTime()) / 1000);
      lastPing = diff < 60 ? `${diff}s ago` : diff < 3600 ? `${Math.floor(diff/60)}m ago`
               : diff < 86400 ? `${Math.floor(diff/3600)}h ago` : `${Math.floor(diff/86400)}d ago`;
    }
    return json(res, {
      sensor: { online, last_ping: lastPing, mode: latest?.mode||null, x: latest?.x_ms2??null, y: latest?.y_ms2??null, z: latest?.z_ms2??null, timestamp: latest?.timestamp||null },
      stats:  {
        total_events: evtRow?.total||0, last_event_date: evtRow?.last_ts||null,
        // ESP32 uptime from safe/system/heartbeat, extrapolated from when it was received; null if not live
        uptime: (online && settings.uptime && ageMs(settings.uptime_ts) !== null)
          ? parseInt(settings.uptime) + Math.floor(ageMs(settings.uptime_ts)/1000) : null,
        server_uptime: Math.floor(process.uptime()),
      },
      // A stale EARTHQUAKE row must never keep the alarm "active" after the node goes silent.
      alert:  { active: online && latest?.mode==='EARTHQUAKE', last_event: lastEv||null },
    });
  }

  // GET /api/sensor/latest
  if (route === '/api/sensor/latest') {
    const rows = await dbAll('SELECT * FROM sensor_readings ORDER BY id DESC LIMIT 1');
    return json(res, rows[0]||null);
  }

  // GET /api/sensor/history
  if (route.startsWith('/api/sensor/history')) {
    const u    = new URL('http://x'+req.url);
    const secs = parseInt(u.searchParams.get('secs'));
    if (Number.isFinite(secs) && secs > 0) {
      // Time-window mode: every reading in the last N seconds (max 1 h), downsampled to ≤ maxPts
      const win    = Math.min(secs, 3600);
      const maxPts = Math.min(Math.max(parseInt(u.searchParams.get('points')) || 600, 60), 1200);
      const rows = await dbAll(
        "SELECT id, timestamp, x_ms2, y_ms2, z_ms2, mode FROM sensor_readings " +
        "WHERE timestamp >= datetime('now','localtime', ?) ORDER BY id ASC", [`-${win} seconds`]);
      if (rows.length <= maxPts) return json(res, rows);
      // keep the max-|value| sample per bucket so quake spikes are never averaged away
      const step = rows.length / maxPts, out = [];
      for (let i = 0; i < maxPts; i++) {
        const b = rows.slice(Math.floor(i*step), Math.floor((i+1)*step));
        out.push(b.reduce((m, r) => Math.max(Math.abs(r.x_ms2),Math.abs(r.y_ms2),Math.abs(r.z_ms2)) >
                                    Math.max(Math.abs(m.x_ms2),Math.abs(m.y_ms2),Math.abs(m.z_ms2)) ? r : m));
      }
      return json(res, out);
    }
    let limit = parseInt(u.searchParams.get('limit'));
    limit = Number.isFinite(limit) ? Math.min(Math.max(limit, 1), 1800) : 60;
    const rows  = await dbAll('SELECT * FROM sensor_readings ORDER BY id DESC LIMIT ?', [limit]);
    return json(res, rows.reverse());
  }

  // GET /api/events
  if (route === '/api/events') {
    return json(res, await dbAll('SELECT * FROM earthquake_events ORDER BY timestamp DESC'));
  }

  // GET /api/events/stats
  if (route === '/api/events/stats') {
    const [r] = await dbAll('SELECT COUNT(*) as total, MAX(peak_x) as mx, MAX(peak_y) as my, MAX(peak_z) as mz, AVG(duration_s) as avg_d FROM earthquake_events');
    if (r?.total) return json(res, { total: r.total, strongest_peak: Math.max(r.mx||0,r.my||0,r.mz||0).toFixed(2), avg_duration: (r.avg_d||0).toFixed(1) });
    return json(res, { total:0, strongest_peak:null, avg_duration:null });
  }

  // GET /api/settings
  if (route === '/api/settings' && req.method === 'GET') {
    return json(res, await getConfigSettings());   // never sessions, tokens, PII or password hashes
  }

  // POST /api/settings
  if (route === '/api/settings' && req.method === 'POST') {
    const body = JSON.parse(await readBody(req));
    const clean = {};
    for (const [k,v] of Object.entries(body)) {
      if (!WRITABLE_KEYS.includes(k)) continue;      // runtime settings only — no user_*, session_*, broker, etc.
      const n = Number(v), [lo, hi] = SETTING_RANGES[k];
      if (!Number.isFinite(n) || n < lo || n > hi)
        return json(res, { success: false, message: `${k} must be between ${lo} and ${hi}` }, 400);
      clean[k] = k === 'threshold' ? String(Math.round(n * 100) / 100) : String(Math.round(n));
    }
    for (const [k,v] of Object.entries(clean))
      await dbRun('INSERT OR REPLACE INTO settings (key,value) VALUES (?,?)', [k, v]);
    let sent = true;
    try {
      if (clean.threshold)       await mqttPublish('safe/cmd/threshold', clean.threshold);
      if (clean.alert_duration)  await mqttPublish('safe/cmd/alert_duration', clean.alert_duration);
      if (clean.sustained_shake) await mqttPublish('safe/cmd/sustained_shake', clean.sustained_shake);
    } catch(e) { sent = false; console.warn('[MQTT] Could not publish:', e.message); }
    return json(res, { success: true, sent });
  }

  // GET /api/diagnostics
  if (route === '/api/diagnostics') {
    const s      = await getSettings();
    const online = await isOnline();
    const diagAge  = ageMs(s.diag_ts);
    const diagLive = online && diagAge !== null && diagAge < DIAG_STALE_MS;
    const upAge    = ageMs(s.uptime_ts);
    const int = v => { const n = parseInt(v); return Number.isFinite(n) ? n : null; };
    const flt = v => { const n = parseFloat(v); return Number.isFinite(n) ? n : null; };
    // Device-reported fields are returned ONLY when the ESP32 sent them recently.
    // Otherwise null → UI shows "—" (no stale or invented values presented as live).
    const dv = v => diagLive ? (v ?? null) : null;
    return json(res, {
      online,
      diag_live:       diagLive,
      diag_age_s:      diagAge !== null ? Math.floor(diagAge/1000) : null,
      esp_ip:          dv(s.esp_ip || null),
      rssi:            dv(int(s.rssi)),
      free_heap:       dv(int(s.free_heap)),
      ssid:            dv(s.ssid || null),
      fw_version:      dv(s.fw_version || null),
      baseline_x:      dv(int(s.baseline_x)),
      baseline_y:      dv(int(s.baseline_y)),
      baseline_z:      dv(int(s.baseline_z)),
      cal_samples:     dv(int(s.cal_samples)),
      i2c_errors:      dv(int(s.i2c_errors)),
      devid:           dv(s.devid || null),
      // uptime comes from the 5 s heartbeat, which current firmware already publishes
      uptime:          (online && int(s.uptime) !== null && upAge !== null)
                         ? int(s.uptime) + Math.floor(upAge/1000) : null,
      last_heartbeat_s: upAge !== null ? Math.floor(upAge/1000) : null,
      // configured values (what the server last sent to the node)
      threshold:       flt(s.threshold),
      sustained_shake: int(s.sustained_shake),
      alert_duration:  int(s.alert_duration),
      broker_ip:       BROKER,                 // the broker this server actually uses
      mqtt_port:       String(BROKER_PORT),
      node_id:         s.node_id || null,
    });
  }

  // POST /api/cmd/calibrate
  if (route === '/api/cmd/calibrate') {
    try {
      await mqttPublish('safe/cmd/calibrate', '1');
      return json(res, { success: true, message: 'Calibration command sent' });
    } catch(e) { return json(res, { success: false, message: e.message }, 500); }
  }

  // POST /api/cmd/drill
  if (route === '/api/cmd/drill') {
    const body = JSON.parse(await readBody(req));
    try {
      await mqttPublish('safe/cmd/drill', body.active ? '1' : '0');
      return json(res, { success: true, message: `Drill ${body.active ? 'started' : 'stopped'}` });
    } catch(e) { return json(res, { success: false, message: e.message }, 500); }
  }

  // POST /api/cmd/restart
  if (route === '/api/cmd/restart') {
    try {
      await mqttPublish('safe/cmd/restart', '1');
      return json(res, { success: true, message: 'Restart command sent' });
    } catch(e) { return json(res, { success: false, message: e.message }, 500); }
  }

  // ── FCM Endpoints ────────────────────────────────────────────────────────

  // POST /api/fcm/register
  if (route === '/api/fcm/register' && req.method === 'POST') {
    const body = JSON.parse(await readBody(req));
    if (body.token) {
      await dbRun(
        "INSERT OR REPLACE INTO settings (key,value) VALUES (?,?)",
        [`fcm_token_${body.token.slice(-16)}`, body.token]
      );
      console.log('[FCM] Token registered:', body.token.slice(-10));
    }
    return json(res, { success: true });
  }

  // POST /api/fcm/notify — called by Node-RED on earthquake event or drill
  if (route === '/api/fcm/notify' && req.method === 'POST') {
    const body    = JSON.parse(await readBody(req));
    const peak    = body.peak || '—';
    const isDrill = body.mode === 'DRILL';
    try {
      await sendFCMNotification(
        isDrill ? '🔔 EARTHQUAKE DRILL' : '🚨 EARTHQUAKE DETECTED',
        isDrill
          ? 'This is a drill. Please follow evacuation procedures · Saint Benedict Hall'
          : `Peak: ${peak} m/s² · Saint Benedict Hall · Take cover immediately!`,
        { mode: isDrill ? 'DRILL' : 'EARTHQUAKE', peak: String(peak) }
      );
      return json(res, { success: true });
    } catch(e) {
      return json(res, { success: false, message: e.message }, 500);
    }
  }

  // ── PWA Endpoints ────────────────────────────────────────────────────────

  // POST /api/pwa/register
  if (route === '/api/pwa/register' && req.method === 'POST') {
    if (!rateLimit('reg:' + clientIp(req), 40, 60000)) {
      return json(res, { success: false, message: 'Too many requests, please slow down' }, 429);
    }
    const raw = JSON.parse(await readBody(req));
    // Whitelist + length-limit + strip markup: this endpoint is public, and these fields are later
    // rendered in the admin dashboard (stored-XSS guard) — never store the raw request body.
    const clip = (v, n) => String(v ?? '').replace(/[<>"`]/g, '').trim().slice(0, n);
    const body = {
      name:           clip(raw.name, 80),
      student_id:     clip(raw.student_id || raw.id, 32),
      contact_number: clip(raw.contact_number, 20),
      role:           clip(raw.role, 40),
      department:     clip(raw.department, 80),
      floor:          clip(raw.floor, 20),
      building:       clip(raw.building || 'Saint Benedict Hall', 60),
      consent:        raw.consent === true,
      consent_ts:     clip(raw.consent_ts, 40),
      device_token:   raw.device_token,
    };
    const occupantId = body.student_id;
    if (!occupantId) {
      return json(res, { success: false, message: 'Student/Employee ID is required' }, 400);
    }

    // This device's token (client sends its own; mint one if missing/invalid).
    let token = (typeof body.device_token === 'string' && /^[a-z0-9-]{8,64}$/i.test(body.device_token))
      ? body.device_token
      : require('crypto').randomBytes(16).toString('hex');

    // De-dup #1 — one device owns one occupant: if this device was previously tied to a
    // DIFFERENT occupant (user re-registered under a new ID), drop that stale record so we
    // never leave a duplicate/orphan behind.
    const prevRows = await dbAll('SELECT value FROM settings WHERE key = ?', [`devtoken_${token}`]);
    const prevId = prevRows[0] && prevRows[0].value;
    if (prevId && String(prevId) !== String(occupantId)) {
      await dbRun('DELETE FROM settings WHERE key = ?', [`occupant_${prevId}`]);
      await dbRun('DELETE FROM settings WHERE key = ?', [`headcount_${prevId}`]);
      console.log(`[PWA] Re-register: replaced old occupant ${prevId} -> ${occupantId}`);
    }

    // Upsert the occupant (keyed by ID → a repeat register updates in place, never duplicates).
    await dbRun(
      `INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)`,
      [`occupant_${occupantId}`, JSON.stringify({ ...body, device_token: undefined })]
    );

    // De-dup #2 — one token per occupant: clear any other tokens pointing at this ID, then
    // bind this device's token. Stops a person accumulating multiple valid device tokens.
    await dbRun('DELETE FROM settings WHERE key LIKE ? AND value = ?', ['devtoken_%', String(occupantId)]);
    await dbRun(
      `INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)`,
      [`devtoken_${token}`, String(occupantId)]
    );
    console.log(`[PWA] Registered occupant: ${body.name} (${occupantId})`);
    return json(res, { success: true, device_token: token });
  }

  // POST /api/pwa/forget — occupant SELF-ERASURE (RA 10173 right to erasure); device-token authenticated
  if (route === '/api/pwa/forget' && req.method === 'POST') {
    const raw = await readBody(req); const body = raw ? JSON.parse(raw) : {};
    const tok = deviceToken(req, body);
    if (!(await isRegisteredDevice(tok))) return json(res, { success: false, code: 'unregistered' }, 401);
    const sid = await ownerId(tok);
    if (sid) {
      await dbRun("DELETE FROM settings WHERE key = ?", [`occupant_${sid}`]);
      await dbRun("DELETE FROM settings WHERE key = ?", [`headcount_${sid}`]);
      await dbRun("DELETE FROM settings WHERE key LIKE 'devtoken_%' AND value = ?", [String(sid)]);
    } else {
      await dbRun("DELETE FROM settings WHERE key = ?", [`devtoken_${tok}`]);
    }
    writeAudit({ username: sid || '-', role: 'occupant', action: 'pwa.self-erase', route: '/api/pwa/forget', method: 'POST', ip: clientIp(req) });
    console.log(`[PWA] Self-erase: occupant ${sid || '(token only)'}`);
    return json(res, { success: true });
  }

  // GET /api/pwa/status?token=... → device registration + PII-FREE headcount (counts + caller's OWN status)
  if (route === '/api/pwa/status' && req.method === 'GET') {
    const u = new URL('http://x' + req.url);
    const tok = u.searchParams.get('token') || deviceToken(req, {});
    const rows = await dbAll("SELECT value FROM settings WHERE key LIKE 'headcount_%'");
    const list = rows.map(r => { try { return JSON.parse(r.value); } catch { return null; } }).filter(Boolean);
    const safe = list.filter(p => p.status === 'safe').length;
    const help = list.filter(p => p.status === 'help').length;
    let me = null;
    const sid = await ownerId(tok);
    if (sid) { const mine = list.find(p => String(p.student_id) === String(sid)); if (mine) me = { status: mine.status }; }
    // registered_total: aggregate COUNT of registered occupants (no names/IDs/contacts) — lets the PWA
    // size its roll-call bar against everyone registered instead of only those who already replied.
    const regRows = await dbAll("SELECT COUNT(*) AS n FROM settings WHERE key LIKE 'occupant_%'");
    const registered_total = regRows[0]?.n || 0;
    return json(res, { registered: await isRegisteredDevice(tok), total: list.length, safe, help, me, registered_total });
  }

  // GET /api/pwa/occupants
  if (route === '/api/pwa/occupants' && req.method === 'GET') {
    const rows = await dbAll(`SELECT value FROM settings WHERE key LIKE 'occupant_%'`);
    const occupants = rows.map(r => {
      try { return JSON.parse(r.value); } catch { return null; }
    }).filter(Boolean);
    return json(res, occupants);
  }

  // POST /api/pwa/safe
  if (route === '/api/pwa/safe' && req.method === 'POST') {
    const body = JSON.parse(await readBody(req));
    const tok = deviceToken(req, body);
    if (!(await isRegisteredDevice(tok))) {
      return json(res, { success: false, code: 'unregistered', message: 'Unregistered device' }, 401);
    }
    if (!rateLimit('safe:' + tok, 15, 60000)) {
      return json(res, { success: false, message: 'Too many requests' }, 429);
    }
    const sid = await ownerId(tok);   // TRUSTED identity from the device token, NOT body.student_id
    if (!sid) return json(res, { success: false, code: 'unregistered' }, 401);
    const occRow = await dbAll("SELECT value FROM settings WHERE key=?", [`occupant_${sid}`]);
    let prof = {}; try { prof = occRow.length ? JSON.parse(occRow[0].value) : {}; } catch {}
    await dbRun(
      `INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)`,
      [`headcount_${sid}`, JSON.stringify({
        name:       prof.name || body.name,
        student_id: sid,
        role:       prof.role || body.role,
        department: prof.department || body.department,
        floor:      prof.floor || body.floor,
        building:   prof.building || body.building,
        status:     'safe',
        is_drill:   body.is_drill || false,
        timestamp:  new Date().toISOString(),
      })]
    );
    console.log(`[PWA] I Am Safe: ${prof.name || body.name} (${sid})`);
    return json(res, { success: true });
  }

  // POST /api/pwa/help
  if (route === '/api/pwa/help' && req.method === 'POST') {
    const body = JSON.parse(await readBody(req));
    const tok = deviceToken(req, body);
    if (!(await isRegisteredDevice(tok))) {
      return json(res, { success: false, code: 'unregistered', message: 'Unregistered device' }, 401);
    }
    if (!rateLimit('help:' + tok, 15, 60000)) {
      return json(res, { success: false, message: 'Too many requests' }, 429);
    }
    const sid = await ownerId(tok);   // TRUSTED identity from the device token, NOT body.student_id
    if (!sid) return json(res, { success: false, code: 'unregistered' }, 401);
    const occRow = await dbAll("SELECT value FROM settings WHERE key=?", [`occupant_${sid}`]);
    let prof = {}; try { prof = occRow.length ? JSON.parse(occRow[0].value) : {}; } catch {}
    await dbRun(
      `INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)`,
      [`headcount_${sid}`, JSON.stringify({
        name:       prof.name || body.name,
        student_id: sid,
        role:       prof.role || body.role || '—',
        department: prof.department || body.department || '—',
        floor:      prof.floor || body.floor,
        building:   prof.building || body.building,
        status:     'help',
        timestamp:  new Date().toISOString(),
      })]
    );
    console.log(`[PWA] Need Help: ${prof.name || body.name} (${sid})`);
    return json(res, { success: true });
  }

  // GET /api/pwa/headcount
  if (route === '/api/pwa/headcount') {
    const rows = await dbAll(`SELECT key, value FROM settings WHERE key LIKE 'headcount_%'`);
    const list = rows.map(r => {
      try { return JSON.parse(r.value); } catch { return null; }
    }).filter(Boolean);
    // Feature D: enrich each record with contact_number from the occupant registry (join by student_id)
    const occRows = await dbAll(`SELECT value FROM settings WHERE key LIKE 'occupant_%'`);
    const contactById = {};
    for (const o of occRows) {
      try {
        const occ = JSON.parse(o.value);
        const id  = String(occ.student_id || occ.id || '').trim();
        if (id) contactById[id] = occ.contact_number || occ.contact || '';
      } catch {}
    }
    for (const p of list) {
      if (!p.contact_number) {
        const c = contactById[String(p.student_id || '').trim()];
        if (c) p.contact_number = c;
      }
    }
    const safe  = list.filter(p => p.status === 'safe').length;
    const help  = list.filter(p => p.status === 'help').length;
    const total = list.length;
    return json(res, { total, safe, help, list });
  }

  // POST /api/pwa/allclear
  if (route === '/api/pwa/allclear' && req.method === 'POST') {
    await dbRun(
      `INSERT OR REPLACE INTO settings (key, value) VALUES ('allclear_ts', ?)`,
      [new Date().toISOString()]
    );
    const rows = await dbAll(`SELECT key FROM settings WHERE key LIKE 'headcount_%'`);
    for (const r of rows) await dbRun(`DELETE FROM settings WHERE key = ?`, [r.key]);
    try {
      await sendFCMNotification(
        '✅ All Clear — Saint Benedict Hall',
        'The building has been declared safe. You may return to your area.',
        { mode: 'ALLCLEAR' }
      );
    } catch(e) { console.warn('[FCM] All Clear notify error:', e.message); }
    console.log('[PWA] All Clear sent');
    return json(res, { success: true });
  }

  // GET /api/pwa/allclear
  if (route === '/api/pwa/allclear' && req.method === 'GET') {
    const rows = await dbAll(`SELECT value FROM settings WHERE key = 'allclear_ts'`);
    return json(res, { allclear: rows.length > 0, timestamp: rows[0]?.value || null });
  }

  // DELETE /api/pwa/headcount/:id — remove ONE headcount record (admin only)
  if (route.startsWith('/api/pwa/headcount/') && route !== '/api/pwa/headcount/clear' && req.method === 'DELETE') {
    if (!(await isAuthorized(req))) return json(res, { error: 'Unauthorized' }, 401);
    const id  = decodeURIComponent(route.replace('/api/pwa/headcount/', ''));
    const key = `headcount_${id}`;
    const rows = await dbAll('SELECT key FROM settings WHERE key = ?', [key]);
    if (!rows.length) return json(res, { success: false, message: 'Record not found' }, 404);
    await dbRun('DELETE FROM settings WHERE key = ?', [key]);
    console.log(`[MANAGE] Headcount record removed: ${id}`);
    return json(res, { success: true });
  }

  // POST /api/pwa/headcount/clear — wipe ALL headcount, NO FCM (admin cleanup only)
  if (route === '/api/pwa/headcount/clear' && req.method === 'POST') {
    if (!(await isAuthorized(req))) return json(res, { error: 'Unauthorized' }, 401);
    const rows = await dbAll(`SELECT key FROM settings WHERE key LIKE 'headcount_%'`);
    for (const r of rows) await dbRun('DELETE FROM settings WHERE key = ?', [r.key]);
    console.log(`[MANAGE] Headcount cleared (${rows.length} records, no FCM)`);
    return json(res, { success: true, cleared: rows.length });
  }



  // ── Manage Endpoints ────────────────────────────────────────
  // GET /api/manage/building
  if (route === '/api/manage/building' && req.method === 'GET') {
    const rows = await dbAll("SELECT value FROM settings WHERE key='building_info'");
    const info = rows[0]?.value ? JSON.parse(rows[0].value) : {
      name:     'Saint Benedict Hall',
      address:  '',
      drrmo:    '',      // must be set by an admin in Manage — never invent a location
      assembly: '',
    };
    return json(res, info);
  }

  // POST /api/manage/building
  if (route === '/api/manage/building' && req.method === 'POST') {
    const body = JSON.parse(await readBody(req));
    // Building-name integrity: only a Super Admin may rename the building. A Building Safety Officer
    // can still update the address, safety-office and assembly-area fields.
    if (!req.session || req.session.role !== 'superadmin') {
      const cur = await dbAll("SELECT value FROM settings WHERE key='building_info'");
      let curName = 'Saint Benedict Hall';
      try { if (cur[0]?.value) curName = JSON.parse(cur[0].value).name || curName; } catch {}
      body.name = curName;
    }
    await dbRun("INSERT OR REPLACE INTO settings (key,value) VALUES ('building_info',?)",
      [JSON.stringify(body)]);
    return json(res, { success: true });
  }

  // GET /api/manage/contacts
  if (route === '/api/manage/contacts' && req.method === 'GET') {
    const rows = await dbAll("SELECT value FROM settings WHERE key='contacts'");
    const contacts = rows[0]?.value ? JSON.parse(rows[0].value) : [
      // Only the national emergency hotline is safe to assume. Building / DRRMO numbers
      // must be entered by an admin in Manage — a placeholder number here could be dialled in a real emergency.
      { id:1, name:'National Emergency Hotline', number:'911', type:'national', icon:'alert-triangle' },
    ];
    return json(res, contacts);
  }

  // POST /api/manage/contacts
  if (route === '/api/manage/contacts' && req.method === 'POST') {
    const body = JSON.parse(await readBody(req));
    await dbRun("INSERT OR REPLACE INTO settings (key,value) VALUES ('contacts',?)",
      [JSON.stringify(body)]);
    return json(res, { success: true });
  }

  // GET /api/manage/floorplan/:floor
  if (route.startsWith('/api/manage/floorplan/') && req.method === 'GET') {
    const floor = route.replace('/api/manage/floorplan/', '');
    const rows  = await dbAll("SELECT key, value FROM settings WHERE key IN (?, ?)", [`floorplan_${floor}`, `floorplan_ver_${floor}`]);
    const img = rows.find(r => r.key === `floorplan_${floor}`)?.value || null;
    const ver = rows.find(r => r.key === `floorplan_ver_${floor}`)?.value || null;
    // Never let a browser/CDN keep a stale plan: the PWA's service worker handles the offline copy.
    return json(res, { image: img, updated_at: img ? ver : null }, 200, { 'Cache-Control': 'no-store' });
  }

  // POST /api/manage/floorplan/:floor
  if (route.startsWith('/api/manage/floorplan/') && req.method === 'POST') {
    const floor = route.replace('/api/manage/floorplan/', '');
    const body  = JSON.parse(await readBody(req));
    if (!body.image) return json(res, { success: false, message: 'No image provided' }, 400);
    await dbRun("INSERT OR REPLACE INTO settings (key,value) VALUES (?,?)",
      [`floorplan_${floor}`, body.image]);
    await dbRun("INSERT OR REPLACE INTO settings (key,value) VALUES (?,?)",
      [`floorplan_ver_${floor}`, new Date().toISOString()]);   // version stamp for cache busting
    console.log(`[MANAGE] Floor plan saved: ${floor}`);
    return json(res, { success: true });
  }

  // DELETE /api/manage/floorplan/:floor  (persist floor-plan removal)
  if (route.startsWith('/api/manage/floorplan/') && req.method === 'DELETE') {
    const floor = route.replace('/api/manage/floorplan/', '');
    await dbRun('DELETE FROM settings WHERE key IN (?, ?)', [`floorplan_${floor}`, `floorplan_ver_${floor}`]);
    console.log(`[MANAGE] Floor plan removed: ${floor}`);
    return json(res, { success: true });
  }


  // DELETE /api/pwa/occupant/:id
  if (route.startsWith('/api/pwa/occupant/') && req.method === 'DELETE') {
    const id  = decodeURIComponent(route.replace('/api/pwa/occupant/', ''));
    const key = `occupant_${id}`;
    const rows = await dbAll('SELECT key FROM settings WHERE key = ?', [key]);
    if (!rows.length) return json(res, { success: false, message: 'Occupant not found' }, 404);
    await dbRun('DELETE FROM settings WHERE key = ?', [key]);
    // Revoke this occupant's device token(s) so a removed user can no longer post safe/help
    // (their PWA will detect it and force re-registration), and drop their headcount record.
    await dbRun('DELETE FROM settings WHERE key LIKE ? AND value = ?', ['devtoken_%', String(id)]);
    await dbRun('DELETE FROM settings WHERE key = ?', [`headcount_${id}`]);
    console.log(`[MANAGE] Occupant removed + token revoked: ${id}`);
    return json(res, { success: true });
  }
    // GET /api/pwa/roles
  if (route === '/api/pwa/roles') {
    // Demographic Profile (approved manuscript); same labels the PWA register form stores
    return json(res, [
      'Student',
      'Faculty / Teaching Staff',
      'Non-Teaching Staff / Administrative',
      'Security / Maintenance'
    ]);
  }

  // GET /api/pwa/departments
  if (route === '/api/pwa/departments') {
    return json(res, [
      'College of Computer Studies (CCS)',
      'College of Radiologic Technology (CRT)',
      'College of Physical Therapy (CPT)',
      'Administrative / Non-Teaching Office',
      'Security / Maintenance Department',
      'Others'
    ]);
  }

  // POST /api/cmd/wifi_reset
  if (route === '/api/cmd/wifi_reset') {
    try {
      await mqttPublish('safe/cmd/wifi_reset', '1');
      return json(res, { success: true, message: 'WiFi reset command sent' });
    } catch(e) { return json(res, { success: false, message: e.message }, 500); }
  }
  
  // GET /api/audit-log?limit=&format=csv  — accountability trail (superadmin)
  if (route === '/api/audit-log' && req.method === 'GET') {
    const u = new URL('http://x' + req.url);
    const limit = Math.min(parseInt(u.searchParams.get('limit') || '200', 10) || 200, 5000);
    const rows = await dbAll("SELECT ts,username,role,action,route,method,ip,detail FROM audit_log ORDER BY id DESC LIMIT ?", [limit]);
    if ((u.searchParams.get('format') || '') === 'csv') {
      const esc = v => `"${String(v == null ? '' : v).replace(/"/g, '""')}"`;
      const csv = ['timestamp,username,role,action,route,method,ip,detail',
        ...rows.map(r => [r.ts, r.username, r.role, r.action, r.route, r.method, r.ip, r.detail].map(esc).join(','))].join('\n');
      res.writeHead(200, { 'Content-Type': 'text/csv', 'Content-Disposition': 'attachment; filename="safe_audit_log.csv"', 'Access-Control-Allow-Origin': '*' });
      return res.end('\uFEFF' + csv);
    }
    return json(res, { total: rows.length, entries: rows });
  }

  // POST /api/admin/purge  — run the DPA retention purge on demand (superadmin)
  if (route === '/api/admin/purge' && req.method === 'POST') {
    const purged = await purgeRetention('manual:' + ((req.session && req.session.user) || '?'));
    return json(res, { success: true, purged, retention: RETENTION });
  }

  json(res, { error: 'Not found' }, 404);


}

// ── Server ──────────────────────────────────────────────────────────────────
http.createServer(async (req, res) => {
  const route = req.url.split('?')[0];

  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin':'*',
      'Access-Control-Allow-Headers':'Content-Type,x-safe-token,x-device-token',
      'Access-Control-Allow-Methods':'GET,POST,OPTIONS',
    });
    return res.end();
  }

  if (route.startsWith('/api/')) {
    return api(req, res, route).catch(e => json(res, { error: e.message }, 500));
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
  } else {
    serveStatic(res, DASH_DIR, (route === '/' || route === '/index.html') ? 'index.html' : route.slice(1));
  }

}).listen(PORT, '0.0.0.0', () => {
  console.log(`
╔══════════════════════════════════════════╗
║   SAFE System — Dashboard API v1.4       ║
╠══════════════════════════════════════════╣
║  Dashboard  → http://localhost:${PORT}       ║
║  API        → http://localhost:${PORT}/api/  ║
║  PWA        → http://localhost:${PORT}/safe-alert/ ║
║  MQTT cmds  → HiveMQ Cloud               ║
╚══════════════════════════════════════════╝`);
});

mqttClient.start({ dbRun, getSettings: getConfigSettings });

// ── DPA retention purge: on boot + every 6 h ──
purgeRetention('startup');
setInterval(() => purgeRetention('interval'), PURGE_INTERVAL_MS);