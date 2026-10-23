#!/usr/bin/env node
/* ════════════════════════════════════════════════════════════════════════════
   SAFE — debug_codes.js  (read-only diagnostic for "access code invalid or already in use")
   Run from the repo root on the VM:   node tools/debug_codes.js [ONE-CODE-FROM-YOUR-CARDS]
   Checks:
     1. Is CLAIM_PEPPER loaded from server/.env? (shows a fingerprint, never the secret)
     2. Does the stored hash in the DB match the hashing logic for a sample code?
     3. Do the PM2 server and the seed script use the same .env and the same safe_data.db?
     4. What do the running server (localhost) and the public site actually answer?
   It never writes to the database and never uses up a code (the claim probe omits consent,
   so the server only says valid / invalid / used).
   ════════════════════════════════════════════════════════════════════════════ */
'use strict';
const fs = require('fs'), path = require('path'), crypto = require('crypto'), http = require('http'), https = require('https');
const { execSync } = require('child_process');

const REPO = path.resolve(__dirname, '..');
const CODE_ARG = (process.argv[2] || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const PUBLIC = process.env.SAFE_PUBLIC_URL || 'https://safe-system.site';
let problems = 0;
const ok   = m => console.log('  ✔ ' + m);
const bad  = m => { problems++; console.log('  ✘ ' + m); };
const info = m => console.log('  · ' + m);
const head = m => console.log('\n── ' + m + ' ' + '─'.repeat(Math.max(0, 70 - m.length)));
const fp   = v => v ? crypto.createHash('sha256').update(v).digest('hex').slice(0, 10) : '(none)';

let sqlite3, CODES;
try { sqlite3 = require('sqlite3'); } catch (e) { console.error('sqlite3 missing: run `npm install` in ' + REPO); process.exit(1); }
try { CODES = require('../server/access-codes'); } catch (e) { console.error('server/access-codes.js missing: this repo is NOT on the new code. Run `git pull` first.'); process.exit(1); }

// Read a .env file the same way dotenv does, and report formatting traps
function readEnv(file) {
  const out = { file, exists: fs.existsSync(file) };
  if (!out.exists) return out;
  const raw = fs.readFileSync(file, 'utf8');
  let parsed = {};
  try { parsed = require('dotenv').parse(raw); } catch (e) { out.parseError = e.message; }
  out.pepper = parsed.CLAIM_PEPPER || '';
  out.clientId = parsed.GOOGLE_CLIENT_ID || '';
  out.hd = parsed.GOOGLE_ALLOWED_HD || '';
  out.pepperLines = raw.split(/\n/).filter(l => /^\s*(export\s+)?CLAIM_PEPPER\s*=/.test(l));
  return out;
}
function reportEnv(e, label) {
  info(`${label}: ${e.file}`);
  if (!e.exists) return bad('file does not exist');
  if (e.parseError) bad('dotenv could not parse it: ' + e.parseError);
  if (e.pepperLines.length === 0) return bad('no CLAIM_PEPPER line');
  if (e.pepperLines.length > 1) bad(`CLAIM_PEPPER appears ${e.pepperLines.length} times (dotenv uses the LAST one)`);
  const line = e.pepperLines[e.pepperLines.length - 1];
  if (/\r$/.test(line)) info('line ends with \\r (Windows CRLF); dotenv strips it, OK');
  if (/^\s*export\s/.test(line)) info('line starts with "export"; dotenv accepts it');
  if (!e.pepper) return bad('CLAIM_PEPPER is empty');
  if (!/^[0-9a-f]{64}$/i.test(e.pepper)) bad(`CLAIM_PEPPER is not 64 hex chars (length ${e.pepper.length}); check for spaces/quotes`);
  else ok(`CLAIM_PEPPER loaded, length 64, fingerprint ${fp(e.pepper)}`);
  info(`GOOGLE_CLIENT_ID ${e.clientId ? 'set' : 'EMPTY'} · GOOGLE_ALLOWED_HD=${e.hd || '(EMPTY)'}`);
}

function openRO(file) {
  return new Promise((res, rej) => { const db = new sqlite3.Database(file, sqlite3.OPEN_READONLY, e => e ? rej(e) : res(db)); });
}
const all = (db, sql, p = []) => new Promise((res, rej) => db.all(sql, p, (e, r) => e ? rej(e) : res(r)));

function request(url, method, body) {
  return new Promise(resolve => {
    const lib = url.startsWith('https') ? https : http;
    const data = body ? JSON.stringify(body) : null;
    const req = lib.request(url, { method, timeout: 8000, headers: data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {} }, res => {
      let b = ''; res.on('data', d => b += d); res.on('end', () => resolve({ status: res.statusCode, body: b.slice(0, 300) }));
    });
    req.on('error', e => resolve({ status: 0, body: e.message }));
    req.on('timeout', () => { req.destroy(); resolve({ status: 0, body: 'timeout' }); });
    if (data) req.write(data); req.end();
  });
}

async function inspectDb(file, label, envs, code) {
  head(`DATABASE (${label})`);
  info(file);
  if (!fs.existsSync(file)) return bad('file does not exist');
  const st = fs.statSync(file);
  info(`size ${(st.size / 1048576).toFixed(1)} MB · modified ${st.mtime.toISOString()} · realpath ${fs.realpathSync(file)}`);
  const db = await openRO(file);
  try {
    const [c] = await all(db, `SELECT
      (SELECT COUNT(*) FROM settings WHERE key LIKE 'occupant_SAFE-2026-%') testers,
      (SELECT COUNT(*) FROM settings WHERE key LIKE 'claim_%') codes,
      (SELECT value FROM settings WHERE key='auth_mode') mode`);
    info(`testers=${c.testers} · claim_ rows=${c.codes} · auth_mode=${c.mode || '(unset → study)'}`);
    if (!c.codes) bad('no access codes stored in this DB, so every code is "invalid" here');
    const claims = new Map((await all(db, "SELECT key, value FROM settings WHERE key LIKE 'claim_%'")).map(r => [r.key, JSON.parse(r.value)]));
    const used = [...claims.values()].filter(v => v.used_at || v.used_by).length;
    info(`codes already used: ${used} of ${claims.size}`);

    // Sample code: the one you typed, else the first tester's stored reference code
    let sample = code, owner = null;
    const testers = (await all(db, "SELECT value FROM settings WHERE key LIKE 'occupant_SAFE-2026-%' ORDER BY key")).map(r => JSON.parse(r.value));
    if (sample) owner = testers.find(t => CODES.normCode(t.access_code) === sample);
    else if (testers[0] && testers[0].access_code) { owner = testers[0]; sample = CODES.normCode(owner.access_code); }
    if (!sample) { info('no sample code (pass one: node tools/debug_codes.js ABCD-EFGH)'); return; }
    info(`sample code: ${sample.slice(0, 4)}-${sample.slice(4)} ${owner ? `(card of ${owner.name}, ${owner.student_id})` : '(NOT printed for any tester in THIS DB → cards came from another DB or an older seed run)'}`);
    if (owner && owner.auth && owner.auth.claim_ref) info(`stored claim_ref for that tester: ${owner.auth.claim_ref.slice(0, 18)}…`);

    for (const e of envs) {
      if (!e.pepper) continue;
      const key = CODES.claimKeyOf(sample, e.pepper);
      const row = claims.get(key);
      const tag = `hash with pepper ${fp(e.pepper)} (${e.label})`;
      if (row) { (row.used_by ? bad : ok)(`${tag} → FOUND ${(row.used_at || row.used_by) ? 'but ALREADY CLAIMED (used_at ' + row.used_at + '): burned, re-issue a code' : 'and unused: this code is valid for this DB'}`); }
      else if (owner && owner.auth && owner.auth.claim_ref && owner.auth.claim_ref !== key) bad(`${tag} → NOT found; the stored hash was made with a DIFFERENT CLAIM_PEPPER`);
      else bad(`${tag} → NOT found in this DB`);
    }
  } finally { db.close(); }
}

(async () => {
  console.log(`SAFE access-code diagnostic · repo ${REPO} · node ${process.version} · ${new Date().toISOString()}`);

  head('1. CLAIM_PEPPER (what the seed script reads)');
  const seedEnv = Object.assign(readEnv(path.join(REPO, 'server', '.env')), { label: 'seed / this repo' });
  reportEnv(seedEnv, 'seed reads');
  if (process.env.CLAIM_PEPPER) info(`shell also exports CLAIM_PEPPER (fingerprint ${fp(process.env.CLAIM_PEPPER)}); dotenv does NOT override it, so scripts would use the shell value`);
  if (process.env.SAFE_DB) bad(`shell exports SAFE_DB=${process.env.SAFE_DB}; the seed script writes THERE, but the server ignores SAFE_DB`);

  head('2. PM2 server process (what the live server reads)');
  let procs = [];
  try { procs = JSON.parse(execSync('pm2 jlist', { stdio: ['ignore', 'pipe', 'ignore'] }).toString()); }
  catch (e) { bad('could not run `pm2 jlist` (run this as the same user that runs PM2)'); }
  const servers = [];
  for (const p of procs) {
    const env = p.pm2_env || {};
    const exec = env.pm_exec_path || '';
    info(`[${p.pm_id}] ${p.name} · ${env.status} · script ${exec} · cwd ${env.pm_cwd} · restarts ${env.restart_time} · started ${env.pm_uptime ? new Date(env.pm_uptime).toISOString() : '?'}`);
    if (/api\.js$/.test(exec)) servers.push(p);
    if (env.CLAIM_PEPPER) info(`   PM2 env passes CLAIM_PEPPER (fingerprint ${fp(env.CLAIM_PEPPER)}); it wins over server/.env`);
    if (env.SAFE_DB) info(`   PM2 env SAFE_DB=${env.SAFE_DB} (api.js ignores it)`);
  }
  const envs = [seedEnv];
  let serverDb = path.join(REPO, 'safe_data.db');
  if (!servers.length) bad('no PM2 process runs server/api.js');
  for (const s of servers) {
    const exec = s.pm2_env.pm_exec_path, sdir = path.dirname(exec);
    const sRepo = path.resolve(sdir, '..');
    serverDb = path.join(sRepo, 'safe_data.db');
    if (sRepo !== fs.realpathSync(REPO) && sRepo !== REPO) bad(`the server runs from ${sRepo}, NOT from this repo (${REPO}). Seed and server use different folders, .env files and databases.`);
    else ok('server runs from this same repo folder');
    const sEnv = Object.assign(readEnv(path.join(sdir, '.env')), { label: 'server' });
    const pmPepper = s.pm2_env.CLAIM_PEPPER;
    if (pmPepper) Object.assign(sEnv, { pepper: pmPepper });
    reportEnv(sEnv, 'server reads');
    if (sEnv.pepper && seedEnv.pepper && sEnv.pepper !== seedEnv.pepper) bad('server CLAIM_PEPPER ≠ seed CLAIM_PEPPER: codes hashed by the seed can never match');
    else if (sEnv.pepper && seedEnv.pepper) ok('server and seed use the same CLAIM_PEPPER');
    if (sEnv.file !== seedEnv.file) envs.push(sEnv);
    const startedAt = s.pm2_env.pm_uptime || 0;
    if (sEnv.exists && fs.statSync(sEnv.file).mtimeMs > startedAt) bad('server/.env was edited AFTER the server started; it is not loaded yet → `pm2 restart all --update-env`');
    const apiMtime = fs.statSync(exec).mtimeMs;
    if (apiMtime > startedAt) bad('server/api.js changed AFTER the server started (git pull without restart) → `pm2 restart all`');
  }

  head('3. Database paths');
  const seedDb = process.env.SAFE_DB || path.join(REPO, 'safe_data.db');
  info(`seed script writes : ${seedDb}`);
  info(`server reads       : ${serverDb}`);
  if (path.resolve(seedDb) !== path.resolve(serverDb)) bad('DIFFERENT database files: the cards were seeded into a DB the server never reads');
  else ok('same database file');
  try {
    const found = execSync(`find "${process.env.HOME || '/home'}" -maxdepth 4 -name safe_data.db -not -path "*/node_modules/*" 2>/dev/null`).toString().trim().split('\n').filter(Boolean);
    if (found.length > 1) bad(`${found.length} safe_data.db files exist: ${found.join(' | ')}`); else info('only one safe_data.db under $HOME');
  } catch (e) {}

  await inspectDb(serverDb, 'used by the server', envs, CODE_ARG);
  if (path.resolve(seedDb) !== path.resolve(serverDb)) await inspectDb(seedDb, 'written by the seed', envs, CODE_ARG);

  head('4. What the running servers answer');
  for (const base of ['http://127.0.0.1:8080', PUBLIC]) {
    const m = await request(base + '/api/pwa/auth/mode', 'GET');
    info(`${base}/api/pwa/auth/mode → ${m.status} ${m.body}`);
    if (m.status === 200 && /"codes":false/.test(m.body)) bad(`${base}: the server process has NO CLAIM_PEPPER loaded (claim would fail)`);
    if (m.status === 404) bad(`${base}: old api.js without /api/pwa/auth/* (git pull + pm2 restart needed)`);
    const sample = CODE_ARG;
    if (sample) {
      const r = await request(base + '/api/pwa/auth/claim', 'POST', { code: sample });   // no consent → nothing is used up
      const verdict = r.status === 400 && /consent_required/.test(r.body) ? 'VALID and unused on this server'
        : r.status === 404 ? 'NOT FOUND on this server' : r.status === 409 ? 'ALREADY USED on this server'
        : r.status === 503 ? 'server has no CLAIM_PEPPER' : 'unexpected';
      info(`claim probe ${base} → ${r.status} : ${verdict}`);
    }
  }
  const loc = await request('http://127.0.0.1:8080/api/pwa/auth/mode', 'GET'), pub = await request(PUBLIC + '/api/pwa/auth/mode', 'GET');
  if (loc.status === 200 && pub.status === 200 && loc.body !== pub.body)
    bad('localhost and the public site answer DIFFERENTLY: the domain is served by another server (e.g. a second cloudflared connector on another PC)');

  console.log(`\n${problems ? problems + ' problem(s) found (✘ lines above).' : 'No problems found.'}`);
})().catch(e => { console.error('diagnostic failed:', e); process.exit(2); });
