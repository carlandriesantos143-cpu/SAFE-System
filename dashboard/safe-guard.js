/* SAFE — dashboard auth + role guard (defense-in-depth).
   Loaded as a plain synchronous <script> in <head> on every dashboard page, so it runs
   BEFORE <body> is parsed or painted. This is what prevents the dashboard from flashing
   (FOUC) before the login redirect.
   The server 401/403 (token + requiredRole) is the REAL control; this only gates the UI.
   1. No safe_token in sessionStorage  -> hide the page and replace() to login.html (no history entry).
   2. Non-superadmin role              -> keep the page hidden until restricted UI is removed,
                                          or redirect if the page itself is superadmin-only.
   - Tag any element with data-role="superadmin" to restrict it.
   - Put data-page-role="superadmin" on <body> to send non-superadmins back to the Overview. */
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
    window.location.replace('login.html');
    return;
  }

  // Back/forward cache: after logout, the Back button can restore a fully rendered
  // dashboard from memory without re-running scripts. Re-check the token on restore.
  window.addEventListener('pageshow', function (ev) {
    var t = null;
    try { t = sessionStorage.getItem('safe_token'); } catch (e) {}
    if (ev.persisted && !t) { hide(); window.location.replace('login.html'); }
  });

  // Superadmin (or legacy session with no role): nothing to restrict — page renders normally.
  // The server still enforces every role check.
  if (!role || role === 'superadmin') return;

  // 2. Role gate — hide until superadmin-only UI is stripped, so it never flashes.
  hide();
  function apply() {
    try {
      if (document.body && document.body.getAttribute('data-page-role') === 'superadmin') {
        window.location.replace('index.html');
        return; // stay hidden while navigating away
      }
      var nodes = document.querySelectorAll('[data-role="superadmin"]');
      for (var i = 0; i < nodes.length; i++) {
        var el = nodes[i];
        el.style.display = 'none';
        var ctrls = el.querySelectorAll('input,select,textarea,button');
        for (var j = 0; j < ctrls.length; j++) ctrls[j].disabled = true;
      }
      html.setAttribute('data-viewer-role', role);
      reveal();
    } catch (e) {
      reveal(); // failsafe: never leave the page blank because of a guard error
    }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', apply);
  else apply();
})();
