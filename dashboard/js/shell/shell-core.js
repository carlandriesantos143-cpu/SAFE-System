/**
 * @file dashboard/js/shell/shell-core.js
 * @description Shell helpers: element lookup, API base URL, session read, logout, shared modal behaviour (window.safeModal), the Promise dialogs
 * (window.showCustomConfirm / window.showCustomAlert) and the shell toast (window.safeToast).
 * Part of the dashboard shell (formerly safe-shell.js), loaded with `defer` on every dashboard page in this order:
 * shell-core → shell-profile → shell-status → shell-help-alerts → shell-init.
 * Shared private helpers travel in window.__safeShell (internal; pages use window.safeModal, safeOpenProfile,
 * safeAllClear, safeGoToTriage and safeShellLogout as before).
 */
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var API = window.location.hostname === 'localhost'
    ? 'http://localhost:8080/api'
    : 'https://' + window.location.hostname + '/api';

  /**
   * Reads a sessionStorage value (null when storage is blocked).
   * @param {string} k
   * @returns {string|null}
   */
  function ss(k) { try { return sessionStorage.getItem(k); } catch (e) { return null; } }

  /** Clears the admin session keys and opens /dashboard/login without a history entry. */
  function logout() {
    try {
      ['safe_token', 'safe_role', 'safe_user', 'safe_email'].forEach(function (k) { sessionStorage.removeItem(k); });
    } catch (e) {}
    window.location.replace('/dashboard/login');
  }
  window.safeShellLogout = logout;


  /* ── Shared modal behaviour (.sx-modal) ──
     open(el|id, focusEl?)  shows it, locks page scroll, moves focus inside.
     close(el|id)           hides it, fires an "sx-close" event on the modal (pages reset fields there)
                            and returns focus to whatever opened it.
     Esc closes the top modal, a click on the dimmed backdrop closes it, Tab stays inside it. */
  var modalStack = [];
  var FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]):not([readonly]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';
  /**
   * @param {string|HTMLElement} m Element or its id.
   * @returns {HTMLElement|null}
   */
  function asEl(m) { return typeof m === 'string' ? $(m) : m; }
  /**
   * Visible focusable elements inside a modal.
   * @param {HTMLElement} m
   * @returns {HTMLElement[]}
   */
  function focusables(m) {
    return Array.prototype.filter.call(m.querySelectorAll(FOCUSABLE), function (el) { return el.offsetParent !== null; });
  }
  /**
   * Opens a .sx-modal: locks page scroll and moves focus inside.
   * @param {string|HTMLElement} m Modal or its id.
   * @param {string|HTMLElement} [focusEl] Element to focus first.
   */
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
  /**
   * Closes a .sx-modal, fires "sx-close" on it and returns focus to the opener.
   * @param {string|HTMLElement} m Modal or its id.
   */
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
    var t = e.target;
    if (t && t.classList && t.classList.contains('sx-modal') && t.classList.contains('show') && !t.hasAttribute('data-sx-static')) closeModal(t);
  });
  window.safeModal = { open: openModal, close: closeModal };

  /* ── Promise-based dialogs (replace window.alert / window.confirm on every dashboard page) ──
     showCustomConfirm({ title, message, confirmText?, cancelText?, type?: 'standard'|'warning'|'danger' }) → Promise<boolean>
     showCustomAlert({ title, message, okText?, type?: 'info'|'warning'|'error'|'success', dismissible? }) → Promise<true>
     One shared #sx-dialog is built on first use and runs through openModal/closeModal (focus trap, Esc, focus return).
     Esc, Cancel and a backdrop click answer false (an alert can opt out of backdrop dismissal). Danger and warning
     dialogs focus Cancel, the safe choice; all others focus the primary button. Calls made while a dialog is open wait their turn.
     Text is set with textContent only (never HTML); newlines in message are kept. */
  var DLG_ICONS = {
    info:    '<circle cx="12" cy="12" r="9"/><path d="M12 11v5"/><path d="M12 8h.01"/>',
    success: '<circle cx="12" cy="12" r="9"/><path d="m8 12 3 3 5-6"/>',
    warning: '<path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
    error:   '<circle cx="12" cy="12" r="9"/><path d="m15 9-6 6"/><path d="m9 9 6 6"/>',
    danger:  '<path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M19 6l-1 14H6L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/>',
    standard:'<circle cx="12" cy="12" r="9"/><path d="M9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3"/><path d="M12 17h.01"/>'
  };
  var dlgQueue = Promise.resolve();
  /** @returns {HTMLElement} The shared dialog, created on first use. */
  function dialogEl() {
    var m = $('sx-dialog');
    if (m) return m;
    m = document.createElement('div');
    m.className = 'sx-modal sx-dlg-modal';
    m.id = 'sx-dialog';
    m.setAttribute('aria-hidden', 'true');
    m.innerHTML =
      '<div class="sx-dialog sx-dlg" role="alertdialog" aria-modal="true" aria-labelledby="sx-dlg-title" aria-describedby="sx-dlg-msg">' +
        '<div class="sx-dlg-main">' +
          '<div class="sx-dlg-icon" aria-hidden="true"><svg viewBox="0 0 24 24" id="sx-dlg-svg"></svg></div>' +
          '<div class="sx-dlg-text"><h2 class="sx-title" id="sx-dlg-title"></h2><p class="sx-dlg-msg" id="sx-dlg-msg"></p></div>' +
        '</div>' +
        '<div class="sx-foot">' +
          '<button type="button" class="btn btn-secondary" id="sx-dlg-cancel" data-answer="no"></button>' +
          '<button type="button" class="btn btn-primary" id="sx-dlg-ok" data-answer="yes"></button>' +
        '</div>' +
      '</div>';
    document.body.appendChild(m);
    return m;
  }
  /**
   * Shows the shared dialog once the previous one has closed.
   * @param {{kind:'confirm'|'alert', type:string, title:string, message:string, okText:string, cancelText?:string, dismissible:boolean}} o
   * @returns {Promise<boolean>}
   */
  function runDialog(o) {
    var p = dlgQueue.then(function () {
      return new Promise(function (resolve) {
        var m = dialogEl();
        var ok = $('sx-dlg-ok'), cancel = $('sx-dlg-cancel');
        m.querySelector('.sx-dlg').setAttribute('data-type', o.type);
        $('sx-dlg-svg').innerHTML = DLG_ICONS[o.type] || DLG_ICONS.info;
        $('sx-dlg-title').textContent = o.title;
        $('sx-dlg-msg').textContent = o.message;
        ok.textContent = o.okText;
        ok.className = 'btn ' + (o.type === 'danger' ? 'btn-danger' : o.type === 'warning' ? 'sx-btn-warn' : 'btn-primary');
        cancel.hidden = o.kind !== 'confirm';
        cancel.textContent = o.cancelText || 'Cancel';
        if (o.dismissible) m.removeAttribute('data-sx-static'); else m.setAttribute('data-sx-static', '');
        var answer = o.kind === 'alert';   // an alert resolves true however it is closed
        function onClick(e) {
          var b = e.target.closest && e.target.closest('[data-answer]');
          if (!b) return;
          answer = o.kind === 'alert' ? true : b.getAttribute('data-answer') === 'yes';
          closeModal(m);
        }
        function onClose() { m.removeEventListener('click', onClick); resolve(answer); }
        m.addEventListener('click', onClick);
        m.addEventListener('sx-close', onClose, { once: true });
        openModal(m, o.kind === 'confirm' && (o.type === 'danger' || o.type === 'warning') ? cancel : ok);
      });
    });
    dlgQueue = p.catch(function () {});
    return p;
  }
  /**
   * Styled replacement for window.confirm.
   * @param {{title?:string, message?:string, confirmText?:string, cancelText?:string, type?:'standard'|'warning'|'danger'}} o
   * @returns {Promise<boolean>} true only when the confirm button was chosen.
   */
  window.showCustomConfirm = function (o) {
    o = o || {};
    var type = o.type === 'danger' || o.type === 'warning' ? o.type : 'standard';
    return runDialog({ kind: 'confirm', type: type, title: o.title || 'Are you sure?',
      message: o.message || '', okText: o.confirmText || (type === 'danger' ? 'Delete' : 'Confirm'), cancelText: o.cancelText,
      dismissible: true });
  };
  /**
   * Styled replacement for window.alert.
   * @param {{title?:string, message?:string, okText?:string, type?:'info'|'warning'|'error'|'success', dismissible?:boolean}} o
   * @returns {Promise<boolean>} Always true, once the dialog closes.
   */
  window.showCustomAlert = function (o) {
    o = o || {};
    var type = DLG_ICONS[o.type] && o.type !== 'danger' && o.type !== 'standard' ? o.type : 'info';
    return runDialog({ kind: 'alert', type: type, title: o.title || 'Notice', message: o.message || '',
      okText: o.okText || 'OK', dismissible: o.dismissible !== false });
  };

  /* Small toast for shell actions (the page's own #toast/showToast differ per page). */
  var shellToastTimer = null;
  /**
   * Small status toast for shell actions.
   * @param {string} msg
   * @param {boolean} [ok] false = error styling.
   */
  function shellToast(msg, ok) {
    var t = $('shell-toast');
    if (!t) {
      t = document.createElement('div');
      t.id = 'shell-toast'; t.className = 'toast shell-toast';
      t.setAttribute('role', 'status'); t.setAttribute('aria-live', 'polite');
      document.body.appendChild(t);
    }
    t.textContent = msg;
    t.classList.toggle('err', ok === false);   // colours come from .toast / .toast.err (theme tokens)
    t.classList.add('show');
    clearTimeout(shellToastTimer);
    shellToastTimer = setTimeout(function () { t.classList.remove('show'); }, 4000);
  }
  window.safeToast = shellToast;   // pages without their own showToast (Events, Reports)
  window.__safeShell = { $: $, API: API, ss: ss, logout: logout, openModal: openModal, closeModal: closeModal, shellToast: shellToast };
})();