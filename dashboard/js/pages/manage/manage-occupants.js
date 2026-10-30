/**
 * @file dashboard/js/pages/manage/manage-occupants.js
 * @description Manage → Occupants: registry table with search, role / department / status filters and pagination.
 * Classic script (not an ES module): top-level functions stay global because inline onclick handlers call them.
 * Load order: js/shared/page-auth.js → manage-common → manage-building → manage-floorplans → manage-occupants →
 * manage-passcodes → manage-unaccounted → manage-headcount → manage-export → manage-add-occupant → manage-tabs → manage-init.
 */
// ── Registered Occupants ──────────────────────────────────────────
if (!window.lucide) window.lucide = { createIcons(){} };   // icon CDN unavailable → don't break handlers
let allOccupants = [];
// Occupant fields come from the PUBLIC register form — strip markup/quotes before they touch innerHTML
// or inline onclick handlers (stored-XSS guard; the server now sanitizes too).
/**
 * Strips markup and quotes from occupant-supplied text.
 * @param {*} v
 * @returns {string}
 */
function cleanStr(v){ return String(v).replace(/[<>"`]/g, '').replace(/'/g, '\u2019'); }
/**
 * Sanitized copy of a record; _rawId keeps the exact ID for API calls.
 * @param {object} o
 * @returns {object}
 */
function cleanRec(o){ const r = {}; for (const k in (o||{})) r[k] = typeof o[k] === 'string' ? cleanStr(o[k]) : o[k];
  r._rawId = String((o && (o.student_id || o.id)) || ''); return r; }   // exact ID for API calls (display copy is sanitized)
let occPage = 1, occFiltered = false, occView = [];   // occView = rows matching the current filters (CSV export)
const OCC_PER_PAGE = 10;

let occLoaded = false;
// opts.manual → toast on failure · opts.keepPage → stay on the current page (e.g. after a Remove)
/**
 * Loads the registry (GET /api/pwa/occupants) and re-renders; the last good data stays on failure.
 * @param {{manual?: boolean, keepPage?: boolean}} [opts]
 * @returns {Promise<boolean>}
 */
async function loadOccupants(opts = {}) {
  const rows = await getJSON(`${API}/pwa/occupants`);
  if (!Array.isArray(rows)) {
    if (opts.manual) showToast('✗ Could not refresh occupants — check your connection or sign in again', false);
    if (!occLoaded) document.getElementById('occ-tbody').innerHTML =
      '<tr><td colspan="8" style="text-align:center;padding:24px;color:#B91C1C;">Could not load occupants. Press Refresh to try again.</td></tr>';
    return false;                         // keep the last good data on screen
  }
  occLoaded = true;
  allOccupants = rows.map(cleanRec);
  document.getElementById('occ-count').textContent =
    `${rows.length} registered · updated ${new Date().toLocaleTimeString([], { hour:'2-digit', minute:'2-digit', second:'2-digit' })}`;
  filterOccupants({ keepPage: !!opts.keepPage });
  renderUnaccounted();
  return true;
}
/**
 * @param {HTMLElement} btn
 * @returns {Promise<boolean>}
 */
function refreshOccupants(btn) { return withBusy(btn, () => loadOccupants({ manual: true })); }

// Department filter follows the role filter (same taxonomy as the Add form and the PWA):
//  - All roles → every department · a role → only its departments
//  - a single-department role (Visitor / Guest → Others, Admin, Security) → that department, locked
/** Limits the department filter to the selected role (one department = locked). */
function syncDeptFilter() {
  const roleSel = document.getElementById('occ-filter-role'), deptSel = document.getElementById('occ-filter-dept');
  const roleCode = Object.keys(OCC_ROLES).find(c => OCC_ROLES[c] === roleSel.value);
  const codes = roleCode ? OCC_ROLE_DEPTS[roleCode] : Object.keys(OCC_DEPTS);
  const prev = deptSel.disabled ? '' : deptSel.value, locked = codes.length === 1;   // an auto-locked value is not the user's choice
  deptSel.innerHTML = (locked ? '' : '<option value="">All departments</option>') +
    codes.map(c => `<option value="${OCC_DEPTS[c]}">${OCC_DEPTS[c]}</option>`).join('');
  deptSel.value = locked ? OCC_DEPTS[codes[0]] : (codes.some(c => OCC_DEPTS[c] === prev) ? prev : '');
  deptSel.disabled = locked;
  deptSel.title = locked ? `Set by the role: ${roleSel.value} is always under ${OCC_DEPTS[codes[0]]}` : '';
}

// One pass: Search AND Role AND Department AND Status. The page counter and Prev / Next use the result.
/**
 * Applies search AND role AND department AND status.
 * @param {{keepPage?: boolean}} [opts]
 */
function filterOccupants(opts) {
  const q  = document.getElementById('occ-search').value.trim().toLowerCase();
  const rf = document.getElementById('occ-filter-role')?.value || '';
  const deptSel = document.getElementById('occ-filter-dept');
  const df = deptSel && !deptSel.disabled ? deptSel.value : '';   // a locked department is implied by the role
  const sf = document.getElementById('occ-filter-status')?.value || '';
  const textMatch = o => !q ||
    (o.name||'').toLowerCase().includes(q) ||
    (o.student_id||o.id||'').toLowerCase().includes(q) ||
    (o.department||'').toLowerCase().includes(q) ||
    (o.role||'').toLowerCase().includes(q);
  const roleMatch = o => !rf || (o.role||'') === rf;
  const deptMatch = o => { if (!df) return true; const d = o.department || ''; return d === df || (df === 'Others' && d.startsWith(OCC_OTHERS_PREFIX)); };
  const statusMatch = o => !sf || (o.code_status || 'none') === sf;
  const filtered = allOccupants.filter(o => textMatch(o) && roleMatch(o) && deptMatch(o) && statusMatch(o));
  occFiltered = !!(q || rf || df || sf);
  occView = filtered;
  const clr = document.getElementById('occ-clear'); if (clr) clr.hidden = !occFiltered;
  if (!(opts && opts.keepPage)) occPage = 1;
  renderOccupants(filtered);
}
/** Clears every filter. */
function clearOccFilters() {
  document.getElementById('occ-search').value = '';
  document.getElementById('occ-filter-role').value = '';
  document.getElementById('occ-filter-status').value = '';
  syncDeptFilter();
  document.getElementById('occ-filter-dept').value = '';
  filterOccupants();
  document.getElementById('occ-search').focus();
}

/**
 * Renders one page of the registry.
 * @param {object[]} list Filtered occupants.
 */
function renderOccupants(list) {
  const totalPages = Math.max(1, Math.ceil(list.length / OCC_PER_PAGE));
  if (occPage > totalPages) occPage = totalPages;
  const start = (occPage - 1) * OCC_PER_PAGE;
  const slice = list.slice(start, start + OCC_PER_PAGE);

  const tbody = document.getElementById('occ-tbody');
  if (!list.length) {
    tbody.innerHTML = occFiltered && allOccupants.length
      ? '<tr><td colspan="8" style="text-align:center;padding:24px;color:#64748B;">No occupants match these filters. <button type="button" class="occ-clear" onclick="clearOccFilters()" style="height:auto;padding:0;">Clear filters</button></td></tr>'
      : '<tr><td colspan="8" style="text-align:center;padding:24px;color:#64748B;">No occupants found.</td></tr>';
    document.getElementById('occ-page-info').textContent = occFiltered ? `0 of ${allOccupants.length}` : '';
    document.getElementById('occ-prev').disabled = true;
    document.getElementById('occ-next').disabled = true;
    return;
  }

  tbody.innerHTML = slice.map((o, i) => `
    <tr style="border-bottom:0.5px solid #E2E8F0;transition:background .15s;" onmouseover="this.style.background='#E2E8F0'" onmouseout="this.style.background=''">
      <td style="padding:8px 10px;color:#64748B;">${start + i + 1}</td>
      <td style="padding:8px 10px;font-family:var(--mono);font-weight:600;color:#0F172A;">${escAttr(o.student_id || o.id || '—')}</td>
      <td style="padding:8px 10px;font-weight:500;">${escAttr(o.name || '—')}</td>
      <td style="padding:8px 10px;color:#64748B;">${escAttr(o.role || '—')}</td>
      <td style="padding:8px 10px;color:#64748B;">${escAttr(o.department || '—')}</td>
      <td style="padding:8px 10px;color:#64748B;">${o.floor ? escAttr(floorLabel(o.floor)) : '—'}</td>
      <td style="padding:8px 10px;">${o.contact_number ? '<a href="tel:'+escAttr(telOf(o.contact_number))+'" style="color:#0F172A;text-decoration:none;font-family:var(--mono);">'+escAttr(o.contact_number)+'</a>' : '<span style="color:#64748B;">—</span>'}</td>
      <td style="padding:8px 10px;"><div class="occ-acts">
        ${codeCell(o)}
        <button type="button" class="occ-remove" data-id="${escAttr(o._rawId)}" aria-label="Remove ${escAttr(o.name || o._rawId)}" style="border:none;background:#FEF2F2;color:#DC2626;border-radius:4px;padding:3px 8px;font-size:11px;cursor:pointer;font-family:inherit;">Remove</button>
      </div></td>
    </tr>
  `).join('');

  document.getElementById('occ-page-info').textContent = `Page ${occPage} of ${totalPages} · ${list.length} total` +
    (occFiltered && list.length !== allOccupants.length ? ` (filtered from ${allOccupants.length})` : '');
  document.getElementById('occ-prev').disabled = occPage <= 1;
  document.getElementById('occ-next').disabled = occPage >= totalPages;

  // Store filtered for pagination
  document.getElementById('occ-prev')._list = list;
  document.getElementById('occ-next')._list = list;
}
