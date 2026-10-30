/**
 * @file safe-alert/js/pages/guide.js
 * @description Safety Guide (Home → "Duck, Cover, Hold"): calm, educational Duck / Cover / Hold On steps.
 * Separate from the alarm screen (alert.html) on purpose: this page loads no siren, vibration or triage code.
 * Loaded by guide.html after the shared runtime (js/core/*.js). Classic script.
 */

/** Returns to the previous page when it was inside the app, otherwise to Home. Used by an onclick handler. */
function goBack() {
  try {
    if (document.referrer && new URL(document.referrer).origin === location.origin && history.length > 1) { history.back(); return; }
  } catch (e) {}
  Nav.go('home');
}

// A REAL alarm still wins: StatusPoller opens alert.html (EARTHQUAKE) or drill.html (DRILL) when the mode changes.
// Nothing is rendered from the reply here; the guide stays the same whatever the sensor says.
StatusPoller.start(() => {});

if (window.lucide) lucide.createIcons();
