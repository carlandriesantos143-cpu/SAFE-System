/* SAFE — shared dashboard shell (sidebar + status header) for every dashboard page.
   Loaded with `defer` in <head>, after safe-guard.js. It never touches page logic:
   - Sidebar profile card + drop-up popover (Settings link is data-role="superadmin",
     so safe-guard.js strips it for Building Safety Officers).
   - Log out: clears the session and replace()s to login.html (no history entry).
   - "My Profile" item in that popover (every role): self-service password change in a modal,
     PUT /api/auth/profile/password (current password verified server-side).
   - window.safeModal: shared modal behaviour (Esc, backdrop, focus trap, focus return) used by
     My Profile and by the Settings Add/Edit User modals.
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


  /* ── Shared modal behaviour (.sx-modal) ──
     open(el|id, focusEl?)  shows it, locks page scroll, moves focus inside.
     close(el|id)           hides it, fires an "sx-close" event on the modal (pages reset fields there)
                            and returns focus to whatever opened it.
     Esc closes the top modal, a click on the dimmed backdrop closes it, Tab stays inside it. */
  var modalStack = [];
  var FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]):not([readonly]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';
  function asEl(m) { return typeof m === 'string' ? $(m) : m; }
  function focusables(m) {
    return Array.prototype.filter.call(m.querySelectorAll(FOCUSABLE), function (el) { return el.offsetParent !== null; });
  }
  function openModal(m, focusEl) {
    m = asEl(m);
    if (!m || m.classList.contains('show')) return;
    m._sxReturn = document.activeElement;
    m.classList.add('show');
    m.setAttribute('aria-hidden', 'false');
    modalStack.push(m);
    document.body.classList.add('sx-lock');
    var f = focusEl ? asEl(focusEl) : focusables(m)[0];
    if (f) setTimeout(function () { f.focus(); }, 0);
  }
  function closeModal(m) {
    m = asEl(m);
    if (!m || !m.classList.contains('show')) return;
    m.classList.remove('show');
    m.setAttribute('aria-hidden', 'true');
    modalStack = modalStack.filter(function (x) { return x !== m; });
    if (!modalStack.length) document.body.classList.remove('sx-lock');
    try { m.dispatchEvent(new CustomEvent('sx-close')); } catch (e) {}
    var r = m._sxReturn; m._sxReturn = null;
    if (r && document.contains(r) && typeof r.focus === 'function') r.focus();
  }
  document.addEventListener('keydown', function (e) {
    var top = modalStack[modalStack.length - 1];
    if (!top) return;
    if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); closeModal(top); return; }
    if (e.key === 'Tab') {
      var f = focusables(top);
      if (!f.length) return;
      var first = f[0], last = f[f.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      else if (!top.contains(document.activeElement)) { e.preventDefault(); first.focus(); }
    }
  }, true);
  document.addEventListener('mousedown', function (e) {
    if (e.target && e.target.classList && e.target.classList.contains('sx-modal') && e.target.classList.contains('show')) closeModal(e.target);
  });
  window.safeModal = { open: openModal, close: closeModal };

  /* Small toast for shell actions (the page's own #toast/showToast differ per page). */
  var shellToastTimer = null;
  function shellToast(msg, ok) {
    var t = $('shell-toast');
    if (!t) {
      t = document.createElement('div');
      t.id = 'shell-toast'; t.className = 'toast shell-toast';
      t.setAttribute('role', 'status'); t.setAttribute('aria-live', 'polite');
      document.body.appendChild(t);
    }
    t.textContent = msg;
    t.classList.toggle('err', ok === false);
    t.style.background = ok === false ? '#B91C1C' : '#0F172A';
    t.classList.add('show');
    clearTimeout(shellToastTimer);
    shellToastTimer = setTimeout(function () { t.classList.remove('show'); }, 4000);
  }

  /* ── My Profile (self-service, every signed-in admin) ──
     Username and role are shown read-only. Changing the password requires the current password;
     PUT /api/auth/profile/password verifies it server-side, rate-limits wrong guesses and signs
     the account out of its other sessions. Role or username changes stay with Super Admin
     (Settings → User Management). */
  var ICON_USER = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>';
  function passField(id, label, auto, placeholder) {
    return '<div class="field">' +
      '<label for="' + id + '">' + label + '</label>' +
      '<div class="sx-pass">' +
        '<input type="password" id="' + id + '" autocomplete="' + auto + '" placeholder="' + placeholder + '" aria-describedby="' + id + '-err"/>' +
        '<button type="button" class="sx-pass-toggle" data-toggle="' + id + '" aria-label="Show password">Show</button>' +
      '</div>' +
      '<div class="field-error" id="' + id + '-err" role="alert"></div>' +
    '</div>';
  }
  function buildProfileModal() {
    var m = document.createElement('div');
    m.className = 'sx-modal'; m.id = 'profile-modal'; m.setAttribute('aria-hidden', 'true');
    m.innerHTML =
      '<form class="sx-dialog" id="profile-form" role="dialog" aria-modal="true" aria-labelledby="profile-title" novalidate>' +
        '<div class="sx-head">' +
          '<div><h2 class="sx-title" id="profile-title">My Profile</h2>' +
          '<p class="sx-sub">Your account details. You can change your own password here.</p></div>' +
          '<button type="button" class="sx-x" aria-label="Close" data-close>&times;</button>' +
        '</div>' +
        '<div class="sx-body">' +
          '<div class="field"><label for="profile-username">Username</label>' +
            '<input type="text" id="profile-username" class="is-readonly" readonly tabindex="-1" autocomplete="username"/></div>' +
          '<div class="field"><label>Role</label>' +
            '<div class="sx-badge-row"><span class="badge" id="profile-role"><span class="dot"></span><span id="profile-role-txt"></span></span></div></div>' +
          '<div class="sx-section">Change password</div>' +
          passField('profile-cur', 'Current password', 'current-password', 'Enter your current password') +
          passField('profile-new', 'New password', 'new-password', 'At least 6 characters') +
          passField('profile-confirm', 'Confirm new password', 'new-password', 'Re-type the new password') +
          '<div class="field-hint" style="margin:-8px 0 16px;">Saving signs your account out on other devices. This session stays signed in.</div>' +
        '</div>' +
        '<div class="sx-foot">' +
          '<button type="button" class="btn btn-secondary" data-close>Cancel</button>' +
          '<button type="submit" class="btn btn-primary" id="profile-save">Update password</button>' +
        '</div>' +
      '</form>';
    document.body.appendChild(m);

    var ids = ['profile-cur', 'profile-new', 'profile-confirm'];
    function err(id, msg) {
      var e = $(id + '-err'), inp = $(id);
      e.textContent = msg || '';
      inp.classList.toggle('is-invalid', !!msg);
      inp.setAttribute('aria-invalid', msg ? 'true' : 'false');
    }
    function reset() {
      ids.forEach(function (id) { var i = $(id); i.value = ''; i.type = 'password'; err(id, ''); });
      Array.prototype.forEach.call(m.querySelectorAll('.sx-pass-toggle'), function (b) { b.textContent = 'Show'; b.setAttribute('aria-label', 'Show password'); });
      var s = $('profile-save'); s.disabled = false; s.textContent = 'Update password';
    }
    m.addEventListener('sx-close', reset);
    m.addEventListener('click', function (e) {
      var t = e.target.closest ? e.target.closest('[data-close],[data-toggle]') : null;
      if (!t) return;
      if (t.hasAttribute('data-close')) { closeModal(m); return; }
      var inp = $(t.getAttribute('data-toggle'));
      var show = inp.type === 'password';
      inp.type = show ? 'text' : 'password';
      t.textContent = show ? 'Hide' : 'Show';
      t.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
    });
    ids.forEach(function (id) { $(id).addEventListener('input', function () { err(id, ''); }); });

    $('profile-form').addEventListener('submit', function (ev) {
      ev.preventDefault();
      var save = $('profile-save');
      if (save.disabled) return;
      var cur = $('profile-cur').value, nw = $('profile-new').value, cf = $('profile-confirm').value;
      ids.forEach(function (id) { err(id, ''); });
      var bad = null;
      if (!cur) { err('profile-cur', 'Enter your current password.'); bad = bad || 'profile-cur'; }
      if (!nw) { err('profile-new', 'Enter a new password.'); bad = bad || 'profile-new'; }
      else if (nw.length < 6) { err('profile-new', 'Use at least 6 characters.'); bad = bad || 'profile-new'; }
      else if (cur && nw === cur) { err('profile-new', 'Choose a password different from the current one.'); bad = bad || 'profile-new'; }
      if (nw && cf !== nw) { err('profile-confirm', 'Passwords do not match.'); bad = bad || 'profile-confirm'; }
      if (bad) { $(bad).focus(); return; }

      save.disabled = true; save.textContent = 'Updating…';
      fetch(API + '/auth/profile/password', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'x-safe-token': ss('safe_token') || '' },
        body: JSON.stringify({ currentPassword: cur, newPassword: nw, confirmPassword: cf })
      })
        .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { return { s: r.status, j: j || {} }; }); })
        .then(function (res) {
          if (res.s === 200 && res.j.success) {
            closeModal(m);
            shellToast('✓ Password updated' + (res.j.revoked ? '. Signed out of ' + res.j.revoked + ' other session' + (res.j.revoked === 1 ? '' : 's') + '.' : '.'));
            return;
          }
          if (res.s === 401) { logout(); return; }               // session expired
          save.disabled = false; save.textContent = 'Update password';
          var msg = res.j.message || 'Could not update the password.';
          var code = res.j.code;
          var target = (code === 'invalid_current_password' || code === 'too_many_attempts') ? 'profile-cur'
                     : code === 'confirm_mismatch' ? 'profile-confirm' : 'profile-new';
          if (code === 'invalid_current_password') $('profile-cur').value = '';
          err(target, msg);
          $(target).focus();
        })
        .catch(function () {
          save.disabled = false; save.textContent = 'Update password';
          shellToast('✗ Server unreachable. Try again.', false);
        });
    });
    return m;
  }
  function openProfile() {
    var m = $('profile-modal') || buildProfileModal();
    var role = ss('safe_role') || 'superadmin';
    $('profile-username').value = ss('safe_user') || '';
    $('profile-role').className = 'badge ' + (role === 'superadmin' ? 'orange' : 'info');
    $('profile-role-txt').textContent = role === 'superadmin' ? 'Super Admin (IT)' : role === 'buildingadmin' ? 'Building Safety Officer / Security' : role;
    openModal(m, $('profile-cur'));
    m._sxReturn = $('profile-card');                         // the menu item itself is hidden once the popover closes
  }
  window.safeOpenProfile = openProfile;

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

    // "My Profile" goes first in the menu on every page (one source here, not 7 copies of markup)
    if (!$('pp-profile')) {
      var item = document.createElement('button');
      item.type = 'button'; item.id = 'pp-profile';
      item.className = 'pp-item'; item.setAttribute('role', 'menuitem');
      item.innerHTML = ICON_USER + 'My Profile';
      var firstItem = pop.querySelector('.pp-item');
      if (firstItem) pop.insertBefore(item, firstItem); else pop.appendChild(item);
      item.addEventListener('click', function (e) {
        e.stopPropagation();
        setPop(false);
        document.body.classList.remove('sb-open');            // close the mobile drawer behind the modal
        var t = $('sb-toggle'); if (t) t.setAttribute('aria-expanded', 'false');
        openProfile();
      });
    }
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

  /* ── Shared All-Clear (Overview + Manage use the same sequence) ──
     1. Read the current mode (or use the one the caller already knows).
     2. If a drill is running, stop it first (POST /api/cmd/drill {active:false}); abort if that fails,
        so phones never get "All Clear" while the sensor is still in DRILL.
     3. POST /api/pwa/allclear (notifies every phone and clears the roll call).
     Resolves to { success, message? } like the existing endpoints. */
  function postJSON(path, body) {
    return fetch(API + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-safe-token': ss('safe_token') || '' },
      body: JSON.stringify(body || {})
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (d) {
        if (!r.ok && d.success === undefined) d = { success: false, message: d.error || ('HTTP ' + r.status) };
        return d;
      });
    });
  }
  function readMode() {
    return fetch(API + '/overview', { headers: { 'x-safe-token': ss('safe_token') || '' } })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (ov) { return String((ov && ov.sensor && ov.sensor.mode) || '').toUpperCase(); })
      .catch(function () { return ''; });
  }
  window.safeAllClear = function (knownMode) {
    var modeP = knownMode != null ? Promise.resolve(String(knownMode).toUpperCase()) : readMode();
    return modeP.then(function (mode) {
      if (mode !== 'DRILL') return null;
      return postJSON('/cmd/drill', { active: false });
    }).then(function (stop) {
      if (stop && !stop.success) return stop;
      return postJSON('/pwa/allclear', {});
    });
  };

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
          if (m === 'EARTHQUAKE') return setState('is-alarm', 'Earthquake alarm active', 'crit');
          if (m === 'DRILL') return setState('is-drill', 'Drill in progress', 'warn');
          if (m === 'CALIBRATING') return setState('is-cal', 'Calibrating sensor', 'ok');
          setState('', 'System normal \u00b7 Monitoring', 'ok');
        })
        .catch(function () { setState('off', 'Server unreachable', ''); });
    }
    function pollNode() {
      if (!node || !window.SAFE_IS_SA) return;            // node ID is Super Admin detail; BSO never requests diagnostics here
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
    stack.hidden = true;
    /* Alert strip, not a floating overlay: it sits in the page flow directly under the status header,
       so it pushes the content down and never covers a button (Export CSV, quick actions, All-Clear). */
    var hdr = document.querySelector('.app-main > .app-header');
    if (hdr) hdr.insertAdjacentElement('afterend', stack); else document.body.appendChild(stack);

    // session-scoped bookkeeping so page navigation neither re-chimes nor loses an un-acknowledged alert
    function loadSet(k) { try { return JSON.parse(sessionStorage.getItem(k) || '[]'); } catch (e) { return []; } }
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
      queue = queue.filter(function (q) { return q.key !== key; });
      render();                                   // next queued request slides into the freed slot
    }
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

  function init() { initProfile(); initDrawer(); initStatus(); initHelpAlerts(); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
