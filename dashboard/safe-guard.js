/* SAFE — dashboard auth + role guard (defense-in-depth).
   Loaded as a plain synchronous <script> in <head> on every dashboard page, so it runs
   BEFORE <body> is parsed or painted. This is what prevents the dashboard from flashing
   (FOUC) before the login redirect.
   The server 401/403 (token + requiredRole) is the REAL control; this only gates the UI.
   1. No safe_token in sessionStorage  -> hide the page and replace() to /dashboard/login (no history entry).
   2. Role gate (rank based):  buildingadmin = 1 · superadmin = 2.
      - data-role="<role>" on any element      = MINIMUM role that may see it
        (data-role="superadmin" → Super Admin only; data-role="buildingadmin" → Safety Officer and up).
      - data-page-role="<role>" on <body>      = minimum role for the whole page; lower roles go back to the Overview.
      - data-role-only="buildingadmin"         = plain-language variant shown ONLY to the Safety Officer
        (hidden for Super Admin by css/roles-tabs.css), used where the two tiers see different wording.
   3. <html data-viewer-role="..."> is set for non-superadmin viewers (pages and css/*.css key off it). */
(function () {
  var html = document.documentElement;
  var token = null, role = null;
  try {
    token = sessionStorage.getItem('safe_token');
    role = sessionStorage.getItem('safe_role');
  } catch (e) {}

  function hide() { html.style.visibility = 'hidden'; }
  function reveal() { html.style.visibility = ''; }

  // 1. Auth gate — synchronous, before first paint.
  if (!token) {
    hide();
    window.location.replace('/dashboard/login');
    return;
  }

  // Back/forward cache: after logout, the Back button can restore a fully rendered
  // dashboard from memory without re-running scripts. Re-check the token on restore.
  window.addEventListener('pageshow', function (ev) {
    var t = null;
    try { t = sessionStorage.getItem('safe_token'); } catch (e) {}
    if (ev.persisted && !t) { hide(); window.location.replace('/dashboard/login'); }
  });

  var RANK = { buildingadmin: 1, superadmin: 2 };
  // Legacy session with no role resolves to superadmin (login), so nothing changes for it.
  var mine = (!role) ? RANK.superadmin : (RANK[role] || 0);
  window.SAFE_ROLE = role || 'superadmin';
  window.SAFE_IS_SA = mine >= RANK.superadmin;

  // Superadmin: nothing to restrict. The server still enforces every role check.
  if (mine >= RANK.superadmin) return;

  // 2. Role gate — hide until restricted UI is stripped, so it never flashes.
  html.setAttribute('data-viewer-role', role);   // set early: css/roles-tabs.css hides superadmin-only UI from first paint
  hide();
  function need(v) { return RANK[v] || 99; }      // unknown tag value → treat as restricted
  function apply() {
    try {
      var pr = document.body && document.body.getAttribute('data-page-role');
      if (pr && mine < need(pr)) {
        window.location.replace('/dashboard/overview');
        return; // stay hidden while navigating away
      }
      var nodes = document.querySelectorAll('[data-role]');
      for (var i = 0; i < nodes.length; i++) {
        var el = nodes[i];
        if (mine >= need(el.getAttribute('data-role'))) continue;
        el.style.display = 'none';
        el.setAttribute('data-role-stripped', '');
        var ctrls = el.querySelectorAll('input,select,textarea,button');
        for (var j = 0; j < ctrls.length; j++) ctrls[j].disabled = true;
      }
      reveal();
    } catch (e) {
      reveal(); // failsafe: never leave the page blank because of a guard error
    }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', apply);
  else apply();
})();