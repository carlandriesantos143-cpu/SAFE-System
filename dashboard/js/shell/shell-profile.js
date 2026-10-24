/**
 * @file dashboard/js/shell/shell-profile.js
 * @description Sidebar profile card, account popover and the My Profile modal (self-service password change, PUT /api/auth/profile/password).
 * Part of the dashboard shell (formerly safe-shell.js), loaded with `defer` on every dashboard page in this order:
 * shell-core → shell-profile → shell-status → shell-help-alerts → shell-init.
 * Shared private helpers travel in window.__safeShell (internal; pages use window.safeModal, safeOpenProfile,
 * safeAllClear, safeGoToTriage and safeShellLogout as before).
 */
(function () {
  'use strict';
  var S = window.__safeShell;
  var $ = S.$, API = S.API, ss = S.ss, logout = S.logout, openModal = S.openModal, closeModal = S.closeModal, shellToast = S.shellToast;
  /* ── My Profile (self-service, every signed-in admin) ──
     Username and role are shown read-only. Changing the password requires the current password;
     PUT /api/auth/profile/password verifies it server-side, rate-limits wrong guesses and signs
     the account out of its other sessions. Role or username changes stay with Super Admin
     (Settings → User Management). */
  var ICON_USER = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>';
  /**
   * HTML for one password field with a Show/Hide toggle and an inline error slot.
   * @param {string} id
   * @param {string} label
   * @param {string} auto        autocomplete value.
   * @param {string} placeholder
   * @returns {string}
   */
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
  /**
   * Creates the My Profile modal once and wires validation and the password-change request
   * (a 401 reply signs the user out).
   * @returns {HTMLElement} The modal element.
   */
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
    /**
     * Shows or clears a field error.
     * @param {string} id
     * @param {string} [msg]
     */
    function err(id, msg) {
      var e = $(id + '-err'), inp = $(id);
      e.textContent = msg || '';
      inp.classList.toggle('is-invalid', !!msg);
      inp.setAttribute('aria-invalid', msg ? 'true' : 'false');
    }
    /** Clears every field and error when the modal closes. */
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
  /** Opens My Profile with the signed-in username and role (also exposed as window.safeOpenProfile). */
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

  /** Fills the sidebar profile card and wires its popover (My Profile, Log out). */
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

    /**
     * @param {boolean} open Show or hide the account popover.
     */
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
  S.initProfile = initProfile;
})();
