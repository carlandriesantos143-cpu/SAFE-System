/**
 * @file safe-alert/js/pages/drill.js
 * @description Drill screen: softer siren, vibration and Duck-Cover-Hold steps; returns Home when the drill ends.
 * Loaded by drill.html after the shared runtime (js/core/*.js). Classic script: functions used by
 * inline onclick handlers in the page stay global.
 */
Nav.requireProfile();

// ── Alarm sound: shared Siren, softer drill tone (js/core/siren.js) ──
/**
 * Starts the drill tone unless the occupant muted it for this incident.
 * @returns {function(): void|null} Function that stops it, or null when it did not start.
 */
function startAlarm() {
  return Siren.start('drill', localStorage.getItem(CheckIn.WINDOW_KEY) || 'live') ? () => Siren.stop() : null;
}

let stopAlarm    = null;
let alarmStarted = false;

/** Starts the drill tone and vibration once. */
function activateAlarm() {
  if (alarmStarted) return;
  alarmStarted = true;

  // Hide tap hint
  const hint = document.getElementById('tap-hint');
  if (hint) hint.style.display = 'none';

  // Already responded (tap on I Am Safe / I Need Help, or a check-in restored after a reload): stay silent.
  const sub = CheckIn.submission();
  if (window._safeConfirmed || (sub && sub.incident && sub.incident === localStorage.getItem(CheckIn.WINDOW_KEY))) return;

  // Start sound + vibration loop (shared Siren)
  stopAlarm = startAlarm();
}

// Verify mode before activating alarm (Supports DRILL and DRILL_MODE variants)
/** Starts the alarm only while the system is in a DRILL mode; otherwise returns Home. @returns {Promise<void>} */
async function checkAndActivate() {
  const data = await API.get('/overview');
  const mode = data?.sensor?.mode || '';
  
  if (mode.includes('DRILL') || !mode) {
    activateAlarm();
  } else {
    Nav.go('home');
  }
}

setTimeout(() => checkAndActivate(), 500);

// Fallback on user interaction
document.addEventListener('touchstart', () => activateAlarm(), { once: true });
document.addEventListener('click',      () => activateAlarm(), { once: true });

// DCH step animation
let dchStep = 1;
setInterval(() => {
  for (let i = 1; i <= 3; i++) {
    const el = document.getElementById(`dch-${i}`);
    if (el) el.className = `dch-step ${i === dchStep ? 'active' : 'dim'}`;
  }
  dchStep = dchStep >= 3 ? 1 : dchStep + 1;
}, 2000);   // 2 s per step, same rhythm as the Safety Guide (guide.html)

// StatusPoller — handles mode change to home safely matching any drill variant
StatusPoller.start(data => {
  const mode = data?.sensor?.mode || '';
  Triage.setOverview(data);
  if (mode && !mode.includes('DRILL')) {
    if (stopAlarm) { stopAlarm(); stopAlarm = null; }
    stopContinuousVibrate();
  }
});

// ── Direct check-in on this screen (js/core/triage.js): drill responses are sent with is_drill = true ──
// Responding silences the drill tone at once; the occupant stays on this screen (no detour to iamsafe.html).
Triage.init({
  drill: true,
  onRespond: () => {
    alarmStarted = true;
    const hint = document.getElementById('tap-hint'); if (hint) hint.style.display = 'none';
    if (stopAlarm) { stopAlarm(); stopAlarm = null; }
  },
});

/**
 * Silences the drill tone and opens another page (the next page's emergency strip resumes it while the drill is live).
 * Used by an onclick handler.
 * @param {string} page Nav page key (exit, emergency).
 */
function leaveDrillTo(page) {
  alarmStarted = true;   // the same tap must not start the tone through the document click listener
  if (stopAlarm) { stopAlarm(); stopAlarm = null; }
  stopContinuousVibrate();
  Nav.go(page);
}

lucide.createIcons();
