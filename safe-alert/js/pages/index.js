/**
 * @file safe-alert/js/pages/index.js
 * @description Splash screen: opens Home when a profile exists, otherwise Sign In (after 1.8 s).
 * Loaded by index.html after the shared runtime (js/core/*.js). Classic script: functions used by
 * inline onclick handlers in the page stay global.
 */
window.addEventListener('load', () => {
  setTimeout(() => {
    if (!Profile.exists()) {
      window.location.href = 'register.html';
    } else {
      window.location.href = 'home.html';
    }
  }, 1800);
});
