/**
 * @file safe-alert/js/pages/drill.js
 * @description Drill screen: softer siren, vibration and Duck-Cover-Hold steps; returns Home when the drill ends.
 * Loaded by drill.html after the shared runtime (js/core/*.js). Classic script: functions used by
 * inline onclick handlers in the page stay global.
 */
Nav.requireProfile();

// ── Alarm sound — softer for drill ───────────────────────────
/**
 * Starts the softer drill tone for up to 5 minutes.
 * @returns {function(): void|null} Function that stops it, or null when audio is unavailable.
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
      osc.type = 'sine';
      osc.frequency.setValueAtTime(660, ctx.currentTime);
      osc.frequency.setValueAtTime(440, ctx.currentTime + 0.3);
      gain.gain.setValueAtTime(0.5, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.6);
      osc.start(ctx.currentTime);
      osc.stop(ctx.currentTime + 0.6);
      setTimeout(beep, 1000);
    }

    beep();
    // Stop after 5 minutes max
    setTimeout(() => { running = false; try { ctx.close(); } catch(e){} }, 300000);
    return () => { running = false; try { ctx.close(); } catch(e){} };
  } catch(e) {
    console.warn('[ALARM] Audio error:', e.message);
    return null;
  }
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

  // Start continuous vibrate
  startContinuousVibrate([100, 50, 100, 50, 100]);

  // Start sound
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
}, 2500);

// StatusPoller — handles mode change to home safely matching any drill variant
StatusPoller.start(data => {
  const mode = data?.sensor?.mode || '';
  if (mode && !mode.includes('DRILL')) {
    if (stopAlarm) { stopAlarm(); stopAlarm = null; }
    stopContinuousVibrate();
  }
});

/** Sends "I am safe" for the drill, then opens the check-in page. Used by an onclick handler. @returns {Promise<void>} */
async function handleIAmSafe() {
  if (stopAlarm) { stopAlarm(); stopAlarm = null; }
  stopContinuousVibrate();
  const btn = document.querySelector('.btn-white');
  btn.disabled = true;
  btn.innerHTML = '<i data-lucide="loader" style="stroke:var(--amber);"></i>Sending...';
  lucide.createIcons();
  const res = await submitIAmSafe(true);
  // Only say "Confirmed" when the server accepted it; a queued check-in is shown as such on the check-in page.
  btn.innerHTML = res && res.success
    ? '<i data-lucide="check" style="stroke:var(--amber);"></i>Confirmed Safe'
    : '<i data-lucide="clock" style="stroke:var(--amber);"></i>Saved · will send';
  lucide.createIcons();
  setTimeout(() => Nav.go('iamsafe'), 1200);
}

lucide.createIcons();
