// SAFE System — API Server v1.4
// Run: node api.js
// Dashboard: http://localhost:8080

const http     = require('http');
const path     = require('path');
const fs       = require('fs');
const crypto   = require('crypto');
const https    = require('https');
try { require('dotenv').config({ path: path.join(__dirname, '.env') }); } catch (e) { /* dotenv optional */ }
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
// ── Calibrated trigger threshold default ────────────────────────────────────
// 0.90 m/s² sustained for 5 s: the operational threshold established in three controlled trials on the
// DOST-PHIVOLCS earthquake simulator (13 Oct 2026; thesis Section 1.2.2, Table 4). The earlier 1.5 m/s²
// was an uncalibrated draft figure (firmware/include/config.h still compiles 1.5 as its offline fallback).
// On boot: a missing threshold is seeded with 0.9, and a DB still holding the legacy 1.5 is moved to 0.9
// ONCE (marker key below), so a value a Super Admin sets later in Settings is never overwritten.
// mqtt-client.js re-sends the saved threshold to the ESP32 whenever the node comes back online.
const THRESHOLD_DEFAULT = '0.9';
const THRESHOLD_MIGRATION_KEY = 'migr_threshold_090';
async function ensureThresholdDefault() {
  try {
    const cur  = (await dbAll("SELECT value FROM settings WHERE key = 'threshold'"))[0];
    const done = (await dbAll('SELECT value FROM settings WHERE key = ?', [THRESHOLD_MIGRATION_KEY]))[0];
    let from = null;
    if (!cur || cur.value === undefined || cur.value === null || String(cur.value).trim() === '') from = '(unset)';
    else if (!done && Number(cur.value) === 1.5) from = String(cur.value);
    if (from !== null) {
      await dbRun('INSERT OR REPLACE INTO settings (key,value) VALUES (?,?)', ['threshold', THRESHOLD_DEFAULT]);
      writeAudit({ username: 'system', role: 'system', action: 'config.threshold.default', route: 'boot', method: '-',
        detail: `threshold ${from} -> ${THRESHOLD_DEFAULT} m/s2 (calibrated default)` });
      console.log(`[CONFIG] Trigger threshold ${from} → ${THRESHOLD_DEFAULT} m/s² (calibrated default)`);
    }
    if (!done) await dbRun('INSERT OR REPLACE INTO settings (key,value) VALUES (?,?)', [THRESHOLD_MIGRATION_KEY, new Date().toISOString()]);
  } catch (e) { console.warn('[CONFIG] Threshold default check skipped:', e.message); }
}

// ── Legacy plaintext access codes → sealed copies (runs on every boot, idempotent) ──
// Older seed_occupants.js runs kept each demo card's code in plaintext on the occupant record. Each one is
// verified against its HMAC claim key, sealed (AES-256-GCM) onto that claim, and only then removed from the
// record. A copy that does not match a claim under the current CLAIM_PEPPER is left as it is.
// Sign-in is unchanged, so printed cards keep working.
async function sealLegacyCodes() {
  if (!CLAIM_PEPPER) return;
  try {
    const rows = await dbAll("SELECT key, value FROM settings WHERE key LIKE 'occupant_%' AND value LIKE '%\"access_code\"%'");
    let sealed = 0, skipped = 0;
    for (const r of rows) {
      let o; try { o = JSON.parse(r.value); } catch { continue; }
      if (!o || !o.access_code) continue;
      const ck = CODES.claimKeyOf(o.access_code, CLAIM_PEPPER);
      const claim = (o.auth && o.auth.claim_ref === ck) ? await getJsonSetting(ck) : null;
      if (!(claim && String(claim.occupant_id) === String(o.student_id))) { skipped++; continue; }   // no matching claim under this pepper: leave untouched
      if (!claim.code_enc) await putJsonSetting(ck, { ...claim, code_enc: CODES.sealCode(o.access_code, CLAIM_PEPPER) });
      delete o.access_code;                               // plaintext removed only after the sealed copy exists
      await putJsonSetting(r.key, o);
      sealed++;
    }
    if (sealed || skipped) console.log(`[CODES] Sealed ${sealed} legacy access code(s)` + (skipped ? `; ${skipped} left untouched (no matching claim under the current CLAIM_PEPPER)` : ''));
    if (sealed) writeAudit({ username: 'system', role: 'system', action: 'codes.seal-legacy', route: 'boot', method: '-', detail: `sealed ${sealed}` });
  } catch (e) { console.warn('[CODES] Legacy code sealing skipped:', e.message); }
}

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
    [/^\/api\/pwa\/occupant$/,         'POST',   'buildingadmin'],   // add occupant + issue access code
    [/^\/api\/admin\/auth-mode$/,      'POST',   'superadmin'],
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

// ── Occupant enrollment & identity (anti-spoofing) ───────────────────────────
// Identity is proven by OLFU Google Workspace SSO or by a single-use access code, never by a typed ID.
// auth_mode (settings): 'study' = access codes only, SSO refused server-side (RDIC/IERC: no real PII);
// 'defense' = codes + SSO; 'production' = SSO + officer-issued codes. Missing/invalid → 'study' (fail closed).
const TAX   = require('./occupant-taxonomy');
const CODES = require('./access-codes');
const { createVerifier } = require('./google-verify');
const G_CLIENT_ID  = process.env.GOOGLE_CLIENT_ID || '';
// Comma-separated allow-list of OLFU Google Workspace domains, matched EXACTLY (no suffix match, so
// "evilfatima.edu.ph" or "fatima.edu.ph.example.com" can never pass). e.g. fatima.edu.ph,student.fatima.edu.ph
const G_ALLOWED_DOMAINS = String(process.env.GOOGLE_ALLOWED_HD || '').toLowerCase()
  .split(',').map(d => d.trim().replace(/^@/, '')).filter(Boolean);
const G_ALLOWED_HD = G_ALLOWED_DOMAINS.join(',');
// Returns null when the Google account is an allowed OLFU Workspace account, else the reason it is not.
// Requires BOTH: the Workspace claim `hd` (absent on personal @gmail.com / consumer accounts) and the
// verified email's domain to be on the allow-list.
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
const CLAIM_PEPPER = process.env.CLAIM_PEPPER || '';
const gVerifier    = createVerifier({ clientId: G_CLIENT_ID });
const AUTH_MODES   = ['study', 'defense', 'production'];
if (!CLAIM_PEPPER) console.warn('[AUTH] CLAIM_PEPPER missing in server/.env: access codes and SSO linking are disabled');
if (!G_CLIENT_ID || !G_ALLOWED_HD) console.warn('[AUTH] GOOGLE_CLIENT_ID / GOOGLE_ALLOWED_HD missing: Google sign-in is disabled');
console.log(`[AUTH] Google ID token verifier: ${gVerifier.engine}`);

async function authMode() {
  const r = await dbAll("SELECT value FROM settings WHERE key='auth_mode'");
  return AUTH_MODES.includes(r[0]?.value) ? r[0].value : 'study';
}
const clipTxt  = (v, n) => String(v ?? '').replace(/[<>"`]/g, '').trim().slice(0, n);
const validTok = t => typeof t === 'string' && /^[a-z0-9-]{8,64}$/i.test(t);
const nowIso   = () => new Date().toISOString();
async function getJsonSetting(key) {
  const r = await dbAll('SELECT value FROM settings WHERE key = ?', [key]);
  try { return r.length ? JSON.parse(r[0].value) : null; } catch { return null; }
}
const putJsonSetting = (key, obj) =>
  dbRun('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)', [key, JSON.stringify(obj)]);
async function readJson(req) {
  const raw = await readBody(req);
  if (!raw) return {};
  try { const o = JSON.parse(raw); return (o && typeof o === 'object') ? o : null; } catch { return null; }
}
// Pseudonymous link key for a Google account (raw `sub` and the email are never stored)
const ssoRef = sub => 'guser_' + crypto.createHmac('sha256', CLAIM_PEPPER).update('sso:' + sub).digest('hex');

// The ONLY place a device token is bound, and only after identity was proven.
// Reuses the caller's token if it already belongs to this occupant, otherwise mints a new one.
// Every other token of this occupant is revoked (one occupant = one device).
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

// Non-identity fields an occupant may set. Name, ID and auth stay server-owned.
// PH mobile number, stored as 09XXXXXXXXX (11 digits). Spaces / dashes are dropped and +639… / 639… become 09….
// Same rule as safe-alert/register.html. Returns '' for a value that cannot be a PH mobile number.
const PH_MOBILE_MSG = 'Contact number must start with 09 and be exactly 11 digits.';
function normPhMobile(v) {
  let d = String(v ?? '').replace(/\D/g, '');
  if (/^639\d{9}$/.test(d)) d = '0' + d.slice(2);
  return /^09\d{9}$/.test(d) ? d : '';
}
// Building name from Manage → Building Information (settings.building_info.name). Loaded at boot and
// refreshed whenever an officer saves the building, so new records carry the current name.
const BUILDING_DEFAULT = 'Saint Benedict Hall';
let BUILDING_NAME = BUILDING_DEFAULT;
async function loadBuildingName() {
  try {
    const r = await dbAll("SELECT value FROM settings WHERE key='building_info'");
    const n = r[0]?.value ? clipTxt(JSON.parse(r[0].value).name, 80) : '';
    BUILDING_NAME = n || BUILDING_DEFAULT;
  } catch { BUILDING_NAME = BUILDING_DEFAULT; }
}
function occupantFields(raw, cur = {}, { allowContact = true } = {}) {
  const rd = TAX.checkRoleDept(raw.role ?? cur.role, raw.department ?? cur.department);
  if (rd.error) return { error: rd.error };
  const floor = clipTxt(raw.floor ?? cur.floor, 20);
  if (!TAX.FLOORS.includes(floor)) return { error: 'Invalid floor' };
  const out = { role: rd.role, department: rd.department, floor, building: BUILDING_NAME };
  if (allowContact) {
    const sent = raw.contact_number !== undefined && raw.contact_number !== null;
    const c = clipTxt(sent ? raw.contact_number : cur.contact_number, 20);
    if (c && sent) {                                   // anything new must be 09XXXXXXXXX (normalized here)
      const n = normPhMobile(c);
      if (!n) return { error: PH_MOBILE_MSG };
      out.contact_number = n;
    } else out.contact_number = c;                     // an older stored value is kept as it is
  }
  return out;
}
// Next free visitor pass ID for this year: VIS-2026-001, VIS-2026-002, …
async function nextVisitorId() {
  const prefix = `VIS-${new Date().getFullYear()}-`;
  const rows = await dbAll('SELECT key FROM settings WHERE key LIKE ?', [`occupant_${prefix}%`]);
  let n = rows.reduce((mx, r) => Math.max(mx, parseInt(r.key.slice(('occupant_' + prefix).length), 10) || 0), 0);
  let id;
  do { n++; id = prefix + String(n).padStart(3, '0'); } while (await getJsonSetting(`occupant_${id}`));
  return id;
}
const authMethodOf = o => (o && o.auth && o.auth.method) || (o && o.seed ? 'code' : 'legacy');
// What the occupant's own device may see about itself (no internal auth references)
function selfProfile(o) {
  const m = authMethodOf(o);
  return { name: o.name, student_id: o.student_id, role: o.role, department: o.department, floor: o.floor,
           building: o.building, contact_number: m === 'code' ? undefined : o.contact_number, auth_method: m,
           account_type: m === 'google' ? ((o.auth && o.auth.account_type) || undefined) : undefined };   // 'student' | 'employee'
}
// An access code is a ONE-TIME activation voucher. Once any phone has claimed it (used_at is stamped on the
// first successful claim and never cleared), it stays burned: logout, an offline logout or a lost phone never
// revive it. A new phone needs a new code (Manage → Occupants Registry → Re-issue code).
const claimUsed = c => !!(c && (c.used_at || c.used_by));
const CODE_USED_MSG = 'This access code has already been claimed and is no longer valid.';

// ── API handlers ────────────────────────────────────────────────────────────
async function api(req, res, route) {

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

  // ── Occupant enrollment & profile ─────────────────────────────────────────

  // GET /api/pwa/auth/mode (public): tells the PWA which sign-in options exist.
  // In 'study' mode google is null, so the page never even loads Google's script.
  if (route === '/api/pwa/auth/mode' && req.method === 'GET') {
    const mode = await authMode();
    const google = (mode !== 'study' && G_CLIENT_ID && G_ALLOWED_HD && CLAIM_PEPPER)
      // hd is only an account-chooser hint and accepts ONE domain; with several (student + staff) send none,
      // or students would be hidden from the chooser. The server check above is the real control.
      ? { client_id: G_CLIENT_ID, hd: G_ALLOWED_DOMAINS.length === 1 ? G_ALLOWED_DOMAINS[0] : undefined } : null;
    return json(res, { mode, google, codes: !!CLAIM_PEPPER }, 200, { 'Cache-Control': 'no-store' });
  }

  // POST /api/admin/auth-mode (superadmin): { mode: 'study' | 'defense' | 'production' }
  if (route === '/api/admin/auth-mode' && req.method === 'POST') {
    const body = await readJson(req);
    if (!body || !AUTH_MODES.includes(body.mode))
      return json(res, { success: false, message: 'mode must be study, defense or production' }, 400);
    const prev = await authMode();
    await dbRun("INSERT OR REPLACE INTO settings (key, value) VALUES ('auth_mode', ?)", [body.mode]);
    writeAudit({ username: req.session?.user, role: req.session?.role, action: 'auth.mode', route, method: 'POST', ip: clientIp(req), detail: `${prev} -> ${body.mode}` });
    console.log(`[AUTH] auth_mode ${prev} -> ${body.mode} by ${req.session?.user}`);
    return json(res, { success: true, mode: body.mode });
  }

  // POST /api/pwa/auth/claim (public): enroll with a single-use Visitor / Officer-Issued Access Code.
  // Payload: { code, consent, device_token }. The occupant record is pre-provisioned:
  //  - Officer-issued (Manage → Add Occupant / Visitor): role, department and floor were set by the officer,
  //    so code + consent is enough and anything else the phone sends is ignored.
  //  - Pre-printed survey card (tools/seed_occupants.js) on its first use: the record holds only a placeholder
  //    profile, so the server answers 400 profile_required and the phone asks for role, department and floor
  //    once (the survey's demographic data). The voucher is burned only by the successful claim, so the
  //    profile_required round trip does not use it up.
  // A code that any phone has already claimed is refused with 409 code_already_claimed, whoever asks.
  if (route === '/api/pwa/auth/claim' && req.method === 'POST') {
    // Generous per-IP limit on purpose: the whole building shares one public IP over Wi-Fi.
    // A code carries ~39 bits, so guessing one at 60 tries/min is not practical.
    if (!rateLimit('claim:' + clientIp(req), 60, 60000))
      return json(res, { success: false, message: 'Too many attempts, please wait a minute' }, 429);
    if (!CLAIM_PEPPER) return json(res, { success: false, code: 'codes_disabled', message: 'Access codes are not configured on the server' }, 503);
    const raw = await readJson(req);
    if (!raw) return json(res, { success: false, message: 'Bad request' }, 400);
    const code = CODES.normCode(raw.code);
    if (code.length !== CODES.CODE_LEN)
      return json(res, { success: false, code: 'invalid_code', message: 'Enter the 8-character code printed on your card.' }, 400);
    const ck = CODES.claimKeyOf(code, CLAIM_PEPPER);
    const c = await getJsonSetting(ck);
    const BAD = { success: false, code: 'invalid_code', message: 'This access code is invalid or already in use.' };
    if (!c) {
      writeAudit({ username: '-', role: 'occupant', action: 'pwa.claim.fail', route, method: 'POST', ip: clientIp(req) });
      return json(res, BAD, 404);
    }
    const callerTok = deviceToken(req, raw);
    // Strict single use: already claimed by ANY phone (including this one before a logout) → burned for good.
    if (claimUsed(c)) {
      writeAudit({ username: c.occupant_id, role: 'occupant', action: 'pwa.claim.reuse-blocked', route, method: 'POST', ip: clientIp(req) });
      return json(res, { success: false, code: 'code_already_claimed', error: CODE_USED_MSG, message: CODE_USED_MSG }, 409);
    }
    if (raw.consent !== true)
      return json(res, { success: false, code: 'consent_required', message: 'Please agree to the Data Privacy Notice to continue.' }, 400);
    const stored = await getJsonSetting(`occupant_${c.occupant_id}`);
    const cur = stored || { name: c.alias, student_id: c.occupant_id };
    const officerSet = !!(stored && stored.added_by && !stored.seed);           // profile entered by a Safety Officer
    const storedOk = !occupantFields({}, cur, { allowContact: false }).error;   // stored role/department/floor are valid
    const needsProfile = !officerSet && (!storedOk || (cur.seed && !cur.consent_ts));
    const sent = ['role', 'department', 'floor'].some(k => raw[k] !== undefined && raw[k] !== null && raw[k] !== '');
    if (needsProfile && !sent)
      return json(res, { success: false, code: 'profile_required', alias: cur.name || c.alias,
        message: 'One more step: choose your role, department and floor.' }, 400);
    // Officer-issued records keep the officer's details; only survey cards take the phone's choices.
    const f = occupantFields(officerSet || !needsProfile ? {} : raw, cur, { allowContact: false });   // no phone numbers on the code path
    if (f.error) return json(res, { success: false, code: 'invalid_field', message: f.error }, 400);
    const rec = { ...cur, ...f, name: cur.name || c.alias, student_id: String(c.occupant_id),
                  consent: true, consent_ts: nowIso(), auth: { method: 'code', claim_ref: ck } };
    await putJsonSetting(`occupant_${c.occupant_id}`, rec);
    const tok = await bindDevice(callerTok, c.occupant_id);
    await putJsonSetting(ck, { ...c, used_by: tok, used_at: nowIso() });   // burned: never cleared again
    writeAudit({ username: c.occupant_id, role: 'occupant', action: 'pwa.claim', route, method: 'POST', ip: clientIp(req) });
    console.log(`[PWA] Access code enrolled: ${rec.name} (${rec.student_id})`);
    return json(res, { success: true, device_token: tok, profile: selfProfile(rec) });
  }

  // POST /api/pwa/auth/google (public): enroll / sign in with an OLFU Google Workspace account.
  if (route === '/api/pwa/auth/google' && req.method === 'POST') {
    if (!rateLimit('sso:' + clientIp(req), 60, 60000))
      return json(res, { success: false, message: 'Too many attempts, please wait a minute' }, 429);
    if ((await authMode()) === 'study')
      return json(res, { success: false, code: 'sso_disabled', message: 'Google sign-in is turned off for this session. Use your Visitor Access Code.' }, 403);
    if (!G_CLIENT_ID || !G_ALLOWED_HD || !CLAIM_PEPPER)
      return json(res, { success: false, code: 'sso_not_configured', message: 'Google sign-in is not configured on the server.' }, 503);
    const raw = await readJson(req);
    if (!raw) return json(res, { success: false, message: 'Bad request' }, 400);
    let p;
    try { p = await gVerifier.verify(raw.credential); }
    catch (e) {
      writeAudit({ username: '-', role: 'occupant', action: 'pwa.sso.fail', route, method: 'POST', ip: clientIp(req), detail: String(e.message).slice(0, 80) });
      return json(res, { success: false, code: 'invalid_token', message: 'Google sign-in could not be verified. Please try again.' }, 401);
    }
    const domainProblem = ssoDomainProblem(p);
    if (domainProblem) {
      writeAudit({ username: '-', role: 'occupant', action: 'pwa.sso.domain-rejected', route, method: 'POST', ip: clientIp(req), detail: domainProblem });
      console.log(`[AUTH] SSO rejected: ${domainProblem}`);
      return json(res, { success: false, code: 'domain_not_allowed',
        message: `Use your OLFU Google account (${G_ALLOWED_DOMAINS.map(d => '@' + d).join(' or ')}). Personal accounts are not accepted.` }, 403);
    }
    const ref = ssoRef(p.sub);
    const acct = TAX.accountTypeOfEmail(p.email);   // 'student' | 'employee' | null (only the type is kept)
    const callerTok = deviceToken(req, raw);
    let sid = (await dbAll('SELECT value FROM settings WHERE key = ?', [ref]))[0]?.value || null;
    let cur = sid ? await getJsonSetting(`occupant_${sid}`) : null;
    if (sid && !cur) { await dbRun('DELETE FROM settings WHERE key = ?', [ref]); sid = null; }  // record was removed: link again
    if (!sid) {
      // First sign-in for this Google account: link one Student / Employee ID, exactly once.
      const wanted = clipTxt(raw.student_id, 32);
      if (!wanted || raw.consent !== true)
        return json(res, { success: false, code: 'profile_required', name: clipTxt(p.name, 80), account_type: acct || undefined,
                           message: 'Complete your profile to finish signing in.' }, 400);
      if (!/^[A-Za-z0-9-]{4,32}$/.test(wanted) || /^(SAFE|VIS)-/i.test(wanted))   // SAFE-* demo accounts, VIS-* visitor passes
        return json(res, { success: false, code: 'invalid_id', message: 'Enter your Student / Employee ID (letters, numbers and dashes only).' }, 400);
      if (acct === 'student' && !TAX.ACCOUNT_RULES.student.idPattern.test(wanted))
        return json(res, { success: false, code: 'invalid_id', message: 'Your Student ID must contain numbers only.' }, 400);
      const existing = await getJsonSetting(`occupant_${wanted}`);
      if (existing && (existing.seed || (existing.auth && existing.auth.sub_ref !== ref))) {
        writeAudit({ username: wanted, role: 'occupant', action: 'pwa.sso.id-conflict', route, method: 'POST', ip: clientIp(req) });
        return json(res, { success: false, code: 'id_taken', message: 'This ID is already linked to another account. Please contact the Building Safety Officer.' }, 409);
      }
      const f = occupantFields(raw, existing || {}, { allowContact: true });
      if (f.error) return json(res, { success: false, code: 'invalid_field', message: f.error }, 400);
      if (!f.contact_number) return json(res, { success: false, code: 'invalid_field', message: 'Contact number is required' }, 400);
      const acctErr = TAX.checkAccountProfile(acct, f.role, f.department);   // student → Student + college · employee → staff roles
      if (acctErr) return json(res, { success: false, code: 'invalid_field', message: acctErr }, 400);
      // A verified owner replaces an unverified (legacy, typed-ID) registration of the same ID.
      cur = { ...(existing || {}), ...f, student_id: wanted, consent: true, consent_ts: nowIso() };
      sid = wanted;
      await dbRun('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)', [ref, sid]);
    }
    const rec = { ...cur, name: clipTxt(p.name, 80) || cur.name, student_id: String(sid),
                  auth: { method: 'google', sub_ref: ref, ...(acct ? { account_type: acct } : {}) } };
    await putJsonSetting(`occupant_${sid}`, rec);
    const tok = await bindDevice(callerTok, sid);
    writeAudit({ username: sid, role: 'occupant', action: 'pwa.sso', route, method: 'POST', ip: clientIp(req) });
    console.log(`[PWA] Google SSO enrolled: ${rec.name} (${sid})`);
    return json(res, { success: true, device_token: tok, profile: selfProfile(rec) });
  }

  // POST /api/pwa/auth/logout (public, device-token authenticated): unbind THIS phone.
  // Only this phone's device-token link is removed. The profile stays (unlike "Delete my data") and the
  // access-code voucher stays burned: an access-code occupant needs a re-issued code to sign in again.
  if (route === '/api/pwa/auth/logout' && req.method === 'POST') {
    const raw = (await readJson(req)) || {};
    const tok = deviceToken(req, raw);
    const sid = validTok(tok) ? await ownerId(tok) : null;
    if (sid) {
      await dbRun('DELETE FROM settings WHERE key = ?', [`devtoken_${tok}`]);
      writeAudit({ username: sid, role: 'occupant', action: 'pwa.logout', route, method: 'POST', ip: clientIp(req) });
      console.log(`[PWA] Logout: device unbound from ${sid}`);
    }
    return json(res, { success: true });
  }

  // POST /api/pwa/register (public, device-token authenticated): EDIT-ONLY profile update.
  // It can no longer create an occupant or move an ID to another phone (the old hijack path).
  if (route === '/api/pwa/register' && req.method === 'POST') {
    if (!rateLimit('reg:' + clientIp(req), 40, 60000))
      return json(res, { success: false, message: 'Too many requests, please slow down' }, 429);
    const raw = await readJson(req);
    if (!raw) return json(res, { success: false, message: 'Bad request' }, 400);
    const tok = deviceToken(req, raw);
    const sid = validTok(tok) ? await ownerId(tok) : null;
    const cur = sid ? await getJsonSetting(`occupant_${sid}`) : null;
    if (!sid || !cur)
      return json(res, { success: false, code: 'verification_required', message: 'Sign in with your OLFU Google account or enter your Visitor Access Code first.' }, 401);
    const sentId = clipTxt(raw.student_id ?? raw.id, 32), sentName = clipTxt(raw.name, 80);
    if ((sentId && sentId !== String(sid)) || (sentName && sentName !== String(cur.name || ''))) {
      writeAudit({ username: sid, role: 'occupant', action: 'pwa.edit.identity-blocked', route, method: 'POST', ip: clientIp(req) });
      return json(res, { success: false, code: 'identity_locked', message: 'Name and ID cannot be changed.' }, 403);
    }
    const f = occupantFields(raw, cur, { allowContact: authMethodOf(cur) !== 'code' });
    if (f.error) return json(res, { success: false, code: 'invalid_field', message: f.error }, 400);
    if (authMethodOf(cur) === 'google') {   // the same account-type rules as the first sign-in
      const acctErr = TAX.checkAccountProfile(cur.auth && cur.auth.account_type, f.role, f.department);
      if (acctErr) return json(res, { success: false, code: 'invalid_field', message: acctErr }, 400);
    }
    const rec = { ...cur, ...f };
    await putJsonSetting(`occupant_${sid}`, rec);
    console.log(`[PWA] Profile updated: ${rec.name} (${sid})`);
    return json(res, { success: true, device_token: tok, profile: selfProfile(rec) });
  }

  // POST /api/pwa/occupant (Building Safety Officer): add an occupant and issue a single-use access code.
  // The code is returned ONCE (only its HMAC is stored); hand it to the occupant to enroll their phone.
  // kind: "visitor" → no ID typed by the officer: the server assigns VIS-YYYY-NNN and binds
  // role "Visitor / Guest" + department "Others: Visitor"; the officer only gives a name, floor and optional contact.
  if (route === '/api/pwa/occupant' && req.method === 'POST') {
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


  // POST /api/pwa/forget — occupant SELF-ERASURE (RA 10173 right to erasure); device-token authenticated
  if (route === '/api/pwa/forget' && req.method === 'POST') {
    const raw = await readBody(req); const body = raw ? JSON.parse(raw) : {};
    const tok = deviceToken(req, body);
    if (!(await isRegisteredDevice(tok))) return json(res, { success: false, code: 'unregistered' }, 401);
    const sid = await ownerId(tok);
    if (sid) {
      const rec = await getJsonSetting(`occupant_${sid}`);
      if (rec && rec.auth && rec.auth.claim_ref) await dbRun("DELETE FROM settings WHERE key = ?", [rec.auth.claim_ref]);   // voucher revoked with the profile
      if (rec && rec.auth && rec.auth.sub_ref) await dbRun("DELETE FROM settings WHERE key = ?", [rec.auth.sub_ref]);
      await dbRun("DELETE FROM settings WHERE key = ?", [`occupant_${sid}`]);
      await dbRun("DELETE FROM settings WHERE key = ?", [`headcount_${sid}`]);
      await dbRun("DELETE FROM settings WHERE key LIKE 'devtoken_%' AND value = ?", [String(sid)]);
    } else {
      await dbRun("DELETE FROM settings WHERE key = ?", [`devtoken_${tok}`]);
    }
    // Stop emergency pushes to this phone too (only the exact token the phone sent is removed)
    let pushRemoved = false;
    if (typeof body.fcm_token === 'string' && body.fcm_token.length > 16) {
      pushRemoved = (await dbChanges("DELETE FROM settings WHERE key = ? AND value = ?",
        [`fcm_token_${body.fcm_token.slice(-16)}`, body.fcm_token])) > 0;
    }
    writeAudit({ username: sid || '-', role: 'occupant', action: 'occupant_self_erasure', route: '/api/pwa/forget', method: 'POST', ip: clientIp(req),
      detail: `profile, headcount, device link${pushRemoved ? ', push token' : ''} deleted` });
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
  // code_status: "enrolled" (a phone is bound) · "unclaimed" (a valid access code is waiting) ·
  //              "used" (the code was claimed and is burned, no phone bound now: re-issue needed) · "none".
  // The code itself is never in this list; staff fetch it one at a time (GET /api/manage/occupants/:id/code, audited).
  if (route === '/api/pwa/occupants' && req.method === 'GET') {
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
  // ── Passcodes for unclaimed accounts (Manage → Occupants Registry → View Passcode) ──
  // GET  /api/manage/occupants/:id/code             → { code, name, floor, student_id }   (audited, no-store)
  // POST /api/manage/occupants/:id/regenerate-code  → { code }  old code revoked, new code sealed + audited
  // View refuses a code that can no longer be used: 409 enrolled (a phone is bound) or 410 code_used (burned).
  // Re-issue is the re-enrollment path (lost or replaced phone, or after a logout): it burns the old voucher
  // and signs out any phone still linked to this occupant, so only the new code can enroll a phone.
  const pcm = route.match(/^\/api\/manage\/occupants\/([^/]+)\/(code|regenerate-code)$/);
  if (pcm) {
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
      const unbound = await dbChanges("DELETE FROM settings WHERE key LIKE 'devtoken_%' AND value = ?", [String(id)]);   // lost / old phone signed out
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
    await loadBuildingName();                          // the PWA form and new records use the new name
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
    const rec = await getJsonSetting(key);
    if (rec && rec.auth && rec.auth.claim_ref) await dbRun('DELETE FROM settings WHERE key = ?', [rec.auth.claim_ref]);   // card revoked
    if (rec && rec.auth && rec.auth.sub_ref)   await dbRun('DELETE FROM settings WHERE key = ?', [rec.auth.sub_ref]);
    await dbRun('DELETE FROM settings WHERE key = ?', [key]);
    // Revoke this occupant's device token(s) so a removed user can no longer post safe/help
    // (their PWA will detect it and force re-registration), and drop their headcount record.
    await dbRun('DELETE FROM settings WHERE key LIKE ? AND value = ?', ['devtoken_%', String(id)]);
    await dbRun('DELETE FROM settings WHERE key = ?', [`headcount_${id}`]);
    console.log(`[MANAGE] Occupant removed + token revoked: ${id}`);
    return json(res, { success: true });
  }
  // GET /api/pwa/roles + /api/pwa/departments — same labels the PWA and dashboard store (occupant-taxonomy.js)
  if (route === '/api/pwa/roles')       return json(res, Object.values(TAX.ROLES));
  if (route === '/api/pwa/departments') return json(res, Object.values(TAX.DEPTS));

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

// Seed / migrate the calibrated 0.9 m/s² threshold before the MQTT client can re-sync settings to the node.
ensureThresholdDefault().then(sealLegacyCodes).finally(loadBuildingName).finally(() => mqttClient.start({ dbRun, getSettings: getConfigSettings }));

// ── DPA retention purge: on boot + every 6 h ──
purgeRetention('startup');
setInterval(() => purgeRetention('interval'), PURGE_INTERVAL_MS);