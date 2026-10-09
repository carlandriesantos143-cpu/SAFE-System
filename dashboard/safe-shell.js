/* SAFE — shared dashboard shell (sidebar + status header) for every dashboard page.
   Loaded with `defer` in <head>, after safe-guard.js. It never touches page logic:
   - Sidebar profile card + drop-up popover (Settings link is data-role="superadmin",
     so safe-guard.js strips it for Building Safety Officers).
   - Log out: clears the session and replace()s to login.html (no history entry).
   - Mobile drawer toggle.
   - Status header feed (only on pages whose header uses the shell-* IDs; the Overview
     page drives its own header from its existing refresh() loop).
   Server RBAC (requiredRole in api.js) stays the real control. */
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var API = window.location.hostname === 'localhost'
    ? 'http://localhost:8080/api'
    : 'https://' + window.location.hostname + '/api';

  function ss(k) { try { return sessionStorage.getItem(k); } catch (e) { return null; } }

  function logout() {
    try {
      ['safe_token', 'safe_role', 'safe_user', 'safe_email'].forEach(function (k) { sessionStorage.removeItem(k); });
    } catch (e) {}
    window.location.replace('login.html');
  }
  window.safeShellLogout = logout;

  function initProfile() {
    var card = $('profile-card'), pop = $('profile-pop'), foot = $('sb-foot');
    if (!card || !pop || !foot) return;
    var role = ss('safe_role') || 'superadmin';          // safe-guard.js treats a missing role as legacy superadmin
    var user = ss('safe_user') || 'Signed in';
    var email = ss('safe_email');
    var SHORT = { superadmin: 'Super Admin', buildingadmin: 'Safety Officer' };
    var LONG = { superadmin: 'Super Admin', buildingadmin: 'Building Safety Officer' };
    var initials = (user.replace(/@.*/, '').split(/[^A-Za-z0-9]+/).filter(Boolean)
      .map(function (p) { return p[0]; }).join('') || user).slice(0, 2);
    $('pc-name').textContent = user;
    $('pc-role').textContent = SHORT[role] || role;
    $('pc-avatar').textContent = initials;
    $('pp-user').textContent = user;
    $('pp-role').textContent = LONG[role] || role;
    if (email) { $('pp-email').textContent = email; $('pp-email').hidden = false; }

    function setPop(open) {
      pop.classList.toggle('open', open);
      card.setAttribute('aria-expanded', open ? 'true' : 'false');
    }
    card.addEventListener('click', function (e) { e.stopPropagation(); setPop(!pop.classList.contains('open')); });
    document.addEventListener('click', function (e) { if (!foot.contains(e.target)) setPop(false); });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && pop.classList.contains('open')) { setPop(false); card.focus(); }
    });
    var out = $('pp-logout');
    if (out) out.addEventListener('click', logout);
  }

  function initDrawer() {
    var t = $('sb-toggle'), scrim = $('sb-scrim');
    if (!t) return;
    function setDrawer(open) {
      document.body.classList.toggle('sb-open', open);
      t.setAttribute('aria-expanded', open ? 'true' : 'false');
    }
    t.addEventListener('click', function () { setDrawer(!document.body.classList.contains('sb-open')); });
    if (scrim) scrim.addEventListener('click', function () { setDrawer(false); });
  }

  /* ── Status header feed (secondary pages) ── */
  function initStatus() {
    var clock = $('shell-clock');
    if (!clock) return;                                   // Overview has its own feed
    var fmt;
    try {
      fmt = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Manila', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true });
    } catch (e) { fmt = null; }
    function tick() { clock.textContent = fmt ? fmt.format(new Date()) : new Date().toLocaleTimeString(); }
    tick(); setInterval(tick, 1000);

    var pill = $('shell-pill'), txt = $('shell-pill-txt'), dot = $('shell-dot'), node = $('shell-node');
    function hdrs() { return { 'x-safe-token': ss('safe_token') || '' }; }
    function setState(cls, label, dotCls) {
      pill.className = 'live-pill' + (cls ? ' ' + cls : '');
      txt.textContent = label;
      dot.className = 'ah-dot' + (dotCls ? ' ' + dotCls : '');
    }
    function poll() {
      fetch(API + '/overview', { headers: hdrs() })
        .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
        .then(function (ov) {
          var s = (ov && ov.sensor) || {};
          if (!s.online) return setState('off', 'Sensor offline', '');
          var m = String(s.mode || '').toUpperCase();
          if (m === 'EARTHQUAKE') return setState('is-alarm', 'Alarm active', 'crit');
          if (m === 'DRILL') return setState('is-drill', 'Drill active', 'warn');
          if (m === 'CALIBRATING') return setState('is-cal', 'Calibrating', 'ok');
          setState('', 'Monitoring', 'ok');
        })
        .catch(function () { setState('off', 'Server unreachable', ''); });
    }
    function pollNode() {
      if (!node) return;
      fetch(API + '/diagnostics', { headers: hdrs() })
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (d) { if (d && d.node_id) node.textContent = d.node_id; })
        .catch(function () {});
    }
    poll(); pollNode();
    setInterval(poll, 5000);
    setInterval(pollNode, 30000);
  }

  /* ── "I Need Help" triage alerts (every dashboard page) ──
     Polls the existing admin route GET /api/pwa/headcount (buildingadmin+; server-enforced).
     - "safe" responses are SILENT: no toast, no sound (counters on Overview/Manage update on their own).
     - each new "help" response → red toast (top-right, stays until closed/clicked) + two-tone chime.
     - sidebar "Manage" link shows a pulsing red count while any help request is active.
     Names/floors appear only here, on the authenticated admin dashboard (RA 10173: authorized staff). */
  function initHelpAlerts() {
    var manageLink = document.querySelector('.sb-link[href="manage.html"]');
    if (!manageLink) return;
    var badge = document.createElement('span');
    badge.className = 'sb-badge'; badge.hidden = true; badge.setAttribute('aria-live', 'polite');
    manageLink.appendChild(badge);

    var stack = document.createElement('div');
    stack.className = 'help-toasts'; stack.setAttribute('aria-live', 'assertive');
    document.body.appendChild(stack);

    // session-scoped bookkeeping so page navigation neither re-chimes nor loses an un-acknowledged alert
    function loadSet(k) { try { return JSON.parse(sessionStorage.getItem(k) || '[]'); } catch (e) { return []; } }
    function saveSet(k, a) { try { sessionStorage.setItem(k, JSON.stringify(a.slice(-200))); } catch (e) {} }
    var ACK = 'safe_help_ack', CHIMED = 'safe_help_chimed';
    var acked = loadSet(ACK), chimed = loadSet(CHIMED);
    var shown = {};   // key -> toast element

    /* Web Audio chime: 880 Hz then 1175 Hz, ~300 ms total, no audio file.
       Browsers only allow sound after the first click/keypress on the page; until then the toast still shows. */
    var AC = window.AudioContext || window.webkitAudioContext, actx = null;
    function audio() { if (!AC) return null; try { actx = actx || new AC(); if (actx.state === 'suspended') actx.resume(); } catch (e) { actx = null; } return actx; }
    ['pointerdown', 'keydown'].forEach(function (ev) { document.addEventListener(ev, audio, { passive: true }); });
    function tone(ctx, freq, start, dur) {
      var o = ctx.createOscillator(), g = ctx.createGain();
      o.type = 'sine'; o.frequency.value = freq;
      g.gain.setValueAtTime(0.0001, start);
      g.gain.exponentialRampToValueAtTime(0.28, start + 0.012);
      g.gain.exponentialRampToValueAtTime(0.0001, start + dur);
      o.connect(g); g.connect(ctx.destination);
      o.start(start); o.stop(start + dur + 0.02);
    }
    function chime() {
      var ctx = audio(); if (!ctx) return;
      var t = ctx.currentTime + 0.02;
      tone(ctx, 880, t, 0.15);
      tone(ctx, 1175, t + 0.15, 0.15);
    }

    function keyOf(p) { return String(p.student_id || p.name || '?') + '|' + String(p.timestamp || ''); }
    function floorText(f) { f = String(f || '').trim(); if (!f) return 'Floor ?'; return /floor/i.test(f) ? f : 'Floor ' + f; }
    function ago(ts) {
      var t = Date.parse(ts); if (!t) return '';
      var s = Math.max(0, Math.round((Date.now() - t) / 1000));
      return s < 60 ? s + 's ago' : s < 3600 ? Math.round(s / 60) + ' min ago' : Math.round(s / 3600) + ' h ago';
    }
    function ack(key) {
      if (acked.indexOf(key) < 0) { acked.push(key); saveSet(ACK, acked); }
      var el = shown[key]; if (el) { el.remove(); delete shown[key]; }
    }
    function goToManage() {
      if (/manage\.html$/.test(location.pathname)) {
        var sec = $('hc-section'); if (sec) sec.scrollIntoView({ behavior: 'smooth', block: 'start' });
        var chip = document.querySelector('#hc-filters [data-f="help"]');
        if (chip && typeof window.setHcFilter === 'function') window.setHcFilter('help', chip);
      } else {
        window.location.href = 'manage.html#hc-section';
      }
    }
    function makeToast(p, key) {
      var el = document.createElement('div');
      el.className = 'help-toast'; el.setAttribute('role', 'alert'); el.tabIndex = 0;
      var body = document.createElement('div'); body.className = 'ht-body';
      var title = document.createElement('div'); title.className = 'ht-title';
      title.textContent = '🚨 EMERGENCY CALL: ' + (p.name || 'Unknown occupant') + ' · ' + floorText(p.floor) +
        (p.department && p.department !== '—' ? ' (' + p.department + ')' : '');
      var meta = document.createElement('div'); meta.className = 'ht-meta';
      meta.dataset.ts = p.timestamp || '';
      meta.textContent = 'Needs help · ' + ago(p.timestamp) + ' · tap to open Manage';
      body.appendChild(title); body.appendChild(meta);
      var x = document.createElement('button');
      x.type = 'button'; x.className = 'ht-x'; x.setAttribute('aria-label', 'Dismiss alert'); x.textContent = '×';
      x.addEventListener('click', function (e) { e.stopPropagation(); ack(key); });
      el.appendChild(body); el.appendChild(x);
      el.addEventListener('click', function () { ack(key); goToManage(); });
      el.addEventListener('keydown', function (e) { if (e.key === 'Enter') { ack(key); goToManage(); } });
      return el;
    }

    function poll() {
      fetch(API + '/pwa/headcount', { headers: { 'x-safe-token': ss('safe_token') || '' } })
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (d) {
          if (!d) return;
          var list = Array.isArray(d.list) ? d.list : [];
          var helps = list.filter(function (p) { return p && p.status === 'help'; });
          var n = Number.isFinite(+d.help) ? +d.help : helps.length;
          badge.hidden = n <= 0;
          badge.textContent = n > 0 ? String(n) : '';
          badge.setAttribute('aria-label', n + ' active help request' + (n === 1 ? '' : 's'));

          var active = {}, fresh = 0;
          helps.forEach(function (p) {
            var k = keyOf(p); active[k] = true;
            if (acked.indexOf(k) >= 0 || shown[k]) return;
            shown[k] = makeToast(p, k);
            stack.insertBefore(shown[k], stack.firstChild);
            if (chimed.indexOf(k) < 0) { chimed.push(k); fresh++; }
          });
          if (fresh) { saveSet(CHIMED, chimed); chime(); }
          // keep every toast until a person dismisses it; just mark ones the list no longer contains
          Object.keys(shown).forEach(function (k) {
            var el = shown[k];
            el.classList.toggle('stale', !active[k]);
            var meta = el.querySelector('.ht-meta');
            if (meta) meta.textContent = active[k]
              ? 'Needs help · ' + ago(meta.dataset.ts) + ' · tap to open Manage'
              : 'No longer in the active list (cleared or All Clear) · tap × to dismiss';
          });
        })
        .catch(function () {});
    }
    // Arriving from a toast on another page: Manage renders its lists asynchronously, so the
    // #hc-section anchor lands too early — re-scroll once content is in and show only help requests.
    if (/manage\.html$/.test(location.pathname) && location.hash === '#hc-section') {
      [600, 1600].forEach(function (ms) { setTimeout(goToManage, ms); });
    }

    poll();
    setInterval(poll, 5000);
  }

  function init() { initProfile(); initDrawer(); initStatus(); initHelpAlerts(); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
