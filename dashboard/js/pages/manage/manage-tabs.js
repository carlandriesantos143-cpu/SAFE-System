/**
 * @file dashboard/js/pages/manage/manage-tabs.js
 * @description Manage: Incident / Occupants / Building tabs (URL hash, keyboard), sticky tab offset and the "More" menu.
 * Classic script (not an ES module): top-level functions stay global because inline onclick handlers call them.
 * Load order: js/shared/page-auth.js → manage-common → manage-building → manage-floorplans → manage-occupants →
 * manage-passcodes → manage-unaccounted → manage-headcount → manage-export → manage-add-occupant → manage-tabs → manage-init.
 */
// ── Tabs (Incident · Occupants · Building) ─────────────────────
const TABS = ['incident', 'occupants', 'building'];
/**
 * Shows a tab (also exposed as window.safeManageTab for the shell help alerts).
 * @param {string} name incident | occupants | building.
 * @param {{keepHash?: boolean, focus?: boolean}} [opts]
 */
function safeManageTab(name, opts) {
  if (!TABS.includes(name)) name = 'incident';
  TABS.forEach(t => {
    const tab = document.getElementById('tab-' + t), panel = document.getElementById('panel-' + t), on = t === name;
    tab.setAttribute('aria-selected', on ? 'true' : 'false');
    tab.tabIndex = on ? 0 : -1;
    panel.hidden = !on;
  });
  // On the Incident tab the help requests are already the first rows on screen, so the floating
  // help toasts (top-right) are hidden there and never cover the All-Clear button. Chime + badges stay.
  document.body.classList.toggle('tab-incident', name === 'incident');
  if (!(opts && opts.keepHash)) { try { history.replaceState(null, '', '#' + name); } catch (e) {} }
  if (opts && opts.focus) document.getElementById('tab-' + name).focus();
}
window.safeManageTab = safeManageTab;
// Sticky tab bar sits directly under the sticky status header. The header wraps to two rows on phones,
// so its real height is measured (and re-measured on resize) instead of hard-coding 56px.
(function(){
  const hdr = document.querySelector('.app-main > .app-header');
  if (!hdr) return;
  const set = () => document.documentElement.style.setProperty('--app-header-h', hdr.offsetHeight + 'px');
  set();
  if (window.ResizeObserver) new ResizeObserver(set).observe(hdr);
  window.addEventListener('resize', set);
})();
document.querySelector('.tabbar').addEventListener('click', e => {
  const t = e.target.closest('[data-tab]'); if (t) safeManageTab(t.dataset.tab);
});
document.querySelector('.tabbar').addEventListener('keydown', e => {
  const cur = TABS.findIndex(t => document.getElementById('tab-' + t).getAttribute('aria-selected') === 'true');
  let nx = null;
  if (e.key === 'ArrowRight') nx = (cur + 1) % TABS.length;
  else if (e.key === 'ArrowLeft') nx = (cur - 1 + TABS.length) % TABS.length;
  else if (e.key === 'Home') nx = 0; else if (e.key === 'End') nx = TABS.length - 1;
  if (nx !== null) { e.preventDefault(); safeManageTab(TABS[nx], { focus: true }); }
});
(function initialTab(){
  const h = (location.hash || '').replace('#', '');
  if (h === 'occupants' || h === 'building') safeManageTab(h, { keepHash: true });
  else safeManageTab('incident', { keepHash: true });          // default; #incident and legacy #hc-section land here
})();
window.addEventListener('hashchange', () => {
  const h = (location.hash || '').replace('#', '');
  if (TABS.includes(h)) safeManageTab(h, { keepHash: true });
  else if (h === 'hc-section') safeManageTab('incident', { keepHash: true });
});

// ── "More" menu (secondary incident actions) ───────────────────
(function(){
  const btn = document.getElementById('inc-more'), menu = document.getElementById('inc-more-menu');
  /**
   * @param {boolean} open Show or hide the More menu.
   */
  function setOpen(open){ menu.hidden = !open; btn.setAttribute('aria-expanded', open ? 'true' : 'false'); if (open) { const f = menu.querySelector('.more-item'); if (f) f.focus(); } }
  btn.addEventListener('click', e => { e.stopPropagation(); setOpen(menu.hidden); });
  document.addEventListener('click', e => { if (!menu.hidden && !menu.contains(e.target) && e.target !== btn) setOpen(false); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && !menu.hidden) { setOpen(false); btn.focus(); } });
  menu.addEventListener('click', e => {
    const it = e.target.closest('[data-more]'); if (!it) return;
    setOpen(false);
    if (it.dataset.more === 'csv') exportHeadcountCSV();
    else if (it.dataset.more === 'clear') clearHeadcount();
  });
})();
