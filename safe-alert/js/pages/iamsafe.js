/**
 * @file safe-alert/js/pages/iamsafe.js
 * @description Safety check-in: I Am Safe / Need Help buttons and PII-free response counts.
 * Loaded by iamsafe.html after the shared runtime (js/core/*.js). Classic script: functions used by
 * inline onclick handlers in the page stay global.
 */
Nav.requireProfile();

const profile = Profile.get();

// ── Check-in state machine (see CheckIn in js/core/responses.js) ──
// idle (no incident) → buttons locked + calm advisory · active (EARTHQUAKE / DRILL until All Clear) → both enabled
// safe / help → locked confirmation card until All Clear · queued / offline → enabled so the offline queue still works.
let lastOverview  = null;     // last /api/overview reply (null = unreachable)
let lastStatus    = null;     // last /api/pwa/status reply (null = unreachable)
let currentKey    = 'noevt';  // incident key used for this phone's local flags
let currentPhase  = null;
let sending       = false;    // a safe / help POST is in flight: never re-render over it

const ICONS = { idle: 'shield-check', active: 'user-check', safe: 'check-circle-2', help: 'alert-circle', queued: 'clock', offline: 'wifi-off' };

/**
 * Sets one button's label, look and lock.
 * @param {HTMLButtonElement} b
 * @param {{html: string, locked?: boolean, disabled?: boolean, cls?: string[]}} o
 */
function setBtn(b, o) {
  b.innerHTML = o.html;
  b.classList.remove('is-locked', 'is-confirmed', 'is-sent');
  (o.cls || []).forEach(c => b.classList.add(c));
  if (o.locked) b.classList.add('is-locked');
  const off = !!(o.locked || o.disabled);
  b.disabled = off;
  b.setAttribute('aria-disabled', off ? 'true' : 'false');
}

/**
 * Renders a phase. Skipped while a send is in progress and when nothing changed.
 * @param {"idle"|"active"|"safe"|"help"|"queued"|"offline"} phase
 * @param {boolean} [force] Re-render even when the phase is unchanged.
 */
function renderPhase(phase, force) {
  if (sending) return;
  if (phase === currentPhase && !force) return;
  currentPhase = phase;
  const safeBtn = document.getElementById('btn-safe');
  const helpBtn = document.getElementById('btn-help');
  const sub     = document.getElementById('confirm-sub');
  const q       = document.getElementById('checkin-q');
  const adv     = document.getElementById('checkin-advisory');
  const ic      = document.getElementById('checkin-icon');

  const SAFE_DEFAULT = '<i data-lucide="check"></i>I Am Safe';
  const HELP_DEFAULT = '<i data-lucide="alert-circle"></i>I Need Help';
  adv.hidden = phase !== 'idle';
  sub.className = '';

  if (phase === 'idle') {                       // STATE A
    q.textContent = 'Safety check-in';
    sub.textContent = '';
    setBtn(safeBtn, { html: SAFE_DEFAULT, locked: true });
    setBtn(helpBtn, { html: HELP_DEFAULT, locked: true });
  } else if (phase === 'active' || phase === 'offline') {   // STATE B
    q.textContent = 'Are you safe?';
    sub.textContent = phase === 'offline'
      ? 'No connection to the SAFE server. You can still check in: it is saved on this phone and sent when the connection returns.'
      : 'Tap to confirm your safety status';
    setBtn(safeBtn, { html: SAFE_DEFAULT });
    setBtn(helpBtn, { html: HELP_DEFAULT });
  } else if (phase === 'queued') {              // sent offline, waiting for the queue
    let kind = 'safe';
    try { kind = (JSON.parse(localStorage.getItem('safe_pending_status') || 'null') || {}).kind || 'safe'; } catch (e) {}
    q.textContent = 'Are you safe?';
    sub.className = 'err';
    sub.textContent = kind === 'help'
      ? 'HELP NOT SENT yet: no connection. Call or shout for help, or open Emergency Contacts. Retrying automatically.'
      : 'No connection: saved on this phone and will send automatically. Also report at the assembly area.';
    setBtn(safeBtn, { html: SAFE_DEFAULT });
    setBtn(helpBtn, { html: kind === 'help' ? '<i data-lucide="alert-circle"></i>NOT SENT · tap to retry' : HELP_DEFAULT });
  } else if (phase === 'safe') {                // STATE C (safe)
    q.textContent = 'Are you safe?';
    sub.className = 'ok';
    sub.textContent = 'You have confirmed your safety for this event.';
    setBtn(safeBtn, { html: '<i data-lucide="check-circle-2"></i>Confirmed Safe', disabled: true, cls: ['is-confirmed'] });
    // "I Need Help" stays available: someone can be hurt after confirming (aftershock, stairwell).
    setBtn(helpBtn, { html: HELP_DEFAULT });
  } else if (phase === 'help') {                // STATE C (help)
    q.textContent = 'Help requested';
    sub.className = 'err';
    sub.textContent = 'The Building Safety Officer has your help request. Stay where you are if it is safe.';
    // "I Am Safe" is locked too: a stray tap would overwrite the HELP record on the server.
    setBtn(safeBtn, { html: SAFE_DEFAULT, locked: true });
    setBtn(helpBtn, { html: '<i data-lucide="check-circle-2"></i>Help Requested', disabled: true, cls: ['is-sent'] });
  }
  if (ic) {
    ic.className = 'ic ic-lg ' + (phase === 'idle' || phase === 'offline' ? 'ic-slate' : phase === 'help' || phase === 'queued' ? 'ic-red' : 'ic-green');
    ic.innerHTML = `<i data-lucide="${ICONS[phase]}" style="width:32px;height:32px;"></i>`;
  }
  if (window.lucide) lucide.createIcons();
}

/** Re-derives the phase from the last overview + status replies (also clears local flags on All Clear). */
function evaluate() {
  const r = CheckIn.resolve(lastOverview, lastStatus);
  currentKey = r.key;
  renderPhase(r.phase);
}

/** Sends "I am safe" and updates the button and caption. Used by an onclick handler. @returns {Promise<void>} */
async function handleSafe() {
  if (sending || !['active', 'offline', 'queued'].includes(currentPhase)) return;   // locked: ignore stray taps
  stopContinuousVibrate();
  if (window._stopAlarm) { window._stopAlarm(); window._stopAlarm = null; }
  sending = true;
  const btn = document.getElementById('btn-safe');
  setBtn(btn, { html: '<i data-lucide="loader"></i>Sending…', disabled: true });
  setBtn(document.getElementById('btn-help'), { html: '<i data-lucide="alert-circle"></i>I Need Help', disabled: true });
  document.getElementById('confirm-sub').textContent = 'Sending your check-in…';
  document.getElementById('confirm-sub').className = '';
  lucide.createIcons();

  const res = await submitIAmSafe(false);
  sending = false;
  if (res && !res.success && !res.queued) {
    renderPhase('active', true);
    document.getElementById('confirm-sub').className = 'err';
    document.getElementById('confirm-sub').textContent = 'Could not reach the server. Please try again.';
  } else {
    evaluate(); renderPhase(currentPhase, true);
  }
  loadHeadcount();
}

/** Sends "Need help"; never shows "sent" unless the server accepted it. Used by an onclick handler. @returns {Promise<void>} */
async function handleHelp() {
  if (sending || !['active', 'offline', 'queued', 'safe'].includes(currentPhase)) return;
  sending = true;
  setBtn(document.getElementById('btn-help'), { html: '<i data-lucide="loader"></i>Sending…', disabled: true });
  setBtn(document.getElementById('btn-safe'), { html: '<i data-lucide="check"></i>I Am Safe', disabled: true });
  lucide.createIcons();

  const res = await submitNeedHelp();
  sending = false;
  // NEVER show "sent" when it wasn't: the queued phase tells the person to call or shout instead.
  evaluate(); renderPhase(currentPhase, true);
  loadHeadcount();
}

let hcPage = 1;
const HC_PER_PAGE = 8;

// Load headcount from API
/** Shows aggregate response counts from GET /api/pwa/status (no names, IDs or contacts: RA 10173). @returns {Promise<void>} */
async function loadHeadcount() {
  // PRIVACY (RA 10173): the PWA no longer pulls the full responder list.
  // /pwa/status returns only aggregate counts + THIS device's own status — no names/IDs/contacts.
  try {
    // DeviceToken is a top-level const (not a window property): call it directly. Reading window.DeviceToken
    // sent an EMPTY token, so the server could never report this phone's own status (me) after a reload.
    const tok = DeviceToken.get();
    const st  = await API.get('/pwa/status?token=' + encodeURIComponent(tok));
    lastStatus = st || null;
    evaluate();   // All Clear / headcount reset → this resets the buttons and clears local flags
    if (!st) {
      document.getElementById('headcount-list').innerHTML =
        '<div style="text-align:center;padding:16px;color:var(--slate);font-size:12px;">Could not load status.</div>';
      return;
    }
    const total = st.total || 0, safe = st.safe || 0, help = st.help || 0;
    // Denominator = every occupant registered in SAFE Alert (aggregate count from the server).
    // Bars are sized against it, so one early reply never paints a misleading "100% safe" bar.
    const reg = Number.isFinite(+st.registered_total) && +st.registered_total > 0 ? Math.max(+st.registered_total, total) : null;

    // total = people who RESPONDED in the app (not everyone in the building)
    document.getElementById('count-label').textContent = reg ? `${total} / ${reg}` : `${total}`;
    document.getElementById('ratio-caption').innerHTML = reg
      ? `<b>${total}</b> of <b>${reg}</b> registered occupants responded`
      : `<b>${total}</b> app response${total === 1 ? '' : 's'} so far`;
    const segBar = document.getElementById('seg-bar');
    if (reg) {
      segBar.style.display = '';
      document.getElementById('prog-fill').style.width = `${(safe / reg) * 100}%`;
      document.getElementById('seg-help').style.width  = `${(help / reg) * 100}%`;
      segBar.setAttribute('aria-label', `Safe ${safe}, need help ${help}, no response ${reg - total} of ${reg} registered`);
    } else {
      segBar.style.display = 'none';   // no denominator → show counts only, never a misleading full bar
    }
    document.getElementById('leg-safe').textContent = safe;
    document.getElementById('leg-help').textContent = help;
    document.getElementById('leg-none').textContent = reg ? (reg - total) : '—';
    document.getElementById('prog-label').textContent = total ? `${safe} of ${total} responses say safe` : 'No responses yet';

    // Privacy-respecting summary — individual details go to Building Safety Officers / Campus Security only.
    document.getElementById('headcount-list').innerHTML = `
      <div class="hc-note">
        <div>Counts only people who registered in SAFE Alert and responded — it is <b>not</b> a full building headcount.
        Visitors and people without the app are not included; the Safety Officer still does a roll call at the assembly area.
        Names and contact numbers are visible to Building Safety Officers / Campus Security only.</div>
      </div>`;
    lucide.createIcons();
  } catch (e) {
    console.warn("Status fetch failure:", e);
    document.getElementById('headcount-list').innerHTML =
      '<div style="text-align:center;padding:16px;color:var(--slate);font-size:12px;">Could not load status.</div>';
  }
}

// Overview poll (3 s). Mode-change navigation (to the alarm / drill screen) is done once per change by
// StatusPoller itself. No per-poll redirect here: it bounced people back to the siren while they tried to check in.
// First paint from the persisted submission (no network wait): a reload during an incident shows the
// locked "Confirmed Safe" / "Help Requested" card at once. The next replies confirm or correct it.
(function restoreFromStorage() {
  const sub = CheckIn.submission();
  const win = localStorage.getItem(CheckIn.WINDOW_KEY);
  if (sub && win && sub.incident === win) { currentKey = win; renderPhase(sub.status); }
})();

let lastMode;
StatusPoller.start(data => {
  const mode = data?.sensor?.mode || null;
  lastOverview = data;
  evaluate();
  // Mode just changed: refresh /pwa/status (incident window, my status) now instead of waiting up to 5 s.
  if (lastMode !== undefined && mode !== lastMode) loadHeadcount();
  lastMode = mode;
});
// Server unreachable → fail open (offline queue) instead of leaving the buttons locked.
window.addEventListener('safe-conn', e => { if (!e.detail.ok) { lastOverview = null; lastStatus = null; evaluate(); } });

loadHeadcount();
setInterval(loadHeadcount, 5000);
lucide.createIcons();
