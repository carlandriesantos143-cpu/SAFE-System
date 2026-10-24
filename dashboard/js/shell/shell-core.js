/**
 * @file dashboard/js/shell/shell-core.js
 * @description Shell helpers: element lookup, API base URL, session read, logout, shared modal behaviour (window.safeModal) and the shell toast.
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

  /** Clears the admin session keys and opens login.html without a history entry. */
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
    if (e.target && e.target.classList && e.target.classList.contains('sx-modal') && e.target.classList.contains('show')) closeModal(e.target);
  });
  window.safeModal = { open: openModal, close: closeModal };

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
    t.classList.toggle('err', ok === false);
    t.style.background = ok === false ? '#B91C1C' : '#0F172A';
    t.classList.add('show');
    clearTimeout(shellToastTimer);
    shellToastTimer = setTimeout(function () { t.classList.remove('show'); }, 4000);
  }
  window.__safeShell = { $: $, API: API, ss: ss, logout: logout, openModal: openModal, closeModal: closeModal, shellToast: shellToast };
})();
