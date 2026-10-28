/**
 * @file dashboard/js/shell/shell-init.js
 * @description Starts the dashboard shell once the page is parsed.
 * Part of the dashboard shell (formerly safe-shell.js), loaded with `defer` on every dashboard page in this order:
 * shell-core → shell-profile → shell-status → shell-help-alerts → shell-init.
 * Shared private helpers travel in window.__safeShell (internal; pages use window.safeModal, safeOpenProfile,
 * safeAllClear, safeGoToTriage and safeShellLogout as before).
 */
(function () {
  'use strict';
  var S = window.__safeShell;
  var initProfile = S.initProfile, initDrawer = S.initDrawer, initStatus = S.initStatus, initHelpAlerts = S.initHelpAlerts;
  /** Starts the profile card, drawer, status header and help alerts (+ the All-Clear incident gate where a page has the button). */
  function init() {
    initProfile(); initDrawer(); initStatus(); initHelpAlerts();
    if (S.initIncident && document.querySelector('#qa-allclear, #inc-allclear')) S.initIncident();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
