#!/usr/bin/env node
// SAFE — switch the occupant enrollment mode without the dashboard.
//   node server/set-auth-mode.js            → show the current mode
//   node server/set-auth-mode.js study      → access codes only; Google SSO refused (live survey, RDIC/IERC)
//   node server/set-auth-mode.js defense    → access codes + Google SSO (panel demo with researcher accounts)
//   node server/set-auth-mode.js production → Google SSO + officer-issued access codes
// Takes effect immediately (the server reads auth_mode on every request); no pm2 restart needed.
// The change is written to audit_log. Same as POST /api/admin/auth-mode (superadmin).
'use strict';
const path = require('path');
const sqlite3 = require('sqlite3');
const MODES = ['study', 'defense', 'production'];
const want = process.argv[2];
const db = new sqlite3.Database(process.env.SAFE_DB || path.join(__dirname, '..', 'safe_data.db'));
db.configure('busyTimeout', 8000);
const q = (fn, sql, p = []) => new Promise((ok, no) => db[fn](sql, p, function (e, r) { e ? no(e) : ok(r); }));
(async () => {
  try {
    const r = await q('all', "SELECT value FROM settings WHERE key='auth_mode'");
    const cur = MODES.includes(r[0]?.value) ? r[0].value : 'study';
    if (!want) { console.log(`auth_mode = ${cur}${r.length ? '' : ' (default)'}`); return; }
    if (!MODES.includes(want)) { console.error('Usage: node server/set-auth-mode.js [study|defense|production]'); process.exitCode = 1; return; }
    await q('run', "INSERT OR REPLACE INTO settings (key,value) VALUES ('auth_mode',?)", [want]);
    await q('run', 'CREATE TABLE IF NOT EXISTS audit_log (id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT, username TEXT, role TEXT, action TEXT, route TEXT, method TEXT, ip TEXT, detail TEXT)');
    await q('run', 'INSERT INTO audit_log (ts,username,role,action,route,method,ip,detail) VALUES (?,?,?,?,?,?,?,?)',
      [new Date().toISOString(), 'cli', 'superadmin', 'auth.mode', 'server/set-auth-mode.js', 'CLI', 'local', `${cur} -> ${want}`]);
    console.log(`auth_mode: ${cur} -> ${want}`);
  } catch (e) { console.error(e.message); process.exitCode = 1; } finally { db.close(); }
})();
