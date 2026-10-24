/**
 * @file dashboard/js/shell/shell-help-alerts.js
 * @description "I Need Help" triage alerts on every dashboard page: red toast strip, chime and the sidebar Manage badge.
 * Part of the dashboard shell (formerly safe-shell.js), loaded with `defer` on every dashboard page in this order:
 * shell-core → shell-profile → shell-status → shell-help-alerts → shell-init.
 * Shared private helpers travel in window.__safeShell (internal; pages use window.safeModal, safeOpenProfile,
 * safeAllClear, safeGoToTriage and safeShellLogout as before).
 * Polls GET /api/pwa/headcount every 5 s (Building Safety Officer or higher; enforced by the server).
 */
(function () {
  'use strict';
  var S = window.__safeShell;
  var $ = S.$, API = S.API, ss = S.ss;
  /* ── "I Need Help" triage alerts (every dashboard page) ──
     Polls the existing admin route GET /api/pwa/headcount (buildingadmin+; server-enforced).
     - "safe" responses are SILENT: no toast, no sound (counters on Overview/Manage update on their own).
     - each new "help" response → red toast (top-right, stays until closed/clicked) + two-tone chime.
     - sidebar "Manage" link shows a pulsing red count while any help request is active.
     Names/floors appear only here, on the authenticated admin dashboard (RA 10173: authorized staff). */
  /** Creates the alert strip and badge, then polls for help requests. */
  function initHelpAlerts() {
    var manageLink = document.querySelector('.sb-link[href="manage.html"]');
    if (!manageLink) return;
    var badge = document.createElement('span');
    badge.className = 'sb-badge'; badge.hidden = true; badge.setAttribute('aria-live', 'polite');
    manageLink.appendChild(badge);

    var stack = document.createElement('div');
    stack.className = 'help-toasts'; stack.setAttribute('aria-live', 'assertive');
    stack.hidden = true;
    /* Alert strip, not a floating overlay: it sits in the page flow directly under the status header,
       so it pushes the content down and never covers a button (Export CSV, quick actions, All-Clear). */
    var hdr = document.querySelector('.app-main > .app-header');
    if (hdr) hdr.insertAdjacentElement('afterend', stack); else document.body.appendChild(stack);

    // session-scoped bookkeeping so page navigation neither re-chimes nor loses an un-acknowledged alert
    /**
     * @param {string} k sessionStorage key.
     * @returns {string[]}
     */
    function loadSet(k) { try { return JSON.parse(sessionStorage.getItem(k) || '[]'); } catch (e) { return []; } }
    /**
     * Saves the last 200 keys.
     * @param {string} k
     * @param {string[]} a
     */
    function saveSet(k, a) { try { sessionStorage.setItem(k, JSON.stringify(a.slice(-200))); } catch (e) {} }
    var ACK = 'safe_help_ack', CHIMED = 'safe_help_chimed';
    var acked = loadSet(ACK), chimed = loadSet(CHIMED);
    /* Stack cap: at most MAX_VISIBLE toasts on screen (oldest unanswered request first, FIFO triage).
       Every other active, not-dismissed request is folded into ONE "+N more" pill, so 50 simultaneous
       help calls never cover the dashboard. Dismissing a toast pulls the next queued request into view;
       resolved requests (removed / Clear list / All Clear) drop out and the stack resets. */
    var MAX_VISIBLE = 2;
    var shown = {};   // key -> toast element (visible ones only)
    var queue = [];   // active, not-dismissed requests, oldest first: [{ key, p }]
    var more = document.createElement('button');
    more.type = 'button'; more.className = 'help-more'; more.hidden = true;
    more.addEventListener('click', function () { goToManage(); });
    stack.appendChild(more);

    /* Web Audio chime: 880 Hz then 1175 Hz, ~300 ms total, no audio file.
       Browsers only allow sound after the first click/keypress on the page; until then the toast still shows. */
    var AC = window.AudioContext || window.webkitAudioContext, actx = null;
    /** @returns {AudioContext|null} Shared audio context (browsers allow sound only after a user gesture). */
    function audio() { if (!AC) return null; try { actx = actx || new AC(); if (actx.state === 'suspended') actx.resume(); } catch (e) { actx = null; } return actx; }
    ['pointerdown', 'keydown'].forEach(function (ev) { document.addEventListener(ev, audio, { passive: true }); });
    /**
     * Plays one sine tone.
     * @param {AudioContext} ctx
     * @param {number} freq  Hz.
     * @param {number} start Start time (s).
     * @param {number} dur   Duration (s).
     */
    function tone(ctx, freq, start, dur) {
      var o = ctx.createOscillator(), g = ctx.createGain();
      o.type = 'sine'; o.frequency.value = freq;
      g.gain.setValueAtTime(0.0001, start);
      g.gain.exponentialRampToValueAtTime(0.28, start + 0.012);
      g.gain.exponentialRampToValueAtTime(0.0001, start + dur);
      o.connect(g); g.connect(ctx.destination);
      o.start(start); o.stop(start + dur + 0.02);
    }
    /** Two-tone chime for a new help request. */
    function chime() {
      var ctx = audio(); if (!ctx) return;
      var t = ctx.currentTime + 0.02;
      tone(ctx, 880, t, 0.15);
      tone(ctx, 1175, t + 0.15, 0.15);
    }

    /**
     * @param {object} p Headcount record.
     * @returns {string} Stable key (ID + timestamp).
     */
    function keyOf(p) { return String(p.student_id || p.name || '?') + '|' + String(p.timestamp || ''); }
    /**
     * @param {string} f
     * @returns {string} "2nd Floor" / "Floor 2" / "Floor ?".
     */
    function floorText(f) { f = String(f || '').trim(); if (!f) return 'Floor ?'; return /floor/i.test(f) ? f : 'Floor ' + f; }
    /**
     * @param {string} ts
     * @returns {string} "12s ago", "3 min ago", "1 h ago" or "".
     */
    function ago(ts) {
      var t = Date.parse(ts); if (!t) return '';
      var s = Math.max(0, Math.round((Date.now() - t) / 1000));
      return s < 60 ? s + 's ago' : s < 3600 ? Math.round(s / 60) + ' min ago' : Math.round(s / 3600) + ' h ago';
    }
    /**
     * Hides one alert on this screen (the request stays open in Manage).
     * @param {string} key
     */
    function ack(key) {
      if (acked.indexOf(key) < 0) { acked.push(key); saveSet(ACK, acked); }
      queue = queue.filter(function (q) { return q.key !== key; });
      render();                                   // next queued request slides into the freed slot
    }
    /** Shows the oldest requests (max 2) and folds the rest into a "+N more" pill. */
    function render() {
      var visible = queue.slice(0, MAX_VISIBLE), keep = {};
      visible.forEach(function (q, i) {
        keep[q.key] = true;
        var el = shown[q.key] || (shown[q.key] = makeToast(q.p, q.key));
        var meta = el.querySelector('.ht-meta');
        if (meta) meta.textContent = 'Needs help · ' + ago(q.p.timestamp) + ' · tap to open the Incident list';
        if (stack.children[i] !== el) stack.insertBefore(el, stack.children[i] || more);
      });
      Object.keys(shown).forEach(function (k) { if (!keep[k]) { shown[k].remove(); delete shown[k]; } });
      var extra = queue.length - visible.length;
      more.hidden = extra <= 0;
      stack.hidden = !visible.length && extra <= 0;            // no empty strip when nothing is open
      more.textContent = extra > 0 ? '+' + extra + ' more help request' + (extra === 1 ? '' : 's') + ' · View all in Incident' : '';
      more.setAttribute('aria-label', extra + ' more active help requests. Open the Incident list.');
    }
    /** Opens Manage → Incident filtered to help requests (also exposed as window.safeGoToTriage). */
    function goToManage() {
      if (/manage\.html$/.test(location.pathname)) {
        if (typeof window.safeManageTab === 'function') window.safeManageTab('incident');
        var sec = $('hc-section'); if (sec) sec.scrollIntoView({ behavior: 'smooth', block: 'start' });
        var chip = document.querySelector('#hc-filters [data-f="help"]');
        if (chip && typeof window.setHcFilter === 'function') window.setHcFilter('help', chip);
      } else {
        window.location.href = 'manage.html#incident';
      }
    }
    window.safeGoToTriage = goToManage;
    /**
     * Builds one alert toast.
     * @param {object} p   Headcount record.
     * @param {string} key
     * @returns {HTMLElement}
     */
    function makeToast(p, key) {
      var el = document.createElement('div');
      el.className = 'help-toast'; el.setAttribute('role', 'alert'); el.tabIndex = 0;
      var body = document.createElement('div'); body.className = 'ht-body';
      var title = document.createElement('div'); title.className = 'ht-title';
      title.textContent = '🚨 EMERGENCY CALL: ' + (p.name || 'Unknown occupant') + ' · ' + floorText(p.floor) +
        (p.department && p.department !== '—' ? ' (' + p.department + ')' : '');
      var meta = document.createElement('div'); meta.className = 'ht-meta';
      meta.dataset.ts = p.timestamp || '';
      meta.textContent = 'Needs help · ' + ago(p.timestamp) + ' · tap to open the Incident list';
      body.appendChild(title); body.appendChild(meta);
      var x = document.createElement('button');
      x.type = 'button'; x.className = 'ht-x'; x.setAttribute('aria-label', 'Hide this alert on this screen (does not resolve the request)');
      x.title = 'Hide on this screen. The request stays open in Manage \u2192 Incident.'; x.textContent = '×';
      x.addEventListener('click', function (e) { e.stopPropagation(); ack(key); });
      el.appendChild(body); el.appendChild(x);
      el.addEventListener('click', function () { ack(key); goToManage(); });
      el.addEventListener('keydown', function (e) { if (e.key === 'Enter') { ack(key); goToManage(); } });
      return el;
    }

    /** Reads help requests, updates the badge, chimes once per new request and re-renders. */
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

          var fresh = 0;
          queue = helps
            .map(function (p) { return { key: keyOf(p), p: p }; })
            .filter(function (q) { return acked.indexOf(q.key) < 0; })
            .sort(function (a, b) { return (Date.parse(a.p.timestamp) || 0) - (Date.parse(b.p.timestamp) || 0); });
          queue.forEach(function (q) {                 // chime for every NEW request, queued ones included
            if (chimed.indexOf(q.key) < 0) { chimed.push(q.key); fresh++; }
          });
          if (fresh) { saveSet(CHIMED, chimed); chime(); }
          render();                                    // resolved / cleared requests drop out here
        })
        .catch(function () {});
    }
    // Arriving from a toast on another page: Manage renders its lists asynchronously, so the
    // #hc-section anchor lands too early — re-scroll once content is in and show only help requests.
    if (/manage\.html$/.test(location.pathname) && (location.hash === '#hc-section' || location.hash === '#incident')) {
      [600, 1600].forEach(function (ms) { setTimeout(goToManage, ms); });
    }

    poll();
    setInterval(poll, 5000);
  }
  S.initHelpAlerts = initHelpAlerts;
})();
