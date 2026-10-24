/**
 * @file dashboard/js/pages/manage/manage-unaccounted.js
 * @description Manage → Incident: registered occupants who have not responded yet (paginated, with contact links).
 * Classic script (not an ES module): top-level functions stay global because inline onclick handlers call them.
 * Load order: js/shared/page-auth.js → manage-common → manage-building → manage-floorplans → manage-occupants →
 * manage-passcodes → manage-unaccounted → manage-headcount → manage-export → manage-add-occupant → manage-tabs → manage-init.
 */
// ── Unaccounted (cross-reference registered vs responded) ────
const UN_PER_PAGE = 10;
let unPage = 1;
/**
 * @param {number} count Missing occupants.
 * @param {number} pages
 */
function setUnPager(count, pages) {
  const pg = document.getElementById('un-pager');
  if (!pg) return;
  pg.hidden = count <= UN_PER_PAGE;
  document.getElementById('un-page-info').textContent = `Page ${unPage} of ${pages} · ${count} not yet responded`;
  document.getElementById('un-prev').disabled = unPage <= 1;
  document.getElementById('un-next').disabled = unPage >= pages;
}
/**
 * Reloads occupants and responses.
 * @param {HTMLElement} btn
 * @returns {Promise<boolean>}
 */
function refreshUnaccounted(btn) {
  return withBusy(btn, async () => {
    unPage = 1;
    const [a, b] = await Promise.all([loadOccupants({ keepPage: true }), loadHeadcount({ keepPage: true })]);
    if (!(a && b)) showToast('✗ Could not refresh the not-yet-responded list', false);
    return a && b;
  });
}
/**
 * @param {number} dir -1 or 1.
 */
function unChangePage(dir) {
  unPage = Math.max(1, unPage + dir);
  renderUnaccounted();
}
/** Compares registered vs responded and renders the not-yet-responded list. */
function renderUnaccounted() {
  const responded = new Set((respondedList || []).map(p => String(p.student_id || p.id || '').trim()));
  const registered = allOccupants || [];
  const total = registered.length;
  const missing = registered.filter(o => !responded.has(String(o.student_id || o.id || '').trim()));
  const accounted = total - missing.length;

  const acEl = document.getElementById('un-accounted');
  if (acEl) acEl.textContent = `${accounted} / ${total}`;
  const mEl = document.getElementById('un-missing'), tEl = document.getElementById('un-total');
  if (mEl) mEl.textContent = missing.length;
  if (tEl) tEl.textContent = total;
  const bar = document.getElementById('un-bar');
  if (bar) bar.style.width = total ? `${Math.round(accounted / total * 100)}%` : '0%';

  const wrap = document.getElementById('un-list');
  if (!wrap) return;
  if (!total) {
    setUnPager(0, 1);
    wrap.innerHTML = '<div class="tri-empty">No registered occupants yet.</div>';
    return;
  }
  if (!missing.length) {
    setUnPager(0, 1);
    wrap.innerHTML = '<div class="tri-empty ok">Every registered occupant has responded. Still complete the physical roll call: visitors and non-app users are not counted.</div>';
    return;
  }
  missing.sort((a, b) =>
    String(a.floor || '').localeCompare(String(b.floor || '')) ||
    (a.name || '').localeCompare(b.name || '')
  );
  // Client-side pagination (UN_PER_PAGE rows) so a large roster never stretches the page.
  const unPages = Math.max(1, Math.ceil(missing.length / UN_PER_PAGE));
  if (unPage > unPages) unPage = unPages;
  const unSlice = missing.slice((unPage - 1) * UN_PER_PAGE, unPage * UN_PER_PAGE);
  setUnPager(missing.length, unPages);
  wrap.innerHTML = unSlice.map(o => {
    const c = String(o.contact_number || o.contact || '').trim();
    const contact = c
      ? `<a class="tri-tel" href="tel:${escAttr(telOf(c))}">☎ ${escAttr(c)}</a>`
      : `<span class="tri-tel" style="color:var(--text-low);">no contact</span>`;
    return `
      <div class="tri-row">
        <div class="tri-main">
          <div class="tri-name">${escAttr(o.name || '—')}</div>
          <div class="tri-meta">ID: ${escAttr(o.student_id || o.id || '—')} · ${escAttr(floorLabel(o.floor))} · ${escAttr(o.department || '—')}</div>
        </div>
        ${contact}
      </div>`;
  }).join('');
}
