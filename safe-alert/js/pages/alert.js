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
  document.getElementById('hero-title').innerHTML = 'SAFETY<br>GUIDE';
  document.getElementById('hero-title').classList.remove('shake');
  document.getElementById('hero-sub').textContent = 'No alarm right now. This is what to do when shaking starts.';
  document.querySelector('.eq-banner').removeAttribute('role');
  document.getElementById('btn-status').style.display = 'none';   // nothing to report outside an alarm
  const ex = document.getElementById('btn-exit'); if (ex) { ex.style.color = '#0F172A'; ex.querySelector('i,svg')?.setAttribute('style', 'stroke:#0F172A;'); }
  const pi = document.querySelector('.pulse-icon'); if (pi) pi.classList.remove('pulse-icon');
  try { const m = document.querySelector('meta[name="theme-color"]'); if (m) m.content = '#1A1D3B'; } catch (e) {}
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
// ── Alarm sound ───────────────────────────────────────────────
/**
 * Starts the two-tone siren (Web Audio) for up to 30 s.
 * @returns {function(): void|undefined} Function that stops it, or undefined when audio is unavailable.
 */
function startAlarm() {
  try {
    const ctx     = new (window.AudioContext || window.webkitAudioContext)();
    let   running = true;

    function beep() {
      if (!running) return;
      const osc  = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.type = 'square';
      osc.frequency.setValueAtTime(880, ctx.currentTime);
      osc.frequency.setValueAtTime(660, ctx.currentTime + 0.3);
      gain.gain.setValueAtTime(0.8, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.6);
      osc.start(ctx.currentTime);
      osc.stop(ctx.currentTime + 0.6);
      setTimeout(beep, 800);
    }

    beep();
    setTimeout(() => { running = false; ctx.close(); }, 30000);
    return () => { running = false; ctx.close(); };
  } catch(e) {
    console.warn('[ALARM] Audio error:', e.message);
  }
}

let stopAlarm = null;
window._stopAlarm = null;

/** Starts siren + vibration once (not in guide mode, after a confirmation, or while leaving the page). */
function tryStartAlarm() {
  if (stopAlarm || GUIDE || window._safeConfirmed || window._leaving) return;
  startContinuousVibrate([300, 100, 300, 100, 300]);
  stopAlarm = startAlarm();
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
}, 2500);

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

// StatusPoller handles mode changes + keeps event data updated
StatusPoller.start(data => {
  const mode   = data?.sensor?.mode;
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

// Leaving the overlay (exit map / safety status / contacts): silence siren + vibration first,
// and block the document-level click listener from restarting the siren on the same tap.
/**
 * Silences the alarm and opens another page. Used by onclick handlers.
 * @param {string} page Nav page key (exit, iamsafe, emergency).
 */
function leaveTo(page) {
  window._leaving = true;
  if (stopAlarm) { stopAlarm(); stopAlarm = null; }
  stopContinuousVibrate();
  clearInterval(dchInterval);
  Nav.go(page);
}

lucide.createIcons();
