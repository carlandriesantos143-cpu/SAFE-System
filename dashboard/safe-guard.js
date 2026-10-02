/* SAFE — dashboard role guard (defense-in-depth).
   The server 403 (requiredRole) is the REAL control; this only hides/disables UI
   so a Building Safety Officer / Security admin never sees Super-Admin-only technical controls.
   - Tag any element with data-role="superadmin" to restrict it.
   - Put data-page-role="superadmin" on <body> to send non-superadmins back to the Overview. */
(function () {
  var role = null;
  try { role = sessionStorage.getItem('safe_role'); } catch (e) {}
  function apply() {
    // Only hide when we KNOW the viewer is a non-superadmin (e.g. buildingadmin = Building Safety Officer / Security).
    // If role is missing (legacy session) we leave everything — the server still enforces.
    if (!role || role === 'superadmin') return;
    if (document.body && document.body.getAttribute('data-page-role') === 'superadmin') {
      window.location.replace('index.html');
      return;
    }
    var nodes = document.querySelectorAll('[data-role="superadmin"]');
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i];
      el.style.display = 'none';
      var ctrls = el.querySelectorAll('input,select,textarea,button');
      for (var j = 0; j < ctrls.length; j++) ctrls[j].disabled = true;
    }
    document.documentElement.setAttribute('data-viewer-role', role);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', apply);
  else apply();
})();
