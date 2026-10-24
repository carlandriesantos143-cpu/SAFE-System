/**
 * @file services/occupant.service.js
 * @description Occupant records: profile field validation, visitor IDs, what a phone may see about itself,
 *              access-code voucher state, legacy-code sealing and the building name.
 *
 * Occupant records are settings rows `occupant_<ID>`; access-code claims are rows `claim_<hmac>`
 * (see access-codes.js). Allowed roles, departments and floors come from occupant-taxonomy.js.
 */
const TAX   = require('../occupant-taxonomy');
const CODES = require('../access-codes');
const { dbAll } = require('../config/db');
const { CLAIM_PEPPER } = require('../config/env');
const { writeAudit } = require('./audit.service');
const { getJsonSetting, putJsonSetting } = require('./settings.service');
const { clipTxt, normPhMobile, PH_MOBILE_MSG } = require('../lib/sanitize');
// ── Legacy plaintext access codes → sealed copies (runs on every boot, idempotent) ──
// Older seed_occupants.js runs kept each demo card's code in plaintext on the occupant record. Each one is
// verified against its HMAC claim key, sealed (AES-256-GCM) onto that claim, and only then removed from the
// record. A copy that does not match a claim under the current CLAIM_PEPPER is left as it is.
// Sign-in is unchanged, so printed cards keep working.
/**
 * Moves legacy plaintext access codes on occupant records into sealed (AES-256-GCM) copies on their claims.
 * Runs at every boot and is idempotent. Codes that do not match a claim under the current pepper are left alone.
 * @returns {Promise<void>} Never throws; problems are logged.
 */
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

// Building name from Manage → Building Information (settings.building_info.name). Loaded at boot and
// refreshed whenever an officer saves the building, so new records carry the current name.
const BUILDING_DEFAULT = 'Saint Benedict Hall';
let BUILDING_NAME = BUILDING_DEFAULT;

/**
 * Reloads the building name from Manage → Building Information (settings.building_info.name).
 * Called at boot and after POST /api/manage/building.
 * @returns {Promise<void>} Falls back to 'Saint Benedict Hall' on any error.
 */
async function loadBuildingName() {
  try {
    const r = await dbAll("SELECT value FROM settings WHERE key='building_info'");
    const n = r[0]?.value ? clipTxt(JSON.parse(r[0].value).name, 80) : '';
    BUILDING_NAME = n || BUILDING_DEFAULT;
  } catch { BUILDING_NAME = BUILDING_DEFAULT; }
}

// Non-identity fields an occupant may set. Name, ID and auth stay server-owned.
/**
 * Validates and normalizes the editable profile fields (role, department, floor, contact number).
 * @param {object} raw  Fields sent by the client.
 * @param {object} [cur] Current record; used for any field the client did not send.
 * @param {{allowContact?: boolean}} [opts] allowContact=false drops the phone number (access-code path).
 * @returns {{role: string, department: string, floor: string, building: string, contact_number?: string}|{error: string}}
 */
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

/**
 * Next free visitor pass ID for the current year: VIS-2026-001, VIS-2026-002, ...
 * @returns {Promise<string>}
 */
async function nextVisitorId() {
  const prefix = `VIS-${new Date().getFullYear()}-`;
  const rows = await dbAll('SELECT key FROM settings WHERE key LIKE ?', [`occupant_${prefix}%`]);
  let n = rows.reduce((mx, r) => Math.max(mx, parseInt(r.key.slice(('occupant_' + prefix).length), 10) || 0), 0);
  let id;
  do { n++; id = prefix + String(n).padStart(3, '0'); } while (await getJsonSetting(`occupant_${id}`));
  return id;
}

/**
 * How an occupant signs in.
 * @param {object} o Occupant record.
 * @returns {'google'|'code'|'legacy'}
 */
const authMethodOf = o => (o && o.auth && o.auth.method) || (o && o.seed ? 'code' : 'legacy');

/**
 * What the occupant's own phone may see about itself (no internal auth references).
 * The contact number is hidden for access-code accounts.
 * @param {object} o Occupant record.
 * @returns {object}
 */
function selfProfile(o) {
  const m = authMethodOf(o);
  return { name: o.name, student_id: o.student_id, role: o.role, department: o.department, floor: o.floor,
           building: o.building, contact_number: m === 'code' ? undefined : o.contact_number, auth_method: m,
           account_type: m === 'google' ? ((o.auth && o.auth.account_type) || undefined) : undefined };   // 'student' | 'employee'
}
// An access code is a ONE-TIME activation voucher. Once any phone has claimed it (used_at is stamped on the
// first successful claim and never cleared), it stays burned: logout, an offline logout or a lost phone never
// revive it. A new phone needs a new code (Manage → Occupants Registry → Re-issue code).
/**
 * True when an access-code voucher was already claimed by any phone (it stays burned for good).
 * @param {object|null} c Claim record.
 * @returns {boolean}
 */
const claimUsed = c => !!(c && (c.used_at || c.used_by));
const CODE_USED_MSG = 'This access code has already been claimed and is no longer valid.';

module.exports = {
  sealLegacyCodes, BUILDING_DEFAULT, loadBuildingName, occupantFields, nextVisitorId,
  authMethodOf, selfProfile, claimUsed, CODE_USED_MSG,
};
