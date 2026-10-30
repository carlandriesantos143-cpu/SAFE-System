/**
 * @file dashboard/js/pages/manage/manage-passcodes.js
 * @description Manage → Occupants: passcode column, the passcode window (view, copy, QR, re-issue), paging and removing an occupant.
 * Classic script (not an ES module): top-level functions stay global because inline onclick handlers call them.
 * Load order: js/shared/page-auth.js → manage-common → manage-building → manage-floorplans → manage-occupants →
 * manage-passcodes → manage-unaccounted → manage-headcount → manage-export → manage-add-occupant → manage-tabs → manage-init.
 */
// ── Passcode column ──
const ICON_KEY = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="7.5" cy="15.5" r="4.5"/><path d="m10.7 12.3 9.8-9.8"/><path d="m16 7 3 3"/><path d="m18.5 4.5 2 2"/></svg>';
/**
 * Passcode column for one occupant (View Passcode / Enrolled / Code used / Google sign-in).
 * @param {object} o
 * @returns {string} HTML.
 */
function codeCell(o) {
  const reissue = label => `<button type="button" class="occ-code" data-id="${escAttr(o._rawId)}" data-mode="reissue" aria-label="${label} for ${escAttr(o.name || o._rawId)}">${ICON_KEY}${label}</button>`;
  // Codes are single-use vouchers: once claimed they never work again, so a lost / new phone needs a re-issued code
  if (o.code_status === 'enrolled') return `<span class="occ-codecell"><span class="occ-enrolled" title="The access code was used: this occupant's phone is linked">Enrolled / Active</span>${o.auth_method === 'code' ? reissue('New Code') : ''}</span>`;
  if (o.code_status === 'used') return `<span class="occ-codecell"><span class="occ-used" title="The code was claimed once and is burned; no phone is linked now">Code used</span>${reissue('Issue New Code')}</span>`;
  if (o.code_status === 'unclaimed') return `<button type="button" class="occ-code" data-id="${escAttr(o._rawId)}" aria-label="View passcode for ${escAttr(o.name || o._rawId)}">${ICON_KEY}View Passcode</button>`;
  if (o.auth_method === 'google') return '<span class="occ-nocode">Google sign-in</span>';
  // No code_status at all = the API server is older than this page (it still runs pre-passcode code)
  if (o.code_status === undefined) { warnStaleServer(); return '<span class="occ-nocode" title="Restart the SAFE server (pm2 restart all) to load passcode status">Status unavailable</span>'; }
  return '<span class="occ-nocode">No code</span>';
}
let staleServerWarned = false;
/** Warns once when the server is too old to report code_status. */
function warnStaleServer() {
  if (staleServerWarned) return; staleServerWarned = true;
  console.warn('[SAFE] /api/pwa/occupants has no code_status: the server is running older code. Run: git pull && pm2 restart all');
  setTimeout(() => showToast('Passcode status unavailable: restart the SAFE server (pm2 restart all)', false), 300);
}

// ── Passcode modal (unclaimed accounts) ──
// GET  /api/manage/occupants/:id/code             (audited on the server; never cached)
// POST /api/manage/occupants/:id/regenerate-code  (old code revoked, audited)
let pcId = null, pcCode = null;
const PC = id => document.getElementById(id);
/**
 * @param {string} code
 * @returns {string} PWA sign-in link carrying the code (used for the QR).
 */
function pcRegisterUrl(code) { return `${location.origin}/safe-alert/register.html?code=${encodeURIComponent(code)}`; }
/**
 * @param {string} [text]
 * @param {"err"|"warn"|"ok"} [kind]
 */
function pcMsg(text, kind) { const m = PC('pc-msg'); m.textContent = text || ''; m.className = 'pc-msg ' + (kind || 'err'); m.hidden = !text; }
/**
 * Shows the code and its QR (or a placeholder).
 * @param {string|null} code
 */
function pcShowCode(code) {
  pcCode = code;
  PC('pc-code').textContent = code || '····-····';
  PC('pc-copy').disabled = !code;
  const box = PC('pc-qr');
  box.innerHTML = '';
  if (code && window.qrcode) {
    const q = window.qrcode(0, 'M'); q.addData(pcRegisterUrl(code)); q.make();
    box.innerHTML = q.createSvgTag({ cellSize: 4, margin: 2, scalable: true });
  }
  PC('pc-wrap').style.opacity = code ? '1' : '.35';
}
/**
 * Opens the passcode window and fetches the code (audited; 409/410 = no longer usable).
 * @param {string} id Occupant ID.
 * @returns {Promise<void>}
 */
async function openPasscode(id) {
  pcId = id; pcShowCode(null); pcMsg(''); PC('pc-confirm').hidden = true; PC('pc-regen').disabled = false;
  PC('pc-title').textContent = 'Access Passcode';
  const o = (allOccupants || []).find(x => x._rawId === id) || {};
  PC('pc-sub').textContent = `${o.name || id} · ${floorLabel(o.floor)} · ${id}`;
  // initial focus on Done (Copy is disabled until the code has loaded)
  if (window.safeModal) window.safeModal.open('pc-modal', document.querySelector('#pc-modal .sx-foot [data-close]')); else PC('pc-modal').classList.add('show');
  PC('pc-code').textContent = 'Loading…';
  let r = null, d = {};
  try { r = await fetch(`${API}/manage/occupants/${encodeURIComponent(id)}/code`, { cache: 'no-store' }); d = await r.json(); } catch (e) {}
  if (pcId !== id) return;                                  // closed or switched meanwhile
  if (r && r.ok && d.code) return pcShowCode(d.code);
  pcShowCode(null);
  // 409 enrolled / 410 code_used: the old code is burned; Re-issue stays available (re-enrollment path)
  if (r && (r.status === 409 || r.status === 410)) { PC('pc-wrap').style.opacity = '.35'; return pcMsg((d && d.message) || 'This code can no longer be used. Re-issue a new code.', 'warn'); }
  pcMsg((d && d.message) || 'Could not load the passcode. Check your connection and try again.');
}
// Right after + Add Occupant: same window, filled from the create response (no second fetch, no extra audit entry)
/**
 * Shows the code returned when an occupant / visitor was just added.
 * @param {string} name
 * @param {string} id
 * @param {string} code
 * @param {boolean} isVisitor
 * @param {string} floor
 */
function showIssuedCode(name, id, code, isVisitor, floor) {
  if (!code) return openPasscode(id);
  pcId = id; pcMsg(''); PC('pc-confirm').hidden = true; PC('pc-regen').disabled = false;
  PC('pc-title').textContent = isVisitor ? 'Visitor Pass Code Issued' : 'Access Code Issued';
  PC('pc-sub').textContent = `${name} · ${floorLabel(floor)} · ${id}`;
  pcShowCode(code);
  pcMsg('You can view or re-issue this code anytime from the Occupants Registry table while it is unclaimed.', 'ok');
  if (window.safeModal) window.safeModal.open('pc-modal', PC('pc-copy')); else PC('pc-modal').classList.add('show');
  showToast(`✓ Added ${name}`);
}
PC('pc-copy').addEventListener('click', async () => {
  if (!pcCode) return;
  try { await navigator.clipboard.writeText(pcCode); showToast('✓ Code copied'); }
  catch (e) { showToast('Copy not available, write the code down', false); }
});
PC('pc-regen').addEventListener('click', () => { PC('pc-confirm').hidden = false; PC('pc-confirm-no').focus(); });
PC('pc-confirm-no').addEventListener('click', () => { PC('pc-confirm').hidden = true; PC('pc-regen').focus(); });
PC('pc-confirm-yes').addEventListener('click', async () => {
  const id = pcId, btn = PC('pc-confirm-yes');
  btn.disabled = true;
  let r = null, d = {};
  try { r = await fetch(`${API}/manage/occupants/${encodeURIComponent(id)}/regenerate-code`, { method: 'POST' }); d = await r.json(); } catch (e) {}
  btn.disabled = false; PC('pc-confirm').hidden = true;
  if (pcId !== id) return;
  if (r && r.ok && d.code) { pcShowCode(d.code); pcMsg('New code issued. The previous code no longer works.', 'ok'); showToast('✓ Code re-issued'); loadOccupants({ keepPage: true }); return; }
  pcMsg((d && d.message) || 'Could not re-issue the code. Try again.');
});
PC('pc-modal').addEventListener('click', e => { if (e.target.closest('[data-close]') && window.safeModal) window.safeModal.close('pc-modal'); });
PC('pc-modal').addEventListener('sx-close', () => { pcId = null; pcShowCode(null); pcMsg(''); PC('pc-confirm').hidden = true; });   // no code left in the page

/**
 * @param {number} dir -1 or 1.
 */
function occChangePage(dir) {
  const btn = dir === -1 ? document.getElementById('occ-prev') : document.getElementById('occ-next');
  const list = btn._list || allOccupants;
  occPage += dir;
  renderOccupants(list);
}

/**
 * Removes an occupant after confirmation (signs out the phone, revokes the code).
 * @param {string} id
 * @param {HTMLElement} btn
 * @returns {Promise<boolean|void>}
 */
async function deleteOccupant(id, btn) {
  if (!id) return;
  const confirmed = await showCustomConfirm({
    title: `Remove occupant ${id}?`,
    message: 'Their phone is signed out and any access code issued to them stops working. They will need to sign in again (or receive a new code).',
    confirmText: 'Remove occupant', type: 'danger',
  });
  if (!confirmed) return;
  return withBusy(btn, async () => {
    const res = await fetch(`${API}/pwa/occupant/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }).then(r => r.json()).catch(() => null);
    if (res?.success) {
      showToast(`✓ Occupant ${id} removed`);
      await Promise.all([loadOccupants({ keepPage: true }), loadHeadcount({ keepPage: true })]);  // server also drops their response
      return true;
    }
    showToast('✗ Could not remove occupant', false);
    return false;
  });
}
document.getElementById('occ-tbody').addEventListener('click', e => {
  const b = e.target.closest('.occ-remove'); if (b) deleteOccupant(b.dataset.id, b);
  const k = e.target.closest('.occ-code'); if (k) openPasscode(k.dataset.id);
});
