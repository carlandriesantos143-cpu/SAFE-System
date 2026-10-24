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
// tel: links keep digits, +, * and # only, so a stored number can never inject into the href
/**
 * @param {*} v
 * @returns {string} Digits, +, * and # only (safe in a tel: link).
 */
function telOf(v){ return String(v == null ? '' : v).replace(/[^0-9+*#]/g, ''); }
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
const FLOORS = ['ground','2nd','3rd','4th','5th'];
const FLOOR_LABELS = { ground:'Ground Floor','2nd':'2nd Floor','3rd':'3rd Floor','4th':'4th Floor','5th':'5th Floor' };
