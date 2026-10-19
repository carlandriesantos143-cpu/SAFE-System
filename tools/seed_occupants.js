#!/usr/bin/env node
/* ════════════════════════════════════════════════════════════════════════════
   SAFE — seed_occupants.js
   Pre-provisions 100 demo occupants for the live survey (RDIC/IERC Option A: no real PII)
   and issues ONE single-use Visitor Access Code per account.

   Generated accounts (n = 1 … 100):
     Alias       Tester 01 … Tester 100            (display name, read-only on the phone)
     ID          SAFE-2026-001 … SAFE-2026-100      → key occupant_SAFE-2026-XXX
     Contact     0900-000-0001 … (dummy; the code path never asks for a phone number)
     Role/Dept   placeholder (Student / CCS); the respondent picks role, department and floor when enrolling
     Access code XXXX-XXXX, cryptographically random, no look-alike characters (0/O, 1/I/L, U)

   Sign-in is checked ONLY against the HMAC of each code (keyed with CLAIM_PEPPER from server/.env),
   stored as claim_<hmac> and linked from the occupant (auth.claim_ref). For the research team's
   reference, demo records also keep the plaintext as `access_code`; the server strips that field from
   every API response, so it is visible only to someone who opens safe_data.db directly.
   The plaintext codes are also written to:
     visitor_cards.csv    (Card #, Alias, Access Code)  → mail merge / spreadsheet
     visitor_cards.html   print-ready sheet of cut-out cards
   Both files are git-ignored. Print, hand the cards out in random order, then delete both files.
   Do NOT keep any list that links a respondent's name to a card number.

   Usage (from C:\SAFE):
     node tools/seed_occupants.js              → (re)create the 100 accounts + NEW codes (old cards stop working)
     node tools/seed_occupants.js --dry-run    → print what would be created, write nothing
     node tools/seed_occupants.js --remove     → delete the demo accounts, their codes, device links and headcount
   CLAIM_PEPPER must be the same on the PC and the VM, or the printed codes will not match.
   ════════════════════════════════════════════════════════════════════════════ */
'use strict';
const path = require('path');
const REPO = path.resolve(__dirname, '..');
const fs   = require('fs');
try { require('dotenv').config({ path: path.join(REPO, 'server', '.env') }); } catch (e) {}
const CODES = require('../server/access-codes');
const TAX   = require('../server/occupant-taxonomy');
let sqlite3;
try { sqlite3 = require('sqlite3'); }
catch (e) { console.error('sqlite3 is not installed. Run: npm install'); process.exit(1); }

const DB_PATH  = process.env.SAFE_DB || path.join(REPO, 'safe_data.db');
const CSV_PATH  = path.join(REPO, 'visitor_cards.csv');
const HTML_PATH = path.join(REPO, 'visitor_cards.html');
const PEPPER   = process.env.CLAIM_PEPPER || '';
const REGISTER_URL = process.env.SAFE_REGISTER_URL || 'https://safe-system.site/safe-alert/register.html';
const args = process.argv.slice(2);
const has = f => args.includes(f);

const TOTAL      = 100;
const ID_PREFIX  = 'SAFE-2026-';
const KEY_PREFIX = `occupant_${ID_PREFIX}`;
const FLOORS     = TAX.FLOORS;
const pad = (n, w) => String(n).padStart(w, '0');

function makeOccupant(n, claimRef, code) {     // n = 1 … 100
  return {
    name:           `Tester ${pad(n, 2)}`,
    student_id:     `${ID_PREFIX}${pad(n, 3)}`,
    contact_number: `0900-000-${pad(n, 4)}`,
    role:           TAX.ROLES.Student,
    department:     TAX.DEPTS.CCS,
    floor:          FLOORS[Math.floor((n - 1) / (TOTAL / FLOORS.length))] || '2nd Floor',
    building:       'Saint Benedict Hall',
    consent:        false,                     // recorded when the respondent enrolls with the card
    consent_ts:     null,
    seed:           true,
    auth:           { method: 'code', claim_ref: claimRef },
    access_code:    code,                      // admin reference only; never returned by the API
  };
}

const esc = v => String(v).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
function cardsHtml(cards) {
  const card = c => `
  <div class="card">
    <div class="top"><span class="brand">SAFE ALERT · VISITOR ACCESS</span><span class="num">Card ${pad(c.card, 3)}</span></div>
    <div class="who">${esc(c.alias)} <span class="id">(${esc(c.id)})</span></div>
    <div class="meta">${esc(c.role)} - ${esc(c.floor)}</div>
    <div class="lbl">Single-use access code</div>
    <div class="code">${esc(c.code)}</div>
    <div class="how">Open <b>${esc(REGISTER_URL)}</b>, click <b>‘Use Visitor Access Code’</b>, and enter this code.
      Works on one phone only. Do not write your name on this card.</div>
  </div>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>SAFE Visitor Access Cards</title>
<style>
/* Prints on Letter or A4: 2 columns x 5 rows = 10 cards per sheet, dashed cut lines */
@page{margin:10mm}
*{box-sizing:border-box}
body{margin:0;font-family:Arial,Helvetica,sans-serif;color:#0F172A;-webkit-print-color-adjust:exact;print-color-adjust:exact}
.bar{padding:12px 16px;margin-bottom:12px;background:#F1F5F9;border:1px solid #E2E8F0;border-radius:8px;font-size:12px;line-height:1.5}
@media print{.bar{display:none}}
.grid{display:grid;grid-template-columns:1fr 1fr;border-top:1px dashed #64748B;border-left:1px dashed #64748B}
.card{height:51mm;padding:4mm 5mm;border-right:1px dashed #64748B;border-bottom:1px dashed #64748B;
  display:flex;flex-direction:column;break-inside:avoid;page-break-inside:avoid}
.top{display:flex;justify-content:space-between;font-size:8pt;font-weight:700;letter-spacing:.08em;color:#475569}
.num{font-family:'Courier New',monospace;letter-spacing:0}
.who{margin-top:2mm;font-size:12pt;font-weight:700}
.id{font-weight:400;color:#475569;font-family:'Courier New',monospace;font-size:10pt}
.meta{font-size:9.5pt;color:#334155}
.lbl{margin-top:2mm;font-size:7pt;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:#64748B}
.code{font-family:'Courier New',Consolas,monospace;font-size:24pt;font-weight:700;letter-spacing:.1em;line-height:1.1}
.how{margin-top:auto;font-size:7.5pt;line-height:1.35;color:#334155;word-break:break-word}
.grid .card:nth-child(10n){break-after:page;page-break-after:always}
</style></head><body>
<div class="bar"><b>${cards.length} single-use cards.</b> Print (Ctrl+P), cut along the dashed lines, and hand them out in random order.
Do not record which respondent received which card. Delete this file after printing.</div>
<div class="grid">${cards.map(card).join('')}
</div></body></html>`;
}

const db = new sqlite3.Database(DB_PATH, sqlite3.OPEN_READWRITE | sqlite3.OPEN_CREATE, err => {
  if (err) { console.error(`Cannot open ${DB_PATH}: ${err.message}`); process.exit(1); }
});
db.configure('busyTimeout', 8000);            // the API server may be running — wait for its writes
const run = (sql, p = []) => new Promise((ok, no) => db.run(sql, p, function (e) { e ? no(e) : ok(this); }));
const all = (sql, p = []) => new Promise((ok, no) => db.all(sql, p, (e, r) => e ? no(e) : ok(r)));

// Remove everything that belongs to the demo IDs: occupant, headcount, device links, access codes
async function wipeDemo() {
  const occ = await all('SELECT key FROM settings WHERE key LIKE ?', [`${KEY_PREFIX}%`]);
  const claims = await all("SELECT key, value FROM settings WHERE key LIKE 'claim_%'");
  let codes = 0;
  for (const r of occ) {
    const id = r.key.slice('occupant_'.length);
    await run('DELETE FROM settings WHERE key = ?', [r.key]);
    await run('DELETE FROM settings WHERE key = ?', [`headcount_${id}`]);
    await run("DELETE FROM settings WHERE key LIKE 'devtoken_%' AND value = ?", [id]);
  }
  for (const c of claims) {
    let v = null; try { v = JSON.parse(c.value); } catch (e) {}
    if (v && String(v.occupant_id || '').startsWith(ID_PREFIX)) { await run('DELETE FROM settings WHERE key = ?', [c.key]); codes++; }
  }
  return { occupants: occ.length, codes };
}

(async () => {
  try {
    await run('CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT)');

    if (has('--remove')) {
      await run('BEGIN');
      const n = await wipeDemo();
      await run('COMMIT');
      console.log(`Removed ${n.occupants} demo occupant(s) and ${n.codes} access code(s) (IDs ${ID_PREFIX}*).`);
      return;
    }

    if (!PEPPER) { console.error('CLAIM_PEPPER is missing in server/.env — cannot issue access codes.'); process.exitCode = 1; return; }

    const cards = Array.from({ length: TOTAL }, (_, i) => {
      const code = CODES.newAccessCode();
      return { card: i + 1, code, claimRef: CODES.claimKeyOf(code, PEPPER) };
    });
    if (new Set(cards.map(c => c.claimRef)).size !== cards.length) throw new Error('code collision, run again');
    const people = cards.map(c => makeOccupant(c.card, c.claimRef, c.code));
    cards.forEach((c, i) => Object.assign(c, { alias: people[i].name, id: people[i].student_id, role: people[i].role, floor: people[i].floor }));

    if (has('--dry-run')) {
      console.table([...people.slice(0, 3), ...people.slice(-2)].map(p =>
        ({ alias: p.name, id: p.student_id, floor: p.floor })));
      console.log(`(dry run) would create ${people.length} demo accounts with single-use codes — nothing written.`);
      return;
    }

    await run('BEGIN');
    const old = await wipeDemo();                 // re-seed = fresh codes; previously printed cards stop working
    for (let i = 0; i < people.length; i++) {
      const p = people[i], c = cards[i];
      await run('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)', [`occupant_${p.student_id}`, JSON.stringify(p)]);
      await run('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)', [c.claimRef, JSON.stringify({
        occupant_id: p.student_id, alias: p.name, issued_by: 'seed_occupants.js', issued_at: new Date().toISOString(),
        used_by: null, used_at: null })]);
    }
    await run('COMMIT');

    fs.writeFileSync(CSV_PATH, '\uFEFF' + ['Card #,Alias,Access Code', ...cards.map(c => `${c.card},${c.alias},${c.code}`)].join('\r\n') + '\r\n');
    fs.writeFileSync(HTML_PATH, cardsHtml(cards));

    const [{ n }] = await all("SELECT COUNT(*) AS n FROM settings WHERE key LIKE 'occupant_%'");
    if (old.occupants) console.log(`Replaced ${old.occupants} previous demo account(s); ${old.codes} old code(s) revoked.`);
    console.log(`Seeded ${people.length} demo accounts (Tester 01 … Tester ${TOTAL}) with single-use access codes into ${DB_PATH}`);
    console.log(`  cards: ${CSV_PATH}`);
    console.log(`         ${HTML_PATH}  (open in a browser → Print)`);
    console.log(`  total registered occupants now: ${n}`);
    console.log('Undo anytime with:  node tools/seed_occupants.js --remove');
  } catch (e) {
    try { await run('ROLLBACK'); } catch (_) {}
    console.error('Seeding failed:', e.message);
    process.exitCode = 1;
  } finally {
    db.close();
  }
})();
