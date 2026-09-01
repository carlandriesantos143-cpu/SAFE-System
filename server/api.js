// SAFE System — API Server v1.4
// Run: node api.js
// Dashboard: http://localhost:8080

const http     = require('http');
const path     = require('path');
const fs       = require('fs');
const crypto   = require('crypto');
const https    = require('https');
const mqttClient = require('./mqtt-client');

const DB_PATH        = path.join(__dirname, '..', 'safe_data.db');
const PORT           = 8080;
const DASH_DIR       = path.join(__dirname, '..', 'dashboard');
const PWA_DIR        = path.join(__dirname, '..', 'safe-alert');
const DEFAULT_USER   = 'admin';
const DEFAULT_PASS   = 'safe2026';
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
  db.run('PRAGMA journal_mode=WAL');    // readers don't block the writer
  db.run('PRAGMA synchronous=NORMAL');  // safe w/ WAL, less fsync stall
  db.run('PRAGMA busy_timeout=3000');   // wait on a lock instead of throwing SQLITE_BUSY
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
function json(res, data, status=200) {
  res.writeHead(status, {
    'Content-Type':'application/json',
    'Access-Control-Allow-Origin':'*',
    'Access-Control-Allow-Methods':'GET,POST,PUT,DELETE,OPTIONS',
    'Access-Control-Allow-Headers':'Content-Type,x-safe-token,x-device-token',
  });
  res.end(JSON.stringify(data));
}

function serveFile(res, fp) {
  const ext = path.extname(fp);
  const mime = {
    '.html':'text/html',
    '.css':'text/css',
    '.js':'application/javascript',
    '.png':'image/png',
    '.json':'application/json',
  }[ext] || 'text/plain';
  // Cache policy: never let Cloudflare or the browser pin a stale service worker,
  // HTML, JS or CSS — always revalidate so code updates take effect immediately.
  // Images can be cached for a day.
  let cache = 'no-cache';
  if (fp.endsWith('firebase-messaging-sw.js')) cache = 'no-cache, no-store, must-revalidate';
  else if (ext === '.png' || ext === '.ico') cache = 'public, max-age=86400';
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

async function isOnline() {
  const rows = await dbAll('SELECT timestamp FROM sensor_readings ORDER BY id DESC LIMIT 1');
  if (!rows.length) return false;
  const last = new Date(rows[0].timestamp.replace(' ','T'));
  return (Date.now() - last.getTime()) < 15000;
}

// ── Auth helpers ────────────────────────────────────────────────────────────
async function isAuthorized(req) {
  const token = req.headers['x-safe-token'];
  if (!token) return false;
  const rows = await dbAll("SELECT value FROM settings WHERE key='auth_token'");
  return rows[0]?.value === token;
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
    '/api/overview',
    '/api/events',
    '/api/events/stats',
    '/api/pwa/safe',
    '/api/pwa/help',
    '/api/pwa/headcount',
    '/api/pwa/allclear',
    '/api/pwa/register',
    '/api/pwa/occupants',
    '/api/fcm/register',
    '/api/fcm/notify',
    '/api/manage/building',
    '/api/manage/contacts',
    '/api/manage/floorplan',
    '/api/pwa/roles',
    '/api/pwa/departments',
  ];

  const isPublic = PUBLIC.some(p => route === p || route.startsWith(p));
  if (!isPublic) {
    if (!(await isAuthorized(req))) {
      return json(res, { error: 'Unauthorized' }, 401);
    }
  }

  // POST /api/auth/login
  if (route === '/api/auth/login' && req.method === 'POST') {
    const body = JSON.parse(await readBody(req));
    const uRow = await dbAll("SELECT value FROM settings WHERE key='auth_user'");
    const pRow = await dbAll("SELECT value FROM settings WHERE key='auth_pass'");
    const storedUser = uRow[0]?.value || DEFAULT_USER;
    const storedPass = pRow[0]?.value || DEFAULT_PASS;
    if (body.username === storedUser && body.password === storedPass) {
      const token = crypto.randomBytes(32).toString('hex');
      await dbRun("INSERT OR REPLACE INTO settings (key,value) VALUES ('auth_token',?)", [token]);
      return json(res, { success: true, token });
    }
    return json(res, { success: false }, 401);
  }

  // POST /api/auth/change
  if (route === '/api/auth/change' && req.method === 'POST') {
    const body = JSON.parse(await readBody(req));
    if (body.username) await dbRun("INSERT OR REPLACE INTO settings (key,value) VALUES ('auth_user',?)", [body.username]);
    if (body.password) await dbRun("INSERT OR REPLACE INTO settings (key,value) VALUES ('auth_pass',?)", [body.password]);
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
      lastPing = diff < 60 ? `${diff}s ago` : `${Math.floor(diff/60)}m ago`;
    }
    return json(res, {
      sensor: { online, last_ping: lastPing, mode: latest?.mode||null, x: latest?.x_ms2??null, y: latest?.y_ms2??null, z: latest?.z_ms2??null, timestamp: latest?.timestamp||null },
      stats:  { total_events: evtRow?.total||0, last_event_date: evtRow?.last_ts||null, uptime: settings.uptime||Math.floor(process.uptime()) },
      alert:  { active: latest?.mode==='EARTHQUAKE', last_event: lastEv||null },
    });
  }

  // GET /api/sensor/latest
  if (route === '/api/sensor/latest') {
    const rows = await dbAll('SELECT * FROM sensor_readings ORDER BY id DESC LIMIT 1');
    return json(res, rows[0]||null);
  }

  // GET /api/sensor/history
  if (route.startsWith('/api/sensor/history')) {
    const u     = new URL('http://x'+req.url);
    const limit = parseInt(u.searchParams.get('limit')||'60');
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
    return json(res, await getSettings());
  }

  // POST /api/settings
  if (route === '/api/settings' && req.method === 'POST') {
    const body = JSON.parse(await readBody(req));
    for (const [k,v] of Object.entries(body))
      await dbRun('INSERT OR REPLACE INTO settings (key,value) VALUES (?,?)', [k,v]);
    try {
      if (body.threshold)       await mqttPublish('safe/cmd/threshold', body.threshold);
      if (body.confirm_samples) await mqttPublish('safe/cmd/confirm_samples', body.confirm_samples);
      if (body.alert_duration)  await mqttPublish('safe/cmd/alert_duration', body.alert_duration);
      if (body.sustained_shake) await mqttPublish('safe/cmd/sustained_shake', body.sustained_shake);
    } catch(e) { console.warn('[MQTT] Could not publish:', e.message); }
    return json(res, { success: true });
  }

  // GET /api/diagnostics
  if (route === '/api/diagnostics') {
    const s      = await getSettings();
    const online = await isOnline();
    return json(res, {
      online,
      esp_ip:          s.esp_ip          || null,
      rssi:            s.rssi            ? parseInt(s.rssi) : null,
      free_heap:       s.free_heap       ? parseInt(s.free_heap) : null,
      uptime:          s.uptime          ? parseInt(s.uptime) : null,
      fw_version:      s.fw_version      || 'v1.2',
      threshold:       s.threshold       ? parseFloat(s.threshold) : 1.5,
      confirm_samples: s.confirm_samples ? parseInt(s.confirm_samples) : 3,
      broker_ip:       s.broker_ip       || BROKER,
      mqtt_port:       s.mqtt_port       || String(BROKER_PORT),
      node_id:         s.node_id         || 'SAFE_NODE_01',
      ssid:            s.ssid            || null,
      baseline_x:      s.baseline_x      || null,
      baseline_y:      s.baseline_y      || null,
      baseline_z:      s.baseline_z      || null,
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
    const body = JSON.parse(await readBody(req));
    const occupantId = body.id || body.student_id;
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
      [`occupant_${occupantId}`, JSON.stringify(body)]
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

  // GET /api/pwa/status?token=... → is this device still registered? (occupant not removed)
  if (route === '/api/pwa/status' && req.method === 'GET') {
    const u = new URL('http://x' + req.url);
    const tok = u.searchParams.get('token') || deviceToken(req, {});
    return json(res, { registered: await isRegisteredDevice(tok) });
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
    await dbRun(
      `INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)`,
      [`headcount_${body.student_id}`, JSON.stringify({
        name:       body.name,
        student_id: body.student_id,
        role:       body.role,
        department: body.department,
        floor:      body.floor,
        building:   body.building,
        status:     'safe',
        is_drill:   body.is_drill || false,
        timestamp:  body.timestamp || new Date().toISOString(),
      })]
    );
    console.log(`[PWA] I Am Safe: ${body.name} (${body.student_id})`);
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
    await dbRun(
      `INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)`,
      [`headcount_${body.student_id}`, JSON.stringify({
        name:       body.name,
        student_id: body.student_id,
        role:       body.role       || '—',
        department: body.department || '—',
        floor:      body.floor,
        building:   body.building,
        status:     'help',
        timestamp:  body.timestamp || new Date().toISOString(),
      })]
    );
    console.log(`[PWA] Need Help: ${body.name} (${body.student_id})`);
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
      drrmo:    'Ground Floor, Room 101',
      assembly: 'Open ground area, East side of building',
    };
    return json(res, info);
  }

  // POST /api/manage/building
  if (route === '/api/manage/building' && req.method === 'POST') {
    const body = JSON.parse(await readBody(req));
    await dbRun("INSERT OR REPLACE INTO settings (key,value) VALUES ('building_info',?)",
      [JSON.stringify(body)]);
    return json(res, { success: true });
  }

  // GET /api/manage/contacts
  if (route === '/api/manage/contacts' && req.method === 'GET') {
    const rows = await dbAll("SELECT value FROM settings WHERE key='contacts'");
    const contacts = rows[0]?.value ? JSON.parse(rows[0].value) : [
      { id:1, name:'Emergency Hotline',         number:'911',            type:'national', icon:'alert-triangle' },
      { id:2, name:'Philippine Red Cross',      number:'143',            type:'national', icon:'heart'          },
      { id:3, name:'Bureau of Fire Protection', number:'160',            type:'national', icon:'flame'          },
      { id:4, name:'Building Admin',            number:'(02) 8123-4567', type:'building', icon:'building-2'     },
      { id:5, name:'Local DRRMO',               number:'(02) 8765-4321', type:'building', icon:'shield'         },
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
    const rows  = await dbAll("SELECT value FROM settings WHERE key=?", [`floorplan_${floor}`]);
    if (!rows[0]?.value) return json(res, { image: null });
    return json(res, { image: rows[0].value });
  }

  // POST /api/manage/floorplan/:floor
  if (route.startsWith('/api/manage/floorplan/') && req.method === 'POST') {
    const floor = route.replace('/api/manage/floorplan/', '');
    const body  = JSON.parse(await readBody(req));
    if (!body.image) return json(res, { success: false, message: 'No image provided' }, 400);
    await dbRun("INSERT OR REPLACE INTO settings (key,value) VALUES (?,?)",
      [`floorplan_${floor}`, body.image]);
    console.log(`[MANAGE] Floor plan saved: ${floor}`);
    return json(res, { success: true });
  }

  // DELETE /api/manage/floorplan/:floor  (persist floor-plan removal)
  if (route.startsWith('/api/manage/floorplan/') && req.method === 'DELETE') {
    const floor = route.replace('/api/manage/floorplan/', '');
    await dbRun('DELETE FROM settings WHERE key = ?', [`floorplan_${floor}`]);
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
    return json(res, [
      'Student',
      'Faculty',
      'Non-Teaching Staff',
      'Dean',
      'Security Guard',
      'Maintenance Staff',
      'Visitor'
    ]);
  }

  // GET /api/pwa/departments
  if (route === '/api/pwa/departments') {
    return json(res, [
      'College of Radiologic Technology (CRT)',
      'College of Physical Therapy (CPT)',
      'College of Computer Studies (CCS)',
      'RADTECH Program',
      'Administration',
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
    const fp = path.join(PWA_DIR, sub);
    serveFile(res, fp);
  } else {
    const fp = (route === '/' || route === '/index.html')
      ? path.join(DASH_DIR, 'index.html')
      : path.join(DASH_DIR, route.slice(1));
    serveFile(res, fp);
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

mqttClient.start({ dbRun });