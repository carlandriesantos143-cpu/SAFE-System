#!/usr/bin/env node
/* ════════════════════════════════════════════════════════════════════════════
   SAFE — seed_occupants.js
   Pre-provisions 100 demo occupants for the live survey (RDIC/IERC Option A: no real PII)
   and issues ONE single-use Visitor Access Code per account.

   Generated accounts (n = 1 … 100):
     Alias       Tester 01 … Tester 100            (display name, read-only on the phone)
     ID          01260000001 … 01260000100          → key occupant_01260000XXX (11-digit OLFU numeric format)
     Contact     09000000001 … 09000000100          (11-digit numeric format)
     Role/Dept   placeholder (Student / CCS); the respondent picks role, department and floor when enrolling
     Access code XXXX-XXXX, cryptographically random, no look-alike characters (0/O, 1/I/L, U)

   Sign-in is checked ONLY against the HMAC of each code (keyed with CLAIM_PEPPER from server/.env),
   stored as claim_<hmac> and linked from the occupant (auth.claim_ref). A retrievable copy of each code is
   kept ONLY in sealed form (AES-256-GCM, key derived from CLAIM_PEPPER) on its claim record, so staff can
   reprint it or show it in Manage → View Passcode; the database file alone never reveals a code.
   The plaintext codes are written only to:
     visitor_cards.csv    (Card #, Alias, ID, Floor, Access Code)  → mail merge / spreadsheet
     visitor_cards.html   print-ready cut-out cards with a scannable QR code, grouped by floor
   Both files are git-ignored. Print, hand the cards out per floor, then delete both files.
   Do NOT keep any list that links a respondent's name to a card number.

   Each card's QR code opens  <SAFE_REGISTER_URL>?code=XXXX-XXXX  so SAFE Alert opens with the code filled in.
   The QR codes are drawn locally (dashboard/vendor/qrcode-generator.js); no internet is needed.

   Usage (from C:\SAFE):
     node tools/seed_occupants.js              → (re)create the 100 accounts + NEW codes (old cards stop working)
     node tools/seed_occupants.js --cards      → reprint the cards (with QR) for the CURRENT codes; changes nothing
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
const qrcode = require('../dashboard/vendor/qrcode-generator.js');   // MIT, vendored, works offline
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

const TOTAL             = 100;
const ID_PREFIX         = '01260000';
const LEGACY_ID_PREFIX  = 'SAFE-2026-';
const KEY_PREFIX        = `occupant_${ID_PREFIX}`;
const LEGACY_KEY_PREFIX = `occupant_${LEGACY_ID_PREFIX}`;
const FLOORS            = TAX.FLOORS;
const pad = (n, w) => String(n).padStart(w, '0');

function makeOccupant(n, claimRef) {           // n = 1 … 100
  return {
    name:           `Tester ${pad(n, 2)}`,
    student_id:     `${ID_PREFIX}${pad(n, 3)}`,
    contact_number: `0900000${pad(n, 4)}`,
    role:           TAX.ROLES.Student,
    department:     TAX.DEPTS.CCS,
    floor:          FLOORS[Math.floor((n - 1) / (TOTAL / FLOORS.length))] || '2nd Floor',
    building:       'Saint Benedict Hall',
    consent:        false,                     // recorded when the respondent enrolls with the card
    consent_ts:     null,
    seed:           true,
    auth:           { method: 'code', claim_ref: claimRef },
  };
}

const esc = v => String(v).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const cardUrl = code => `${REGISTER_URL}?code=${encodeURIComponent(code)}`;
function qrSvg(text) {
  const q = qrcode(0, 'M');                    // error correction M: survives a fold or a smudge
  q.addData(text); q.make();
  return q.createSvgTag({ cellSize: 4, margin: 2, scalable: true });
}
// Print-ready sheet: grouped by floor (Ground → 5th), each floor starts on a new page,
// 10 cards per page (2 columns x 5 rows) with dashed cut lines; fits Letter and A4.
function cardsHtml(cards) {
  const card = c => `
    <div class="card">
      <div class="info">
        <div class="top"><span class="brand">SAFE ALERT · ACCESS CARD</span><span class="num">Card ${pad(c.card, 3)}</span></div>
        <div class="who">${esc(c.alias)}</div>
        <div class="meta"><span class="mono">${esc(c.id)}</span> · ${esc(c.role)} · ${esc(c.floor)}</div>
        <div class="lbl">Single-use access code</div>
        <div class="code">${esc(c.code)}</div>
      </div>
      <div class="qr" aria-label="QR code for ${esc(c.code)}">${qrSvg(cardUrl(c.code))}</div>
      <div class="how">Point your phone camera at the QR code to sign in instantly, or enter code manually
        (SAFE Alert → <b>Use Visitor Access Code</b>). Works on one phone only. Do not write your name on this card.</div>
    </div>`;
  const byFloor = FLOORS.map(f => ({ floor: f, list: cards.filter(c => c.floor === f).sort((a, b) => a.card - b.card) }))
                        .filter(g => g.list.length);
  const other = cards.filter(c => !FLOORS.includes(c.floor));
  if (other.length) byFloor.push({ floor: 'Other', list: other });
  const pages = [];
  for (const g of byFloor) for (let i = 0; i < g.list.length; i += 10) {
    const chunk = g.list.slice(i, i + 10);
    pages.push(`<section class="sheet"><div class="floor">${esc(g.floor)} · cards ${pad(chunk[0].card, 3)}–${pad(chunk[chunk.length - 1].card, 3)}` +
      ` <span>(${g.list.length} for this floor${g.list.length > 10 ? `, page ${Math.floor(i / 10) + 1} of ${Math.ceil(g.list.length / 10)}` : ''})</span></div>` +
      `<div class="grid">${chunk.map(card).join('')}</div></section>`);
  }
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>SAFE Access Cards</title>
<style>
/* Letter or A4, 10 mm margins: floor label + 2 columns x 5 rows of 49 mm cards per sheet */
@page{margin:10mm}
*{box-sizing:border-box}
body{margin:0;font-family:Arial,Helvetica,sans-serif;color:#0F172A;-webkit-print-color-adjust:exact;print-color-adjust:exact}
.bar{padding:12px 16px;margin-bottom:12px;background:#F1F5F9;border:1px solid #E2E8F0;border-radius:8px;font-size:12px;line-height:1.5}
@media print{.bar{display:none}}
.sheet{break-after:page;page-break-after:always}
.sheet:last-child{break-after:auto;page-break-after:auto}
.floor{height:6mm;font-size:9pt;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:#334155}
.floor span{font-weight:400;text-transform:none;letter-spacing:0;color:#64748B}
.grid{display:grid;grid-template-columns:1fr 1fr;border-top:1px dashed #64748B;border-left:1px dashed #64748B}
.card{height:49mm;padding:3.5mm 4mm;border-right:1px dashed #64748B;border-bottom:1px dashed #64748B;
  display:grid;grid-template-columns:1fr 24mm;grid-template-rows:1fr auto;column-gap:3mm;break-inside:avoid;page-break-inside:avoid}
.info{min-width:0;display:flex;flex-direction:column}
.top{display:flex;justify-content:space-between;gap:2mm;font-size:7pt;font-weight:700;letter-spacing:.06em;color:#475569}
.num{font-family:'Courier New',monospace;letter-spacing:0}
.who{margin-top:1.5mm;font-size:12pt;font-weight:700}
.meta{font-size:8.5pt;color:#334155}
.mono{font-family:'Courier New',monospace}
.lbl{margin-top:1.5mm;font-size:6.5pt;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:#64748B}
.code{font-family:'Courier New',Consolas,monospace;font-size:20pt;font-weight:700;letter-spacing:.08em;line-height:1.1}
.qr{width:24mm;height:24mm;align-self:start}
.qr svg{display:block;width:100%;height:100%}
.how{grid-column:1 / -1;margin-top:1mm;font-size:7pt;line-height:1.3;color:#334155}
</style></head><body>
<div class="bar"><b>${cards.length} single-use cards, grouped by floor (each floor starts on a new page).</b> Print (Ctrl+P), cut along the
dashed lines, and hand each floor's batch out in random order. The QR code opens SAFE Alert with the code filled in.
Do not record which respondent received which card. Delete this file after printing.</div>
${pages.join('\n')}
</body></html>`;
}
function writeCardFiles(cards) {
  fs.writeFileSync(CSV_PATH, '\uFEFF' + ['Card #,Alias,ID,Floor,Access Code',
    ...cards.map(c => `${c.card},${c.alias},${c.id},${c.floor},${c.code}`)].join('\r\n') + '\r\n');
  fs.writeFileSync(HTML_PATH, cardsHtml(cards));
}

const db = new sqlite3.Database(DB_PATH, sqlite3.OPEN_READWRITE | sqlite3.OPEN_CREATE, err => {
  if (err) { console.error(`Cannot open ${DB_PATH}: ${err.message}`); process.exit(1); }
});
db.configure('busyTimeout', 8000);            // the API server may be running — wait for its writes
const run = (sql, p = []) => new Promise((ok, no) => db.run(sql, p, function (e) { e ? no(e) : ok(this); }));
const all = (sql, p = []) => new Promise((ok, no) => db.all(sql, p, (e, r) => e ? no(e) : ok(r)));

// Remove everything that belongs to the demo IDs (both new 01260000* and legacy SAFE-2026-*): occupant, headcount, device links, access codes
async function wipeDemo() {
  const occ = await all('SELECT key FROM settings WHERE key LIKE ? OR key LIKE ?', [`${KEY_PREFIX}%`, `${LEGACY_KEY_PREFIX}%`]);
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
    const oid = String((v && v.occupant_id) || '');
    if (oid.startsWith(ID_PREFIX) || oid.startsWith(LEGACY_ID_PREFIX)) {
      await run('DELETE FROM settings WHERE key = ?', [c.key]);
      codes++;
    }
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
      console.log(`Removed ${n.occupants} demo occupant(s) and ${n.codes} access code(s) (IDs ${ID_PREFIX}* / ${LEGACY_ID_PREFIX}*).`);
      return;
    }

    if (!PEPPER) { console.error('CLAIM_PEPPER is missing in server/.env — cannot issue access codes.'); process.exitCode = 1; return; }

    if (has('--cards')) {
      // Reprint the CURRENT codes (QR cards by floor) without issuing new ones. Enrolled cards are skipped.
      const occ = await all('SELECT value FROM settings WHERE key LIKE ?', [`${KEY_PREFIX}%`]);
      const bound = new Set((await all("SELECT value FROM settings WHERE key LIKE 'devtoken_%'")).map(r => String(r.value)));
      const cards = [], skipped = [], missing = [];
      for (const r of occ) {
        let p; try { p = JSON.parse(r.value); } catch (e) { continue; }
        const n = parseInt(String(p.student_id).slice(ID_PREFIX.length), 10);
        const ck = p.auth && p.auth.claim_ref;
        const rows = ck ? await all('SELECT value FROM settings WHERE key = ?', [ck]) : [];
        let claim = null; try { claim = rows.length ? JSON.parse(rows[0].value) : null; } catch (e) {}
        if (!claim) { missing.push(p.student_id); continue; }
        if (claim.used_at || claim.used_by || bound.has(String(p.student_id))) { skipped.push(p.student_id); continue; }   // burned voucher: never reprinted
        // sealed copy (current), or the plaintext an older seed run left on the record (verified against the HMAC)
        let code = CODES.openCode(claim.code_enc, PEPPER);
        if (!code && p.access_code && CODES.claimKeyOf(p.access_code, PEPPER) === ck) code = p.access_code;
        if (!code) { missing.push(p.student_id); continue; }
        cards.push({ card: n, code, alias: p.name, id: p.student_id, role: p.role, floor: p.floor });
      }
      cards.sort((a, b) => a.card - b.card);
      if (!cards.length) { console.log('No unclaimed demo cards with a retrievable code. Run without --cards to issue new codes.'); return; }
      writeCardFiles(cards);
      console.log(`Reprinted ${cards.length} card(s) with QR codes for the CURRENT codes (no code changed).`);
      if (skipped.length) console.log(`  skipped ${skipped.length} already enrolled: ${skipped.join(', ')}`);
      if (missing.length) console.log(`  ${missing.length} without a retrievable code (re-issue them in Manage): ${missing.join(', ')}`);
      console.log(`  cards: ${CSV_PATH}\n         ${HTML_PATH}  (open in a browser → Print)`);
      return;
    }

    const cards = Array.from({ length: TOTAL }, (_, i) => {
      const code = CODES.newAccessCode();
      return { card: i + 1, code, claimRef: CODES.claimKeyOf(code, PEPPER) };
    });
    if (new Set(cards.map(c => c.claimRef)).size !== cards.length) throw new Error('code collision, run again');
    const people = cards.map(c => makeOccupant(c.card, c.claimRef));
    cards.forEach((c, i) => Object.assign(c, { alias: people[i].name, id: people[i].student_id, role: people[i].role, floor: people[i].floor }));

    if (has('--dry-run')) {
      console.table([...people.slice(0, 3), ...people.slice(-2)].map(p =>
        ({ alias: p.name, id: p.student_id, contact: p.contact_number, floor: p.floor })));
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
        used_by: null, used_at: null, code_enc: CODES.sealCode(c.code, PEPPER) })]);   // sealed copy for reprint / View Passcode
    }
    await run('COMMIT');

    writeCardFiles(cards);

    const [{ n }] = await all("SELECT COUNT(*) AS n FROM settings WHERE key LIKE 'occupant_%'");
    if (old.occupants) console.log(`Replaced ${old.occupants} previous demo account(s); ${old.codes} old code(s) revoked.`);
    console.log(`Seeded ${people.length} demo accounts (Tester 01 … Tester ${TOTAL}, IDs ${ID_PREFIX}001 … ${ID_PREFIX}${pad(TOTAL, 3)}) into ${DB_PATH}`);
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