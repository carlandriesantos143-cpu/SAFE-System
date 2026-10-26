/**
 * @file dashboard/js/pages/manage/manage-role-guard.js
 * @description Manage: the building name is shown as read-only text for anyone who is not a Super Admin
 * (the server enforces this too: server/routes/manage.routes.js keeps the stored name).
 * Classic script (not an ES module): top-level functions stay global because inline onclick handlers call them.
 */
/* Building name integrity: only a Super Admin may rename the building. */
(function () {
  if (typeof isSuperAdmin === 'function' ? isSuperAdmin() : (function () { try { return sessionStorage.getItem('safe_role') === 'superadmin'; } catch (e) { return false; } })()) return;
  var input = document.getElementById('bld-name'); if (!input) return;
  input.readOnly = true;
  input.hidden = true;                                     // value still travels; the server ignores it for this role
  var label = document.getElementById('bld-name-label');
  if (label) {                                             // a caption, not a label for a hidden input
    var cap = document.createElement('span');
    cap.className = 'bt-label-text'; cap.id = 'bld-name-label'; cap.textContent = label.textContent;
    label.replaceWith(cap);
  }
  var ro = document.getElementById('bld-name-readonly');
  if (ro) { ro.hidden = false; ro.setAttribute('role', 'group'); ro.setAttribute('aria-labelledby', 'bld-name-label'); }
  var h = document.getElementById('bld-name-hint'); if (h) h.hidden = false;
})();
