/**
 * @file safe-alert/js/pages/iamsafe.js
 * @description Safety check-in: I Am Safe / Need Help buttons and PII-free response counts.
 * Loaded by iamsafe.html after the shared runtime (js/core/*.js). Classic script: functions used by
 * inline onclick handlers in the page stay global.
 */
Nav.requireProfile();

const profile = Profile.get();

// Confirmation is tied to the CURRENT event (not the calendar day), so a new earthquake
// lets you re-confirm, and we reflect the server's record of your status.
let currentEventKey = 'noevt';

/**
 * Shows the button as "Confirmed Safe".
 * @param {string} [sub] Caption under the button.
 */
function markConfirmedUI(sub) {
  const b = document.getElementById('btn-safe');
  b.innerHTML = '<i data-lucide="check-circle-2"></i>Confirmed Safe';
  b.disabled = true;
  b.classList.add('is-confirmed');
  const cs = document.getElementById('confirm-sub');
  cs.textContent = sub || 'You have confirmed your safety for this event.';
  cs.className = 'ok';
  const ic = document.getElementById('checkin-icon');
  if (ic) ic.innerHTML = '<i data-lucide="check-circle-2" style="width:32px;height:32px;"></i>';
  if (window.lucide) lucide.createIcons();
}
/** Returns the button to "I Am Safe" (not while a send is in progress). */
function resetConfirmUI() {
  const b = document.getElementById('btn-safe');
  if (b.dataset.sending === '1') return;           // don't stomp a send in progress
  b.innerHTML = '<i data-lucide="check"></i>I Am Safe';
  b.disabled = false;
  b.classList.remove('is-confirmed');
  const cs = document.getElementById('confirm-sub');
  cs.textContent = 'Tap to confirm your safety status';
  cs.className = '';
  const ic = document.getElementById('checkin-icon');
  if (ic) ic.innerHTML = '<i data-lucide="user-check" style="width:32px;height:32px;"></i>';
  if (window.lucide) lucide.createIcons();
}
/**
 * Ties the confirmation to the current event: a new earthquake allows a new check-in.
 * @param {object} data Reply of GET /api/overview.
 */
function refreshConfirmState(data) {
  const le  = data?.alert?.last_event;
  currentEventKey = le ? ('evt_' + (le.id || le.event_num)) : 'noevt';
  if (localStorage.getItem('safe_confirmed_event') === currentEventKey) markConfirmedUI();
  else resetConfirmUI();
}

/** Sends "I am safe" and updates the button and caption. Used by an onclick handler. @returns {Promise<void>} */
async function handleSafe() {
  stopContinuousVibrate();
  if (window._stopAlarm) { window._stopAlarm(); window._stopAlarm = null; }
  const btn = document.getElementById('btn-safe');
  btn.dataset.sending = '1';
  btn.disabled = true;
  btn.innerHTML = '<i data-lucide="loader"></i>Sending…';
  document.getElementById('confirm-sub').textContent = 'Sending your check-in…';
  document.getElementById('confirm-sub').className = '';
  lucide.createIcons();

  const res = await submitIAmSafe(false);

  btn.dataset.sending = '0';
  if (res && res.success) {
    localStorage.setItem('safe_confirmed_event', currentEventKey);
    markConfirmedUI();
  } else {
    resetConfirmUI();
    document.getElementById('confirm-sub').className = 'err';
    document.getElementById('confirm-sub').textContent = res && res.queued
      ? 'No connection — saved on this phone and will send automatically. Also report at the assembly area.'
      : 'Could not reach the server — please try again.';
  }

  loadHeadcount();
}

/** Sends "Need help"; never shows "sent" unless the server accepted it. Used by an onclick handler. @returns {Promise<void>} */
async function handleHelp() {
  const btn = document.getElementById('btn-help');
  btn.disabled = true;
  btn.innerHTML = '<i data-lucide="loader"></i>Sending…';
  lucide.createIcons();

  const res = await submitNeedHelp();
  if (res && res.success) {
    btn.classList.add('is-sent');
    btn.innerHTML = '<i data-lucide="check-circle-2"></i>Help Request Sent';
    const cs = document.getElementById('confirm-sub');
    cs.className = 'err';
    cs.textContent = 'The Building Safety Officer has your help request. Stay where you are if it is safe.';
  } else {
    // NEVER show "sent" when it wasn't — the person must know to call/shout instead
    btn.disabled = false;
    btn.classList.remove('is-sent');
    btn.innerHTML = '<i data-lucide="alert-circle"></i>NOT SENT — tap to retry';
    document.getElementById('confirm-sub').className = 'err';
    document.getElementById('confirm-sub').textContent = 'No connection. Call or shout for help, or open Emergency Contacts.';
  }
  lucide.createIcons();
  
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
    const tok = (window.DeviceToken && DeviceToken.get && DeviceToken.get()) || '';
    const st  = await API.get('/pwa/status?token=' + encodeURIComponent(tok));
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

    // Server reports only MY status for the current event.
    if (currentEventKey !== 'noevt' && st.me && st.me.status === 'safe') {
      localStorage.setItem('safe_confirmed_event', currentEventKey);
      markConfirmedUI('Your safety is recorded for this event.');
    }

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

// System navigation redirect guard rules via overview state transitions
StatusPoller.start(data => {
  const mode = data?.sensor?.mode;
  refreshConfirmState(data);   // update the confirm button against the current event
  // Don't bounce someone who already checked in back to the siren screen every second
  if (mode === 'EARTHQUAKE' && localStorage.getItem('safe_confirmed_event') !== currentEventKey) Nav.go('alert');
  if (mode === 'DRILL')  Nav.go('drill');
});

loadHeadcount();
setInterval(loadHeadcount, 5000);
lucide.createIcons();
