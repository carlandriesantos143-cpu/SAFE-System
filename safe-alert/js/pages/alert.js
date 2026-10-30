/**
 * @file safe-alert/js/pages/alert.js
 * @description Earthquake alarm screen: siren, vibration and Duck-Cover-Hold steps. With ?guide=1 it is a silent safety guide.
 * Loaded by alert.html after the shared runtime (js/core/*.js). Classic script: functions used by
 * inline onclick handlers in the page stay global.
 */
Nav.requireProfile();
// ── Guide mode (Home → "Duck Cover Hold") ─────────────────────
// Opening the safety guide must NEVER look or sound like a real alarm.
const GUIDE = new URLSearchParams(location.search).get('guide') === '1';
if (GUIDE) {
  document.body.classList.add('guide-mode');
  document.querySelector('.alert-wrap').style.background = '#1A1D3B';   // fixed navy — theme vars invert in light mode
  document.documentElement.style.background = document.body.style.background = '#1A1D3B';
  document.getElementById('hero-title').innerHTML = 'SAFETY <br>GUIDE';
  document.getElementById('hero-title').classList.remove('shake');
  document.getElementById('hero-sub').textContent = 'No alarm right now. This is what to do when shaking starts.';
  document.querySelector('.eq-banner').removeAttribute('role');
  // Nothing to report outside an alarm: the check-in buttons are hidden by CSS (body.guide-mode), Exit Map stays.
  const pi = document.querySelector('.pulse-icon'); if (pi) pi.classList.remove('pulse-icon');
  try { const m = document.querySelector('meta[name="theme-color"]'); if (m) m.content = '#1A1D3B'; } catch (e) {}
  // The guide text above is longer than the alarm text: re-check that the Exit Map panel is fully on screen.
  if (window.ScreenFit) ScreenFit.refit();
}
// Already responded for THIS incident? Then don't restart the siren when the page reopens.
/**
 * True when this phone already responded (safe or help) for the open incident. Uses the shared
 * CheckIn state (server first, local flags offline), so an All Clear never leaves a stale "confirmed".
 * @param {object|null} ov Reply of GET /api/overview.
 * @param {object|null} st Reply of GET /api/pwa/status.
 * @returns {boolean}
 */
function alreadyConfirmed(ov, st) {
  const phase = CheckIn.resolve(ov, st).phase;
  return phase === 'safe' || phase === 'help';
}
// ── Alarm sound: shared Siren (js/core/siren.js), so Exit Map / Check-in resume it after navigation ──
/**
 * Starts the earthquake siren unless the occupant muted it for this incident.
 * @returns {function(): void|undefined} Function that stops it, or undefined when it did not start.
 */
function startAlarm() {
  return Siren.start('quake', localStorage.getItem(CheckIn.WINDOW_KEY) || 'live') ? () => Siren.stop() : undefined;
}

let stopAlarm = null;
window._stopAlarm = null;

/** Starts the siren and its vibration loop once (not in guide mode, after a confirmation, or while leaving the page). */
function tryStartAlarm() {
  if (stopAlarm || GUIDE || window._safeConfirmed || window._leaving) return;
  stopAlarm = startAlarm();   // Siren also runs the vibration loop (stopped with it: mute, check-in, MONITORING)
  window._stopAlarm = stopAlarm;
}

setTimeout(() => tryStartAlarm(), 300);
document.addEventListener('touchstart', tryStartAlarm, { once: true });
document.addEventListener('click', tryStartAlarm, { once: true });

// DCH step animation
let dchStep = 1;
const dchInterval = setInterval(() => {
  for (let i = 1; i <= 3; i++) {
    const el = document.getElementById(`dch-${i}`);
    if (el) el.className = `dch-step ${i === dchStep ? 'active' : 'dim'}`;
  }
  dchStep = dchStep >= 3 ? 1 : dchStep + 1;
}, 2000);   // 2 s per step, same rhythm as the Safety Guide (guide.html)

// Load initial event data once
/** Silences the alarm when this phone already confirmed safe for the current event. @returns {Promise<void>} */
async function loadEvent() {
  if (GUIDE) return;
  const [data, st] = await Promise.all([
    API.get('/overview'),
    API.get('/pwa/status?token=' + encodeURIComponent(DeviceToken.get())),
  ]);
  if (!data && !st) return;
  if (alreadyConfirmed(data, st)) {
    window._safeConfirmed = true;
    if (stopAlarm) { stopAlarm(); stopAlarm = null; }
    stopContinuousVibrate();
  }
}

// Load event data on page open
loadEvent();

// ── Direct check-in on this screen (js/core/triage.js): I Am Safe / I Need Help without leaving the alarm ──
// Responding silences this page's siren at once; the shared CheckIn state keeps it silent after a reload.
if (!GUIDE) {
  Triage.init({
    drill: false,
    onRespond: () => { if (stopAlarm) { stopAlarm(); stopAlarm = null; } window._stopAlarm = null; },
  });
}

// StatusPoller handles mode changes + keeps event data updated
StatusPoller.start(data => {
  const mode   = data?.sensor?.mode;
  if (!GUIDE) Triage.setOverview(data);
  if (GUIDE) {   // a real alarm while reading the guide → switch to the real alarm screen
    if (mode === 'EARTHQUAKE') location.href = 'alert.html';
    return;
  }
  // Stop alarm and go home if no longer earthquake
  if (mode && mode !== 'EARTHQUAKE') {
    if (stopAlarm) { stopAlarm(); stopAlarm = null; }
    stopContinuousVibrate();
    clearInterval(dchInterval);
  }
});

// Leaving the overlay (exit map / safety status / contacts): stop this page's siren + vibration first (the next page resumes it),
// and block the document-level click listener from restarting the siren on the same tap.
/**
 * Silences the alarm and opens another page. Used by onclick handlers.
 * @param {string} page Nav page key (exit, emergency).
 */
function leaveTo(page) {
  window._leaving = true;
  // Stop this page's siren before navigating; the next page's EmergencyStrip resumes it while the quake is live.
  if (stopAlarm) { stopAlarm(); stopAlarm = null; }
  stopContinuousVibrate();
  clearInterval(dchInterval);
  Nav.go(page);
}

lucide.createIcons();
