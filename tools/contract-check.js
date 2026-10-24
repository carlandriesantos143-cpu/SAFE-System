#!/usr/bin/env node
/**
 * @file tools/contract-check.js
 * @description HTTP contract snapshot for the SAFE API server.
 *
 * It boots `server/api.js` from a TEMPORARY copy of the repository against a COPY of a SQLite
 * database, sends a fixed sequence of requests as every actor (no session, Building Safety Officer,
 * Super Admin, enrolled occupant phone), and records for each request:
 *   - HTTP status code
 *   - contract headers (Content-Type, Cache-Control, CORS, Content-Disposition)
 *   - JSON body with volatile values masked (tokens, timestamps, uptime, access codes)
 * Two snapshots are compared with --diff. An empty diff means the HTTP contract did not change.
 *
 * Safety:
 *   - The real repository and the real database are never written. Everything runs in os.tmpdir().
 *   - server/.env and server/firebase-service-account.json are NOT copied, and MQTT_URL points to a
 *     closed local port, so no MQTT command reaches the ESP32 and no push reaches any phone.
 *   - The server listens on port 8080 (hard-coded in server/api.js). The tool refuses to run when
 *     8080 is already in use, so do NOT run it on the live VM while the SAFE service is up.
 *
 * Usage:
 *   node tools/contract-check.js --db <path to a copy of safe_data.db> --out <snapshot.json> [--root <repo>]
 *   node tools/contract-check.js --diff <before.json> <after.json> [--ignore-static-body] [--api-only]
 *     --ignore-static-body  compare static files by status + headers only (page contents changed on purpose)
 *     --api-only            compare only /api/* steps (use when the static file list differs between versions)
 *
 * Exit codes: 0 = snapshot written / no differences, 1 = differences found, 2 = setup error.
 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const http = require('http');
const crypto = require('crypto');
const { spawn } = require('child_process');

const PORT = 8080;
const PEPPER = 'contract-test-pepper';
const PASSWORDS = { ct_super: 'CtSuper#2026', ct_officer: 'CtOfficer#2026' };

// Values that change on every run. Their KEYS are still compared; only the value is masked.
const VOLATILE_KEYS = new Set(['token', 'device_token', 'access_code', 'ts', 'timestamp', 'uptime',
  'server_uptime', 'last_ping', 'issued_at', 'consent_ts', 'used_at', 'used_by', 'updated_at',
  'diag_age_s', 'last_heartbeat_s', 'purged']);
const CONTRACT_HEADERS = ['content-type', 'cache-control', 'access-control-allow-origin',
  'access-control-allow-methods', 'access-control-allow-headers', 'content-disposition'];

/**
 * Reads a command-line flag value.
 * @param {string} name Flag name without dashes, e.g. "db".
 * @returns {string|null} The value after the flag, or null when the flag is absent.
 */
function arg(name) {
  const i = process.argv.indexOf('--' + name);
  return i > -1 ? process.argv[i + 1] : null;
}

/**
 * Replaces run-specific values with a placeholder so two runs can be compared.
 * Keeps every key, every array length and every stable value (success, code, message, role, ...).
 * @param {*} v   Parsed JSON value.
 * @param {string} [key] Key under which the value was found (used to detect volatile fields).
 * @returns {*} The masked copy.
 */
function mask(v, key) {
  if (key && VOLATILE_KEYS.has(key) && v !== null && v !== undefined) return `<${typeof v}>`;
  // "code" is both an error code (snake_case, stable) and an 8-character access code (random).
  if (key === 'code' && typeof v === 'string' && !/^[a-z_]+$/.test(v)) return '<access-code>';
  if (key === 'student_id' && typeof v === 'string' && /^CT-/.test(v)) return v;
  if (Array.isArray(v)) return v.map(x => mask(x));
  if (v && typeof v === 'object') {
    const o = {};
    for (const k of Object.keys(v).sort()) o[k] = mask(v[k], k);
    return o;
  }
  if (typeof v === 'string' && v.length > 200) return `<string:${crypto.createHash('sha1').update(v).digest('hex').slice(0, 12)}>`;
  return v;
}

/**
 * Resolves when nothing is listening on the port, rejects when it is busy.
 * @param {number} port TCP port to probe.
 * @returns {Promise<void>}
 */
function assertPortFree(port) {
  return new Promise((ok, fail) => {
    const s = net.createServer().once('error', () => fail(new Error(`Port ${port} is in use. Stop the SAFE service first (never run this on the live VM).`)))
      .once('listening', () => s.close(ok)).listen(port, '0.0.0.0');
  });
}

/**
 * Sends one HTTP request to the test server.
 * @param {string} method HTTP method.
 * @param {string} p      Path including query string.
 * @param {object} [opt]  { body: object|string, headers: object }
 * @returns {Promise<{status:number, headers:object, raw:Buffer}>}
 */
function send(method, p, opt = {}) {
  return new Promise((ok, fail) => {
    const body = opt.body === undefined ? null : (typeof opt.body === 'string' ? opt.body : JSON.stringify(opt.body));
    const req = http.request({ host: '127.0.0.1', port: PORT, method, path: p,
      headers: { ...(body !== null ? { 'Content-Type': 'application/json' } : {}), ...(opt.headers || {}) } }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => ok({ status: res.statusCode, headers: res.headers, raw: Buffer.concat(chunks) }));
    });
    req.on('error', fail);
    if (body !== null) req.write(body);
    req.end();
  });
}

/**
 * Copies the parts of the repository the server needs into a temporary folder.
 * Secrets (.env, Firebase service account) are skipped on purpose.
 * @param {string} root   Repository root.
 * @param {string} dbPath Database copy to use.
 * @returns {string} The temporary repository root.
 */
function makeSandbox(root, dbPath) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'safe-contract-'));
  const skip = new Set(['.env', 'firebase-service-account.json']);
  for (const d of ['server', 'dashboard', 'safe-alert']) {
    fs.cpSync(path.join(root, d), path.join(tmp, d), { recursive: true,
      filter: src => !skip.has(path.basename(src)) && !/[\\/]node_modules([\\/]|$)/.test(src) });
  }
  fs.copyFileSync(path.join(root, 'package.json'), path.join(tmp, 'package.json'));
  fs.symlinkSync(path.join(root, 'node_modules'), path.join(tmp, 'node_modules'), 'junction');
  fs.copyFileSync(dbPath, path.join(tmp, 'safe_data.db'));
  return tmp;
}

/**
 * Adds the two test admin accounts to the sandbox database (same scrypt format as the server).
 * @param {string} dbFile Sandbox database path.
 * @returns {Promise<void>}
 */
function seedAdmins(dbFile) {
  const sqlite3 = require(require.resolve('sqlite3', { paths: [path.dirname(dbFile)] }));
  const db = new sqlite3.Database(dbFile);
  const hash = pw => { const salt = crypto.randomBytes(16).toString('hex'); return `${salt}:${crypto.scryptSync(pw, salt, 32).toString('hex')}`; };
  const rows = [['user_ct_super', { role: 'superadmin', pass: hash(PASSWORDS.ct_super) }],
                ['user_ct_officer', { role: 'buildingadmin', pass: hash(PASSWORDS.ct_officer) }]];
  return new Promise((ok, fail) => db.serialize(() => {
    for (const [k, v] of rows) db.run('INSERT OR REPLACE INTO settings (key,value) VALUES (?,?)', [k, JSON.stringify(v)]);
    db.close(e => e ? fail(e) : ok());
  }));
}

/**
 * Boots server/api.js inside the sandbox and waits for /api/heartbeat.
 * @param {string} tmp Sandbox root.
 * @returns {Promise<{child: import('child_process').ChildProcess, log: string[]}>}
 */
async function bootServer(tmp) {
  const log = [];
  const child = spawn(process.execPath, ['server/api.js'], { cwd: tmp,
    env: { ...process.env, MQTT_URL: 'mqtt://127.0.0.1:1', MQTT_USER: '', MQTT_PASS: '', CLAIM_PEPPER: PEPPER,
           GOOGLE_CLIENT_ID: '', GOOGLE_ALLOWED_HD: '', MQTT_HOST: 'contract-test.invalid', MQTT_PORT: '8883' } });
  child.stdout.on('data', d => log.push(String(d)));
  child.stderr.on('data', d => log.push(String(d)));
  for (let i = 0; i < 60; i++) {
    try { const r = await send('GET', '/api/heartbeat'); if (r.status === 200) { await new Promise(r2 => setTimeout(r2, 1500)); return { child, log }; } } catch {}
    await new Promise(r => setTimeout(r, 250));
  }
  child.kill();
  throw new Error('Server did not start:\n' + log.join(''));
}

/**
 * Runs the fixed request scenario and returns the recorded contract entries.
 * The order matters: later steps use the tokens and codes earlier steps produced.
 * @returns {Promise<object[]>}
 */
async function scenario() {
  const out = [];
  const ctx = {};
  /**
   * Sends a request and records its contract.
   * @param {string} id     Stable step name.
   * @param {string} method HTTP method.
   * @param {string} p      Path.
   * @param {object} [opt]  { as: 'super'|'officer', device: true|string, body, headers, keepBody }
   * @returns {Promise<*>} Parsed JSON body (unmasked) or null.
   */
  async function step(id, method, p, opt = {}) {
    const headers = { ...(opt.headers || {}) };
    if (opt.as) headers['x-safe-token'] = ctx[opt.as];
    if (opt.device) headers['x-device-token'] = opt.device === true ? ctx.device : opt.device;
    const r = await send(method, p, { body: opt.body, headers });
    const h = {};
    for (const k of CONTRACT_HEADERS) if (r.headers[k] !== undefined) h[k] = r.headers[k];
    let body, parsed = null;
    const ct = String(r.headers['content-type'] || '');
    if (ct.includes('application/json')) {
      try { parsed = JSON.parse(r.raw.toString('utf8')); body = mask(parsed); } catch { body = '<invalid json>'; }
    } else if (ct.includes('text/csv')) {
      body = { csv_header: r.raw.toString('utf8').split('\n')[0], lines: r.raw.toString('utf8').split('\n').length };
    } else {
      body = { sha1: crypto.createHash('sha1').update(r.raw).digest('hex'), bytes: r.raw.length, static: true };
    }
    out.push({ id, method, path: p.replace(/token=[^&]+/, 'token=<token>'), status: r.status, headers: h, body });
    return parsed;
  }

  const FLOOR = 'Ground Floor', ROLE = 'Student', DEPT = 'College of Computer Studies (CCS)';

  // ── 1. Transport, CORS, public reads ──
  await step('options', 'OPTIONS', '/api/overview');
  await step('heartbeat', 'GET', '/api/heartbeat');
  await step('heartbeat.post', 'POST', '/api/heartbeat', { body: {} });
  for (const p of ['/api/overview', '/api/events', '/api/events/stats', '/api/manage/building', '/api/manage/contacts',
                   '/api/manage/floorplan/Ground%20Floor', '/api/pwa/roles', '/api/pwa/departments', '/api/pwa/auth/mode'])
    await step('public ' + p, 'GET', p);

  // ── 2. Gate: no session ──
  for (const [m, p] of [['GET', '/api/pwa/headcount'], ['GET', '/api/settings'], ['POST', '/api/overview'], ['GET', '/api/nope'],
                        ['GET', '/api/sensor/latest'], ['GET', '/api/audit-log'], ['POST', '/api/manage/building'], ['DELETE', '/api/pwa/occupant/x']])
    await step('noauth ' + m + ' ' + p, m, p, { body: m === 'GET' ? undefined : {} });
  await step('fcm.notify.badkey', 'POST', '/api/fcm/notify', { body: {}, headers: { 'x-safe-internal': 'x'.repeat(48) } });

  // ── 3. Login ──
  await step('login.empty', 'POST', '/api/auth/login', { body: {} });
  await step('login.wrong', 'POST', '/api/auth/login', { body: { username: 'ct_super', password: 'wrong' } });
  await step('login.badjson', 'POST', '/api/auth/login', { body: 'not json' });
  ctx.super = (await step('login.super', 'POST', '/api/auth/login', { body: { username: 'ct_super', password: PASSWORDS.ct_super } })).token;
  ctx.officer = (await step('login.officer', 'POST', '/api/auth/login', { body: { username: 'ct_officer', password: PASSWORDS.ct_officer } })).token;
  await step('badtoken', 'GET', '/api/settings', { headers: { 'x-safe-token': 'deadbeef' } });

  // ── 4. Officer (buildingadmin) reads + forbidden routes ──
  for (const p of ['/api/overview', '/api/sensor/latest', '/api/sensor/history', '/api/sensor/history?limit=5', '/api/sensor/history?secs=60',
                   '/api/sensor/historyX', '/api/events', '/api/events/stats', '/api/settings', '/api/diagnostics', '/api/pwa/headcount',
                   '/api/pwa/occupants', '/api/pwa/allclear', '/api/nope'])
    await step('officer GET ' + p, 'GET', p, { as: 'officer' });
  for (const [m, p] of [['POST', '/api/settings'], ['GET', '/api/audit-log'], ['GET', '/api/auth/users'], ['POST', '/api/cmd/restart'],
                        ['POST', '/api/admin/auth-mode'], ['POST', '/api/admin/purge'], ['POST', '/api/cmd/calibrate'], ['DELETE', '/api/auth/users/x']])
    await step('officer forbidden ' + m + ' ' + p, m, p, { as: 'officer', body: m === 'GET' ? undefined : {} });
  await step('officer drill', 'POST', '/api/cmd/drill', { as: 'officer', body: { active: true } });
  await step('officer drill.badjson', 'POST', '/api/cmd/drill', { as: 'officer', body: 'x' });

  // ── 5. Super Admin: accounts ──
  await step('super nope', 'GET', '/api/nope', { as: 'super' });
  await step('users.list', 'GET', '/api/auth/users', { as: 'super' });
  await step('users.create.missing', 'POST', '/api/auth/users', { as: 'super', body: { username: 'ct_tmp' } });
  await step('users.create.badname', 'POST', '/api/auth/users', { as: 'super', body: { username: 'a b', password: 'Secret#1', role: 'buildingadmin' } });
  await step('users.create.weak', 'POST', '/api/auth/users', { as: 'super', body: { username: 'ct_tmp', password: '123', role: 'buildingadmin' } });
  await step('users.create', 'POST', '/api/auth/users', { as: 'super', body: { username: 'ct_tmp', password: 'Secret#1', role: 'superadmin' } });
  await step('users.create.dup', 'POST', '/api/auth/users', { as: 'super', body: { username: 'ct_tmp', password: 'Secret#1', role: 'superadmin' } });
  await step('users.put.badrole', 'PUT', '/api/auth/users/ct_tmp', { as: 'super', body: { role: 'god' } });
  await step('users.put.badjson', 'PUT', '/api/auth/users/ct_tmp', { as: 'super', body: '{bad' });
  await step('users.put.nochange', 'PUT', '/api/auth/users/ct_tmp', { as: 'super', body: { role: 'superadmin' } });
  await step('users.put.role', 'PUT', '/api/auth/users/ct_tmp', { as: 'super', body: { role: 'buildingadmin', password: 'Another#2' } });
  await step('users.put.self', 'PUT', '/api/auth/users/ct_super', { as: 'super', body: { role: 'buildingadmin' } });
  await step('users.put.selfpw', 'PUT', '/api/auth/users/ct_super', { as: 'super', body: { password: 'Another#2' } });
  await step('users.put.unknown', 'PUT', '/api/auth/users/ct_ghost', { as: 'super', body: { role: 'buildingadmin' } });
  await step('users.delete.self', 'DELETE', '/api/auth/users/ct_super', { as: 'super' });
  await step('users.delete.unknown', 'DELETE', '/api/auth/users/ct_ghost', { as: 'super' });
  await step('users.delete', 'DELETE', '/api/auth/users/ct_tmp', { as: 'super' });
  await step('auth.change.retired', 'POST', '/api/auth/change', { as: 'super', body: {} });
  await step('auth.users.get-on-users-slash', 'GET', '/api/auth/users/ct_tmp', { as: 'super' });

  // ── 6. Self-service password change (officer) ──
  const PW = '/api/auth/profile/password';
  await step('pw.badjson', 'PUT', PW, { as: 'officer', body: '{x' });
  await step('pw.missing', 'PUT', PW, { as: 'officer', body: {} });
  await step('pw.weak', 'PUT', PW, { as: 'officer', body: { currentPassword: 'a', newPassword: '1' } });
  await step('pw.mismatch', 'PUT', PW, { as: 'officer', body: { currentPassword: 'a', newPassword: 'abcdefg', confirmPassword: 'zzz' } });
  await step('pw.same', 'PUT', PW, { as: 'officer', body: { currentPassword: 'abcdefg', newPassword: 'abcdefg' } });
  await step('pw.wrongcur', 'PUT', PW, { as: 'officer', body: { currentPassword: 'wrong-one', newPassword: 'abcdefg' } });
  await step('pw.ok', 'PUT', PW, { as: 'officer', body: { currentPassword: PASSWORDS.ct_officer, newPassword: 'NewOfficer#1', confirmPassword: 'NewOfficer#1' } });
  await step('pw.post-method', 'POST', PW, { as: 'officer', body: {} });

  // ── 7. Settings, commands, audit, auth mode, FCM ──
  await step('settings.get', 'GET', '/api/settings', { as: 'super' });
  await step('settings.post.range', 'POST', '/api/settings', { as: 'super', body: { threshold: 50 } });
  await step('settings.post.ok', 'POST', '/api/settings', { as: 'super', body: { threshold: 0.9, alert_duration: 10, node_id: 'x' } });
  for (const c of ['calibrate', 'restart', 'wifi_reset']) await step('cmd ' + c, 'POST', '/api/cmd/' + c, { as: 'super', body: {} });
  await step('cmd.get-calibrate', 'GET', '/api/cmd/calibrate', { as: 'super' });
  await step('audit.json', 'GET', '/api/audit-log?limit=5', { as: 'super' });
  await step('audit.csv', 'GET', '/api/audit-log?limit=3&format=csv', { as: 'super' });
  await step('authmode.bad', 'POST', '/api/admin/auth-mode', { as: 'super', body: { mode: 'bad' } });
  await step('authmode.badjson', 'POST', '/api/admin/auth-mode', { as: 'super', body: '[x' });
  await step('authmode.study', 'POST', '/api/admin/auth-mode', { as: 'super', body: { mode: 'study' } });
  await step('pwa.authmode.study', 'GET', '/api/pwa/auth/mode');
  await step('fcm.register', 'POST', '/api/fcm/register', { body: { token: 'contract-test-token-'.padEnd(48, 'x') } });
  await step('fcm.register.notoken', 'POST', '/api/fcm/register', { body: {} });
  await step('fcm.notify.super', 'POST', '/api/fcm/notify', { as: 'super', body: { mode: 'DRILL', peak: 1.2 } });

  // ── 8. Occupant lifecycle (officer issues code → phone claims → responds → erases) ──
  const occ = { name: 'Contract Test Occupant', student_id: 'CT-0001', role: ROLE, department: DEPT, floor: FLOOR, contact_number: '09171234567' };
  await step('occ.add.badjson', 'POST', '/api/pwa/occupant', { as: 'officer', body: '{' });
  await step('occ.add.noname', 'POST', '/api/pwa/occupant', { as: 'officer', body: { student_id: 'CT-0009' } });
  await step('occ.add.badid', 'POST', '/api/pwa/occupant', { as: 'officer', body: { ...occ, student_id: 'a b' } });
  await step('occ.add.visid', 'POST', '/api/pwa/occupant', { as: 'officer', body: { ...occ, student_id: 'VIS-1234' } });
  await step('occ.add.badphone', 'POST', '/api/pwa/occupant', { as: 'officer', body: { ...occ, contact_number: '12345' } });
  await step('occ.add.badfloor', 'POST', '/api/pwa/occupant', { as: 'officer', body: { ...occ, floor: '99th' } });
  ctx.code1 = (await step('occ.add', 'POST', '/api/pwa/occupant', { as: 'officer', body: occ })).access_code;
  await step('occ.add.dup', 'POST', '/api/pwa/occupant', { as: 'officer', body: occ });
  const vis = await step('occ.add.visitor', 'POST', '/api/pwa/occupant', { as: 'officer', body: { kind: 'visitor', name: 'CT Visitor', floor: FLOOR } });
  ctx.visId = vis.student_id; ctx.visCode = vis.access_code;
  await step('occ.list', 'GET', '/api/pwa/occupants', { as: 'officer' });
  await step('code.view', 'GET', '/api/manage/occupants/CT-0001/code', { as: 'officer' });
  ctx.code1 = (await step('code.regen', 'POST', '/api/manage/occupants/CT-0001/regenerate-code', { as: 'officer', body: {} })).code;
  await step('code.badid', 'GET', '/api/manage/occupants/a/code', { as: 'officer' });
  await step('code.unknown', 'GET', '/api/manage/occupants/CT-9999/code', { as: 'officer' });
  await step('code.405', 'PUT', '/api/manage/occupants/CT-0001/code', { as: 'officer', body: {} });
  await step('code.noauth', 'GET', '/api/manage/occupants/CT-0001/code');

  await step('claim.badjson', 'POST', '/api/pwa/auth/claim', { body: '{' });
  await step('claim.short', 'POST', '/api/pwa/auth/claim', { body: { code: 'ABC' } });
  await step('claim.unknown', 'POST', '/api/pwa/auth/claim', { body: { code: 'ZZZZZZZZ', consent: true } });
  await step('claim.noconsent', 'POST', '/api/pwa/auth/claim', { body: { code: ctx.code1 } });
  ctx.device = (await step('claim.ok', 'POST', '/api/pwa/auth/claim', { body: { code: ctx.code1, consent: true } })).device_token;
  await step('claim.reuse', 'POST', '/api/pwa/auth/claim', { body: { code: ctx.code1, consent: true } });
  await step('code.view.enrolled', 'GET', '/api/manage/occupants/CT-0001/code', { as: 'officer' });

  await step('register.notoken', 'POST', '/api/pwa/register', { body: { floor: '2nd Floor' } });
  await step('register.badjson', 'POST', '/api/pwa/register', { body: '{' });
  await step('register.identity', 'POST', '/api/pwa/register', { device: true, body: { name: 'Someone Else' } });
  await step('register.ok', 'POST', '/api/pwa/register', { device: true, body: { floor: '2nd Floor' } });
  await step('register.badfloor', 'POST', '/api/pwa/register', { device: true, body: { floor: 'Roof' } });
  await step('status.query', 'GET', '/api/pwa/status?token=' + ctx.device);
  await step('status.header', 'GET', '/api/pwa/status', { device: true });
  await step('status.none', 'GET', '/api/pwa/status');
  await step('safe.notoken', 'POST', '/api/pwa/safe', { body: {} });
  await step('safe.badjson', 'POST', '/api/pwa/safe', { body: 'x' });
  await step('safe.ok', 'POST', '/api/pwa/safe', { device: true, body: { is_drill: true } });
  await step('help.ok', 'POST', '/api/pwa/help', { device: true, body: {} });
  await step('help.notoken', 'POST', '/api/pwa/help', { body: {} });
  await step('status.after', 'GET', '/api/pwa/status', { device: true });
  await step('headcount.list', 'GET', '/api/pwa/headcount', { as: 'officer' });
  await step('headcount.post-any-method', 'POST', '/api/pwa/headcount', { as: 'super', body: {} });
  await step('headcount.delete', 'DELETE', '/api/pwa/headcount/CT-0001', { as: 'officer' });
  await step('headcount.delete.again', 'DELETE', '/api/pwa/headcount/CT-0001', { as: 'officer' });
  await step('safe.again', 'POST', '/api/pwa/safe', { device: true, body: {} });
  await step('headcount.clear', 'POST', '/api/pwa/headcount/clear', { as: 'officer', body: {} });
  await step('headcount.clear.get', 'GET', '/api/pwa/headcount/clear', { as: 'officer' });
  await step('safe.third', 'POST', '/api/pwa/safe', { device: true, body: {} });
  await step('allclear.post', 'POST', '/api/pwa/allclear', { as: 'officer', body: {} });
  await step('allclear.get', 'GET', '/api/pwa/allclear', { as: 'officer' });

  await step('google.study', 'POST', '/api/pwa/auth/google', { body: { credential: 'x' } });
  await step('authmode.defense', 'POST', '/api/admin/auth-mode', { as: 'super', body: { mode: 'defense' } });
  await step('google.notconfigured', 'POST', '/api/pwa/auth/google', { body: { credential: 'x' } });
  await step('authmode.study2', 'POST', '/api/admin/auth-mode', { as: 'super', body: { mode: 'study' } });

  await step('logout.ok', 'POST', '/api/pwa/auth/logout', { device: true, body: {} });
  await step('logout.again', 'POST', '/api/pwa/auth/logout', { device: true, body: {} });
  await step('code.view.used', 'GET', '/api/manage/occupants/CT-0001/code', { as: 'officer' });
  ctx.code1 = (await step('code.regen2', 'POST', '/api/manage/occupants/CT-0001/regenerate-code', { as: 'officer', body: {} })).code;
  ctx.device = (await step('claim.again', 'POST', '/api/pwa/auth/claim', { body: { code: ctx.code1, consent: true } })).device_token;
  await step('safe.reenrolled', 'POST', '/api/pwa/safe', { device: true, body: {} });
  await step('forget.ok', 'POST', '/api/pwa/forget', { device: true, body: { fcm_token: 'contract-test-token-'.padEnd(48, 'x') } });
  await step('forget.again', 'POST', '/api/pwa/forget', { device: true, body: {} });
  await step('forget.empty', 'POST', '/api/pwa/forget');

  ctx.device = (await step('visitor.claim', 'POST', '/api/pwa/auth/claim', { body: { code: ctx.visCode, consent: true } })).device_token;
  await step('visitor.register.phone', 'POST', '/api/pwa/register', { device: true, body: { contact_number: '09170000000' } });
  await step('occ.delete', 'DELETE', '/api/pwa/occupant/' + encodeURIComponent(ctx.visId), { as: 'officer' });
  await step('occ.delete.again', 'DELETE', '/api/pwa/occupant/' + encodeURIComponent(ctx.visId), { as: 'officer' });
  await step('visitor.safe.after-delete', 'POST', '/api/pwa/safe', { device: true, body: {} });
  await step('occ.delete.ct', 'DELETE', '/api/pwa/occupant/CT-0001', { as: 'officer' });

  // ── 9. Manage: building, contacts, floor plans ──
  await step('building.post.officer', 'POST', '/api/manage/building', { as: 'officer', body: { name: 'Renamed', address: 'CT address', drrmo: '', assembly: 'Court' } });
  await step('building.get', 'GET', '/api/manage/building', { as: 'officer' });
  await step('building.post.super', 'POST', '/api/manage/building', { as: 'super', body: { name: 'Saint Benedict Hall', address: 'CT address 2' } });
  await step('building.post.badjson', 'POST', '/api/manage/building', { as: 'super', body: '{' });
  await step('building.put', 'PUT', '/api/manage/building', { as: 'super', body: {} });
  await step('contacts.post', 'POST', '/api/manage/contacts', { as: 'officer', body: [{ id: 1, name: 'National Emergency Hotline', number: '911', type: 'national', icon: 'alert-triangle' }] });
  await step('contacts.get', 'GET', '/api/manage/contacts');
  await step('floorplan.post.noimage', 'POST', '/api/manage/floorplan/CT', { as: 'officer', body: {} });
  await step('floorplan.post', 'POST', '/api/manage/floorplan/CT', { as: 'officer', body: { image: 'data:image/png;base64,iVBORw0KGgo=' } });
  await step('floorplan.get', 'GET', '/api/manage/floorplan/CT');
  await step('floorplan.delete', 'DELETE', '/api/manage/floorplan/CT', { as: 'officer' });
  await step('floorplan.get.after', 'GET', '/api/manage/floorplan/CT');
  await step('floorplan.delete.noauth', 'DELETE', '/api/manage/floorplan/CT');
  await step('occ.add.visitor.renamed-building', 'POST', '/api/pwa/occupant', { as: 'officer', body: { kind: 'visitor', name: 'CT Visitor 2', floor: FLOOR } });

  // ── 10. Retention purge, logout of sessions via role edit ──
  await step('purge', 'POST', '/api/admin/purge', { as: 'super', body: {} });
  await step('purge.get', 'GET', '/api/admin/purge', { as: 'super' });

  // ── 11. Static files and path-traversal guard ──
  for (const p of ['/', '/index.html', '/login.html', '/css/base.css', '/js/shell/shell-core.js', '/safe-alert/', '/safe-alert/home.html',
                   '/safe-alert/js/core/api.js', '/firebase-messaging-sw.js', '/manifest.json', '/icon-192.png', '/icon-512.png',
                   '/safe-alert/../server/.env', '/%2e%2e/safe_data.db', '/safe-alert/%2e%2e/server/api.js', '/.git/config',
                   '/nope.html', '/safe-alert/nope.js', '/%E0%A4%A', '/server/api.js'])
    await step('static ' + p, 'GET', p);
  return out;
}

/**
 * Compares two snapshot files and prints every difference.
 * @param {string} a Path to the "before" snapshot.
 * @param {string} b Path to the "after" snapshot.
 * @param {boolean} ignoreStaticBody When true, static files are compared by status and headers only
 *                                   (used after Phase 2/3, where page contents change on purpose).
 * @param {boolean} [apiOnly]       When true, only /api/* and OPTIONS steps are compared.
 * @returns {number} Number of differing steps.
 */
function diff(a, b, ignoreStaticBody, apiOnly) {
  const A = JSON.parse(fs.readFileSync(a, 'utf8')).entries, B = JSON.parse(fs.readFileSync(b, 'utf8')).entries;
  let n = 0;
  if (A.length !== B.length) { console.log(`Step count differs: ${A.length} vs ${B.length}`); n++; }
  for (let i = 0; i < Math.min(A.length, B.length); i++) {
    const x = { ...A[i] }, y = { ...B[i] };
    if (apiOnly && !/^\/api\//.test(x.path) && x.method !== 'OPTIONS') continue;
    if (ignoreStaticBody && x.body && x.body.static) { delete x.body; delete y.body; }
    const sx = JSON.stringify(x), sy = JSON.stringify(y);
    if (sx !== sy) {
      n++;
      console.log(`\n✗ [${i}] ${x.id}\n  before: ${sx.slice(0, 600)}\n  after:  ${sy.slice(0, 600)}`);
    }
  }
  console.log(n ? `\n${n} step(s) differ.` : `No differences across ${A.length} steps.`);
  return n;
}

async function main() {
  if (process.argv.includes('--diff')) {
    const i = process.argv.indexOf('--diff');
    process.exit(diff(process.argv[i + 1], process.argv[i + 2], process.argv.includes('--ignore-static-body'), process.argv.includes('--api-only')) ? 1 : 0);
  }
  const root = path.resolve(arg('root') || path.join(__dirname, '..'));
  const dbPath = arg('db'), outFile = arg('out');
  if (!dbPath || !outFile) { console.error('Usage: node tools/contract-check.js --db <copy of safe_data.db> --out <snapshot.json> [--root <repo>]'); process.exit(2); }
  if (path.resolve(dbPath) === path.resolve(root, 'safe_data.db')) console.warn('[contract] Note: the live DB file is only READ and copied; it is never opened by the test server.');
  await assertPortFree(PORT);
  const tmp = makeSandbox(root, dbPath);
  await seedAdmins(path.join(tmp, 'safe_data.db'));
  const { child, log } = await bootServer(tmp);
  let entries;
  try { entries = await scenario(); }
  finally { child.kill(); }
  await new Promise(r => setTimeout(r, 500));
  fs.writeFileSync(outFile, JSON.stringify({ created: new Date().toISOString(), root, steps: entries.length, entries }, null, 1));
  fs.writeFileSync(outFile.replace(/\.json$/, '') + '.server.log', log.join(''));
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
  console.log(`[contract] ${entries.length} steps recorded → ${outFile}`);
}

main().catch(e => { console.error('[contract] ' + e.message); process.exit(2); });
