/**
 * @file dashboard/js/pages/manage/manage-common.js
 * @description Manage: shared helpers (toast, busy buttons, escaping, tel links, floor labels, JSON fetch) and page state.
 * Classic script (not an ES module): top-level functions stay global because inline onclick handlers call them.
 * Load order: js/shared/page-auth.js → manage-common → manage-building → manage-floorplans → manage-occupants →
 * manage-passcodes → manage-unaccounted → manage-headcount → manage-export → manage-add-occupant → manage-tabs → manage-init.
 */
if (!window.lucide) window.lucide = { createIcons(){} };   // icon file unavailable → never break a handler

// ── Toast ────────────────────────────────────────────────────
/**
 * @param {string} msg
 * @param {boolean} [ok=true] false = error styling.
 */
function showToast(msg, ok=true) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.style.background = ok ? '#0F172A' : '#DC2626';
  t.className = 'toast show';
  setTimeout(() => t.className = 'toast', 3000);
}

// ── Button feedback: spin/disable while a request runs; blocks double-clicks ──
/**
 * Runs a task with the button disabled and spinning (blocks double clicks).
 * @param {HTMLElement} btn
 * @param {function(): Promise<boolean|void>} task Return false for failure.
 * @returns {Promise<boolean>} false when already busy or the task failed.
 */
async function withBusy(btn, task) {
  if (btn && btn.dataset.busy === '1') return false;
  if (btn) { btn.dataset.busy = '1'; btn.classList.add('is-busy'); btn.disabled = true; btn.setAttribute('aria-busy', 'true'); }
  const t0 = Date.now(); let ok = false;
  try { ok = (await task()) !== false; } catch (e) { console.warn('[manage]', e); ok = false; }
  const wait = Math.max(0, 450 - (Date.now() - t0));            // keep the spin visible long enough to notice
  if (btn) await new Promise(r => setTimeout(r, wait));
  if (btn) { btn.dataset.busy = ''; btn.classList.remove('is-busy'); btn.disabled = false; btn.removeAttribute('aria-busy'); }
  return ok;
}
/**
 * @param {*} v
 * @returns {string} HTML-escaped text (safe in attributes).
 */
function escAttr(v){ return String(v == null ? '' : v).replace(/[&<>"']/g, m => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[m])); }
// tel: links keep digits, * and # (plus a leading +) only, so a stored number can never inject into the href.
// Same rule as telOf() in safe-alert/js/pages/emergency.js.
/**
 * @param {*} v
 * @returns {string} Dial string: digits, * and #, with a leading + kept; '' when there are no digits.
 */
function telOf(v){
  const s = String(v == null ? '' : v).trim();
  const dial = s.replace(/[^0-9*#]/g, '');
  return /\d/.test(dial) ? (s.startsWith('+') ? '+' : '') + dial : '';
}
/**
 * @param {*} v
 * @returns {string} "tel:..." with # percent-encoded (a bare # would start a URL fragment), or '' when nothing to dial.
 */
function telHref(v){ const t = telOf(v); return t ? 'tel:' + t.replace(/#/g, '%23') : ''; }
// "2nd Floor" stays as is; a bare "2" becomes "Floor 2"
/**
 * @param {*} f
 * @returns {string} "2nd Floor" kept as is; "2" → "Floor 2"; empty → "Floor ?".
 */
function floorLabel(f){ f = String(f == null ? '' : f).trim(); if (!f) return 'Floor ?'; return /floor/i.test(f) ? f : 'Floor ' + f; }
/**
 * @param {string} url
 * @returns {Promise<*|null>} Parsed JSON, or null on a network or HTTP error.
 */
async function getJSON(url) {                                     // null on network/HTTP error (401/403/500…)
  try { const r = await fetch(url); return r.ok ? await r.json() : null; } catch (e) { return null; }
}

// ── State ─────────────────────────────────────────────────────
let contacts = [];
let selectedIcon = 'phone';
let selectedType = 'national';
let editingId    = null;

const ICONS = ['alert-triangle','heart','flame','building-2','shield','phone','user','map-pin','activity','bell'];
/**
 * @param {*} ic
 * @returns {string} The icon name if it is in ICONS, else 'phone' (a stored value is never written into markup as-is).
 */
function safeIcon(ic){ return typeof ic === 'string' && ICONS.includes(ic) ? ic : 'phone'; }

// Emergency-contact number rule. MUST stay identical to CONTACT_NUMBER_RX in server/lib/sanitize.js
// (the server refuses anything else with 400). Checked after spaces, dots, dashes and brackets are dropped.
const CONTACT_NUMBER_MSG = 'Use a PH mobile number (09XXXXXXXXX), a landline such as (02) 8123-4567, or a hotline such as 911.';
const CONTACT_NUMBER_RX = [
  /^(?:0|\+?63)9\d{9}$/,       // PH mobile 09XXXXXXXXX / +639XXXXXXXXX
  /^(?:0|\+?63)[2-8]\d{8}$/,   // landline with area code, (02) 8XXX-XXXX
  /^[2-8]\d{6,7}$/,            // local landline, 8XXX-XXXX
  /^[1-9]\d{2,4}$/,            // hotline, 911 / 117 / 143 / 8888
  /^1800\d{7,9}$/,             // toll-free 1-800
  /^\*\d{2,6}#?$/,             // network short code *XXX#
];
/**
 * @param {*} v
 * @returns {boolean} true when the server will accept this emergency-contact number.
 */
function contactNumberOk(v){
  if (typeof v !== 'string' && typeof v !== 'number') return false;
  const shown = String(v).replace(/\s+/g, ' ').trim();
  if (shown.length < 3 || shown.length > 20 || !/^\+?[0-9 ().*#-]+$/.test(shown)) return false;
  const core = shown.replace(/[ ().-]/g, '');
  return CONTACT_NUMBER_RX.some(rx => rx.test(core));
}
const FLOORS = ['ground','2nd','3rd','4th','5th'];
const FLOOR_LABELS = { ground:'Ground Floor','2nd':'2nd Floor','3rd':'3rd Floor','4th':'4th Floor','5th':'5th Floor' };

// ── Role (display only: the server enforces every permission) ──────────────
/** @returns {boolean} True when the signed-in admin is a Super Admin (sessionStorage safe_role). */
function isSuperAdmin() { try { return sessionStorage.getItem('safe_role') === 'superadmin'; } catch (e) { return false; } }

// ── Confirmation dialog (#bt-confirm, opened through window.safeModal) ─────
/**
 * Asks the admin to confirm an action in a styled dialog (replaces window.confirm on the Building tab).
 * Esc, the backdrop and Cancel all answer false. Focus starts on Cancel and returns to the opener.
 * @param {{title: string, body: string, confirm?: string, danger?: boolean}} o
 * @returns {Promise<boolean>}
 */
function confirmDialog(o) {
  const m = document.getElementById('bt-confirm');
  if (!m || !window.safeModal) return Promise.resolve(window.confirm(o.body));   // shell not loaded: plain fallback
  document.getElementById('bt-confirm-title').textContent = o.title;
  document.getElementById('bt-confirm-body').textContent  = o.body;
  const yes = document.getElementById('bt-confirm-yes');
  yes.textContent = o.confirm || 'Confirm';
  yes.className = 'btn ' + (o.danger === false ? 'btn-primary' : 'btn-danger');
  return new Promise(resolve => {
    let answer = false;
    const onClick = e => {
      const b = e.target.closest('[data-confirm]'); if (!b) return;
      answer = b.dataset.confirm === 'yes';
      safeModal.close(m);
    };
    const onClose = () => { m.removeEventListener('click', onClick); resolve(answer); };
    m.addEventListener('click', onClick);
    m.addEventListener('sx-close', onClose, { once: true });
    safeModal.open(m, 'bt-confirm-no');
  });
}

// ── Unsaved changes on the Building tab (building form, staged hotlines) ───
/** Sections that currently hold unsaved edits, e.g. { building: true, hotlines: false }. */
const unsaved = {};
/**
 * @param {string} section
 * @param {boolean} dirty
 */
function setUnsaved(section, dirty) { unsaved[section] = !!dirty; }
window.addEventListener('beforeunload', e => {
  if (Object.values(unsaved).some(Boolean)) { e.preventDefault(); e.returnValue = ''; }
});
