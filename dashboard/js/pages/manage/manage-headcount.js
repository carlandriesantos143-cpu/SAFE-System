/**
 * @file dashboard/js/pages/manage/manage-headcount.js
 * @description Manage → Incident: responses list (Safe / Needs help) with filters, remove, All-Clear and Clear list.
 * Classic script (not an ES module): top-level functions stay global because inline onclick handlers call them.
 * Load order: js/shared/page-auth.js → manage-common → manage-building → manage-floorplans → manage-occupants →
 * manage-passcodes → manage-unaccounted → manage-headcount → manage-export → manage-add-occupant → manage-tabs → manage-init.
 */
// ── Headcount ─────────────────────────────────────────────────────
let hcAdminPage = 1;
const HC_ADMIN_PER_PAGE = 8;
let hcAdminList = [];
let hcFilter = 'all';
/**
 * Filters the responses list. Used by onclick handlers and the shell help alerts.
 * @param {"all"|"safe"|"help"} f
 * @param {HTMLElement} [btn]
 */
function setHcFilter(f, btn){
  hcFilter = f;
  document.querySelectorAll('#hc-filters .hc-chip').forEach(b => b.classList.remove('on'));
  if (btn) btn.classList.add('on');
  hcAdminPage = 1;
  renderHeadcount();
}
let respondedList = [];

// Auto-refresh (every 15 s) keeps the page you are on; a manual Refresh/filter goes back to page 1.
/**
 * Loads responses (GET /api/pwa/headcount) and updates counters and lists.
 * @param {{keepPage?: boolean, manual?: boolean}} [opts]
 * @returns {Promise<boolean>}
 */
async function loadHeadcount(opts = { keepPage: true }) {
  const data = await getJSON(`${API}/pwa/headcount`);
  if (!data || !Array.isArray(data.list)) {
    if (opts.manual) showToast('✗ Could not refresh responses — check your connection or sign in again', false);
    return false;
  }
  data.list = (data.list || []).map(cleanRec);
  respondedList = data.list;
  renderUnaccounted();

  document.getElementById('hc-safe').textContent  = data.safe  ?? 0;
  document.getElementById('hc-help').textContent  = data.help  ?? 0;
  document.getElementById('hc-total').textContent = data.total ?? 0;
  const tc = document.getElementById('tab-help-count'), nHelp = +data.help || 0;
  if (tc) { tc.hidden = nHelp <= 0; tc.textContent = nHelp > 0 ? String(nHelp) : ''; }

  document.getElementById('hc-updated').textContent = 'Updated ' + new Date().toLocaleTimeString();

  hcAdminList = (data.list || []).slice().sort((a, b) => (a.status === 'help' ? -1 : 1));
  if (!opts.keepPage) hcAdminPage = 1;
  renderHeadcount();
  return true;
}
/**
 * @param {HTMLElement} btn
 * @returns {Promise<boolean>}
 */
function refreshHeadcount(btn) { return withBusy(btn, () => loadHeadcount({ manual: true, keepPage: false })); }

/** Renders one page of responses (help requests first). */
function renderHeadcount() {
  const list = hcFilter === 'all' ? hcAdminList : hcAdminList.filter(p => p.status === hcFilter);
  if (!list.length) {
    document.getElementById('hc-list').innerHTML =
      `<div class="tri-empty">${hcAdminList.length ? 'No records match this filter.' : 'No responses yet.'}</div>`;
    return;
  }
  const totalPages = Math.max(1, Math.ceil(list.length / HC_ADMIN_PER_PAGE));
  if (hcAdminPage > totalPages) hcAdminPage = totalPages;
  const start = (hcAdminPage - 1) * HC_ADMIN_PER_PAGE;
  const slice = list.slice(start, start + HC_ADMIN_PER_PAGE);

  // Every occupant-supplied field is escaped here (escAttr) on top of cleanRec() at load time.
  let html = slice.map(p => {
    const isHelp = p.status === 'help';
    const tel = telOf(p.contact_number);
    const call = isHelp && tel
      ? `<a class="tri-call" href="tel:${escAttr(tel)}" aria-label="Call ${escAttr(p.name || 'occupant')}">Call ${escAttr(p.contact_number)}</a>`
      : (tel ? `<a class="tri-tel" href="tel:${escAttr(tel)}">☎ ${escAttr(p.contact_number)}</a>` : '');
    return `
      <div class="tri-row ${isHelp ? 'help' : 'safe'}">
        <div class="tri-main">
          <div class="tri-name">${isHelp ? '🆘 ' : ''}${escAttr(p.name || '—')}</div>
          <div class="tri-meta">ID: ${escAttr(p.student_id || '—')} · ${escAttr(p.role || '—')} · ${escAttr(floorLabel(p.floor))}</div>
        </div>
        <div class="tri-side">
          ${call}
          <div class="tri-stat"><b>${isHelp ? 'NEEDS HELP' : 'SAFE'}</b><span class="tri-time">${p.timestamp ? escAttr(new Date(p.timestamp).toLocaleTimeString()) : ''}</span></div>
          <button type="button" class="hc-remove tri-btn" data-id="${escAttr(p._rawId)}" title="Remove this record from the list" aria-label="Remove record for ${escAttr(p.name || p._rawId)}">Remove</button>
        </div>
      </div>
    `;
  }).join('');

  if (list.length > HC_ADMIN_PER_PAGE) {
    html += `
      <div class="pager">
        <span class="pager-info">Page ${hcAdminPage} of ${totalPages} · ${list.length} total</span>
        <div class="pager-btns">
          <button type="button" class="btn btn-secondary hc-btn" onclick="hcAdminPage=Math.max(1,hcAdminPage-1);renderHeadcount();" ${hcAdminPage <= 1 ? 'disabled' : ''}>← Prev</button>
          <button type="button" class="btn btn-secondary hc-btn" onclick="hcAdminPage=Math.min(${totalPages},hcAdminPage+1);renderHeadcount();" ${hcAdminPage >= totalPages ? 'disabled' : ''}>Next →</button>
        </div>
      </div>
    `;
  }

  document.getElementById('hc-list').innerHTML = html;
}

/**
 * Removes one response after confirmation.
 * @param {string} id
 * @param {HTMLElement} btn
 * @returns {Promise<boolean|void>}
 */
async function deleteHeadcountRecord(id, btn){
  if (!id) return;
  const confirmed = await showCustomConfirm({
    title: 'Remove this response?',
    message: `The Safe / Needs help record for ${id} is deleted from the headcount list.`,
    confirmText: 'Remove record', type: 'danger',
  });
  if (!confirmed) return;
  return withBusy(btn, async () => {
    const res = await fetch(`${API}/pwa/headcount/${encodeURIComponent(id)}`,{method:'DELETE'}).then(r=>r.json()).catch(()=>null);
    if(res?.success){ showToast('\u2713 Record removed'); await loadHeadcount(); return true; }
    showToast('\u2717 Could not remove record', false); return false;
  });
}
document.getElementById('hc-list').addEventListener('click', e => {
  const b = e.target.closest('.hc-remove'); if (b) deleteHeadcountRecord(b.dataset.id, b);
});
/**
 * Announces the All-Clear after confirmation (shared shell sequence: stop drill, notify phones).
 * @param {HTMLElement} btn
 * @returns {Promise<boolean|void>}
 */
async function sendAllClear(btn){
  if (btn && btn.dataset.busy === '1') return;
  if (!allClearAllowed()) { applyAllClearGate(); showToast('✗ All-Clear is available only during an active earthquake or drill incident', false); return false; }
  if (btn) btn.dataset.busy = '1';   // block a second click while the dialog is open
  const confirmed = await showCustomConfirm({
    title: 'Announce the All-Clear?',
    message: '• An active drill is stopped first\n• Every registered phone gets an "All Clear" notification\n• The current Safe / Needs help list is cleared\n\nOnly do this after the Safety Officer has confirmed the building is safe and every Needs help request is resolved.',
    confirmText: 'Announce All-Clear', type: 'standard',
  });
  if (btn) delete btn.dataset.busy;
  if (!confirmed) return;
  const ok = await withBusy(btn, async () => {
    // Same sequence as the Overview (js/shell/shell-status.js → safeAllClear): stop an active drill, then notify.
    let res = null;
    try {
      res = (typeof window.safeAllClear === 'function')
        ? await window.safeAllClear()
        : await fetch(`${API}/pwa/allclear`,{method:'POST'}).then(r=>r.json());
    } catch (e) { res = null; }
    if(res?.success){ showToast('\u2713 All-Clear announced to registered phones'); await loadHeadcount({ keepPage: false }); return true; }
    showToast('\u2717 Could not announce the All-Clear' + (res && res.message ? ' · ' + res.message : ''), false); return false;
  });
  // withBusy() re-enables the button when it finishes: re-read the incident window so a closed incident locks it again.
  applyAllClearGate();
  if (typeof window.safeIncidentRefresh === 'function') window.safeIncidentRefresh();
  return ok;
}
/**
 * True only while an EARTHQUAKE / DRILL incident is open (js/shell/shell-status.js incident gate).
 * Same rule as the Overview quick action, so the two All-Clear buttons never disagree.
 * @returns {boolean}
 */
function allClearAllowed(){ return typeof window.safeAllClearAllowed === 'function' && window.safeAllClearAllowed(); }
/** Disables / enables Manage → Incident "Announce All-Clear" from the shared incident state (never while a request runs). */
function applyAllClearGate(){
  const b = document.getElementById('inc-allclear'); if (!b || b.dataset.busy === '1') return;
  const on = allClearAllowed();
  b.disabled = !on;
  b.setAttribute('aria-disabled', on ? 'false' : 'true');
  b.title = on ? '' : 'Available only during an active earthquake or drill incident';
}
document.addEventListener('safe:incident', applyAllClearGate);
// Clear list lives behind "More" and needs the word CLEAR typed (audit #28); All-Clear stays the primary action.
/** Opens the "type CLEAR" confirmation for clearing every response (no notification). */
function clearHeadcount(){
  const m = document.getElementById('clear-modal'), inp = document.getElementById('clear-type');
  inp.value = ''; document.getElementById('clear-go').disabled = true;
  window.safeModal.open(m, inp);   // shell-core.js is loaded on every dashboard page
}
(function(){
  const m = document.getElementById('clear-modal'), inp = document.getElementById('clear-type'), go = document.getElementById('clear-go');
  inp.addEventListener('input', () => { go.disabled = inp.value.trim().toUpperCase() !== 'CLEAR'; });
  m.addEventListener('click', e => { if (e.target.closest && e.target.closest('[data-close]') && window.safeModal) window.safeModal.close(m); });
  document.getElementById('clear-form').addEventListener('submit', async e => {
    e.preventDefault();
    if (inp.value.trim().toUpperCase() !== 'CLEAR') { inp.focus(); return; }
    const ok = await clearHeadcountNow(go);
    if (ok && window.safeModal) window.safeModal.close(m);
  });
})();
/**
 * Clears every response (POST /api/pwa/headcount/clear).
 * @param {HTMLElement|null} btn
 * @returns {Promise<boolean|void>}
 */
async function clearHeadcountNow(btn){
  if (btn && btn.dataset.busy === '1') return;
  return withBusy(btn, async () => {
    const res = await fetch(`${API}/pwa/headcount/clear`,{method:'POST'}).then(r=>r.json()).catch(()=>null);
    if(res?.success){ showToast(`\u2713 Cleared ${res.cleared||0} records`); await loadHeadcount({ keepPage: false }); return true; }
    showToast('\u2717 Could not clear headcount', false); return false;
  });
}
