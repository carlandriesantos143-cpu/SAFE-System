/**
 * @file dashboard/js/pages/manage/manage-role-guard.js
 * @description Manage: building name is read-only for non-Super Admin viewers (the server enforces this too).
 * Classic script (not an ES module): top-level functions stay global because inline onclick handlers call them.
 */
/* Building name integrity: only a Super Admin may rename the building (server enforces this too). */
(function () {
  var role = null; try { role = sessionStorage.getItem('safe_role'); } catch (e) {}
  if (!role || role === 'superadmin') return;
  var el = document.getElementById('bld-name'); if (!el) return;
  el.readOnly = true; el.setAttribute('aria-readonly', 'true'); el.classList.add('is-readonly');
  var h = document.getElementById('bld-name-hint'); if (h) h.hidden = false;
})();
