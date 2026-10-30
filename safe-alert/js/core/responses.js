/**
 * @file safe-alert/js/core/responses.js
 * @description Occupant responses during an event: I Am Safe, Need Help, and the offline queue that resends them.
 * Part of the shared PWA runtime (formerly safe-alert.js). Load order is fixed in every page:
 * config → theme → storage → api → ui → account → push → responses → install-banner → status.
 * Classic scripts (not ES modules): top-level names are shared globals, as inline onclick handlers expect.
 * Runs at load: resends a queued response when the phone comes back online and every 15 seconds.
 */
// ── I Am Safe submit ─────────────────────────────────────────
/**
 * Sends "I am safe" (POST /api/pwa/safe). The server takes the identity from the device token.
 * When offline the response is queued on the phone and resent automatically.
 * @param {boolean} [isDrill=false] true when sent from the drill screen.
 * @returns {Promise<object>} Server reply, or { success: false, queued: true } when queued.
 */
async function submitIAmSafe(isDrill = false) {
  const profile = Profile.get();
  if (!profile) { Nav.go('register'); return; }

  const body = {
    name:       profile.name,
    student_id: profile.student_id,
    role:       profile.role,
    department: profile.department,
    floor:      profile.floor,
    building:   Building.name(),
    device_token: DeviceToken.get(),
    is_drill:   isDrill,
    timestamp:  new Date().toISOString(),
  };

  let res = await API.post('/pwa/safe', body);
  if (!res || !res.success) {
    if (localStorage.getItem('safe_pending_register')) {
      // Offline registration not yet synced — sync it, then retry once.
      const reg = await API.post('/pwa/register', editablePayload(profile));
      if (reg && reg.device_token) { DeviceToken.set(reg.device_token); localStorage.removeItem('safe_pending_register'); }
      res = await API.post('/pwa/safe', body);
    } else {
      // Not pending: an admin may have removed this device. Verify before silently re-adding.
      const st = await API.get('/pwa/status?token=' + encodeURIComponent(DeviceToken.get()));
      if (st && st.registered === false) { RegistrationGuard.handleRemoved(st.reason); return res; }
    }
  }

  stopContinuousVibrate();
  if (typeof Siren !== 'undefined') Siren.stop();   // responded (or queued): the siren has done its job
  if (res?.success) {
    clearPending('safe');
    CheckIn.record('safe');
    vibrate([100, 50, 100]);
    showToast('✓ Safety confirmed — stay calm');
  } else {
    queuePending('safe', body);
    showToast('No connection — saved on this phone, will send automatically. Also report at the assembly area.', 6000);
    return { success: false, queued: true };
  }
  return res;
}

// ── Offline queue for Safe / Help (one pending response per phone) ──
/**
 * Saves one unsent response on the phone. An unsent HELP is never replaced by "safe".
 * @param {"safe"|"help"} kind
 * @param {object} body Request body to resend.
 * @returns {void}
 */
function queuePending(kind, body) {
  try {
    const cur = JSON.parse(localStorage.getItem('safe_pending_status') || 'null');
    if (cur && cur.kind === 'help' && kind === 'safe') return;   // never let "safe" overwrite an unsent HELP
    localStorage.setItem('safe_pending_status', JSON.stringify({ kind, body, ts: Date.now() }));
  } catch (e) {}
}
/**
 * Removes the queued response.
 * @param {"safe"|"help"} [kind] Only clear when the queued response is of this kind.
 * @returns {void}
 */
function clearPending(kind) {
  try {
    const cur = JSON.parse(localStorage.getItem('safe_pending_status') || 'null');
    if (cur && (!kind || cur.kind === kind)) localStorage.removeItem('safe_pending_status');
  } catch (e) {}
}
let _flushing = false;
/**
 * Resends the queued response (dropped when older than 6 hours). Only one resend runs at a time.
 * @returns {Promise<void>}
 */
async function flushPending() {
  if (_flushing) return;
  let cur = null;
  try { cur = JSON.parse(localStorage.getItem('safe_pending_status') || 'null'); } catch (e) {}
  if (!cur || !cur.body) return;
  if (Date.now() - (cur.ts || 0) > 6 * 3600 * 1000) { clearPending(); return; }   // too old to be meaningful
  _flushing = true;
  try {
    const res = await API.post(cur.kind === 'help' ? '/pwa/help' : '/pwa/safe', { ...cur.body, device_token: DeviceToken.get() });
    if (res && res.success) {
      clearPending();
      CheckIn.record(cur.kind === 'help' ? 'help' : 'safe');   // the queued response now counts as submitted
      showToast(cur.kind === 'help' ? '✓ Your saved HELP request was delivered' : '✓ Your saved "I am safe" was delivered', 5000);
    }
  } finally { _flushing = false; }
}
if (typeof window !== 'undefined') {
  window.addEventListener('online', flushPending);
  window.addEventListener('load', () => { flushPending(); setInterval(flushPending, 15000); });
}

// ── Need Help submit ─────────────────────────────────────────
/**
 * Sends "Need help" (POST /api/pwa/help). On failure it is queued and the person is told clearly that it was NOT sent.
 * @returns {Promise<object>} Server reply, or { success: false, queued: true } when queued.
 */
async function submitNeedHelp() {
  const profile = Profile.get();
  if (!profile) { Nav.go('register'); return; }

  const body = {
    name:       profile.name,
    student_id: profile.student_id,
    role:       profile.role,
    department: profile.department,
    floor:      profile.floor,
    building:   Building.name(),
    device_token: DeviceToken.get(),
    timestamp:  new Date().toISOString(),
  };

  let res = await API.post('/pwa/help', body);
  if (!res || !res.success) {
    if (localStorage.getItem('safe_pending_register')) {
      const reg = await API.post('/pwa/register', editablePayload(profile));
      if (reg && reg.device_token) { DeviceToken.set(reg.device_token); localStorage.removeItem('safe_pending_register'); }
      res = await API.post('/pwa/help', body);
    } else {
      const st = await API.get('/pwa/status?token=' + encodeURIComponent(DeviceToken.get()));
      if (st && st.registered === false) { RegistrationGuard.handleRemoved(st.reason); return res; }
    }
  }

  // NO Siren.stop() / stopContinuousVibrate() here: a help request keeps the siren (and its vibration) going as
  // an acoustic distress signal until All Clear or the occupant mutes it on the emergency strip.
  if (res?.success) {
    clearPending('help');
    CheckIn.record('help');
    vibrate([500, 100, 500]);
    showToast('Help request sent to the Building Safety Officer', 5000);
    return res;
  }
  queuePending('help', body);
  vibrate([100, 100, 100, 100, 100]);
  showToast('HELP NOT SENT — no connection. Call or shout for help, or use Emergency Contacts. Retrying automatically.', 9000);
  return { success: false, queued: true };
}

// ── Check-in window (state machine shared by iamsafe / alert / home / drill) ──
// A: idle    → no open incident (MONITORING, or All Clear announced): buttons locked.
// B: active  → EARTHQUAKE / DRILL, and afterwards until All Clear: both buttons enabled.
// C: safe | help → this phone already responded for the open incident: locked until All Clear.
// The response is persisted in localStorage (safe_current_submission) bound to the incident, so a reload or
// pull-to-refresh restores the locked card. It is cleared ONLY when the check-in window closes (All Clear).
/** Client check-in state derived from /api/overview, /api/pwa/status and the persisted submission. */
const CheckIn = {
  /**
   * True when this phone has asked for help in the current incident (sent, or queued while offline).
   * The siren then keeps sounding as an acoustic distress signal for responders: only All Clear or the
   * occupant's own Mute button on the emergency strip stops it. "I Am Safe" is the only response that silences it.
   * @returns {boolean}
   */
  helpActive() {
    try {
      const sub = this.submission();
      if (sub && sub.status === 'help') return true;
      const p = JSON.parse(localStorage.getItem('safe_pending_status') || 'null');
      return !!(p && p.kind === 'help');
    } catch (e) { return false; }
  },
  /**
   * True when a resolved phase means "this person is safe" (the siren may stop).
   * @param {string} phase From CheckIn.resolve().
   * @returns {boolean}
   */
  silencesSiren(phase) {
    if (phase === 'safe') return true;
    if (phase === 'queued') return !this.helpActive();   // queued SAFE silences; queued HELP keeps the siren
    return false;
  },
  SUBMISSION_KEY: 'safe_current_submission',   // { status: 'safe'|'help', incident: string|null, submittedAt: ms }
  WINDOW_KEY:     'safe_checkin_window',       // incident key of the window this phone last saw open
  LEGACY_KEYS:    ['safe_confirmed_event', 'safe_help_event'],
  ACTIVE_MODES:   ['EARTHQUAKE', 'DRILL'],
  MAX_AGE_MS:     6 * 3600 * 1000,             // same expiry as the server's incident cap and the offline queue

  /**
   * Key of the current incident: the server's incident start, else (older server) the last quake event.
   * @param {object|null} ov Reply of GET /api/overview.
   * @param {object|null} st Reply of GET /api/pwa/status.
   * @returns {string}
   */
  key(ov, st) {
    if (st && st.incident && st.incident.opened_at) return 'inc_' + st.incident.opened_at;
    const le = ov && ov.alert && ov.alert.last_event;
    if (le) return 'evt_' + (le.id || le.event_num);
    return localStorage.getItem(this.WINDOW_KEY) || 'noevt';
  },

  /**
   * Whether the check-in window is open. null = unknown (both requests failed).
   * @param {object|null} ov
   * @param {object|null} st
   * @returns {boolean|null}
   */
  isOpen(ov, st) {
    if (st && st.incident) return !!st.incident.open;
    if (ov && ov.sensor) return this.ACTIVE_MODES.includes(ov.sensor.mode);   // older server: live mode only
    return null;
  },

  /** @returns {{status: string, incident: string|null, submittedAt: number}|null} The persisted response, if any. */
  submission() {
    try {
      const v = JSON.parse(localStorage.getItem(this.SUBMISSION_KEY) || 'null');
      if (v && (v.status === 'safe' || v.status === 'help') && Date.now() - (v.submittedAt || 0) < this.MAX_AGE_MS) return v;
      if (v) localStorage.removeItem(this.SUBMISSION_KEY);   // malformed or older than any incident can stay open
    } catch (e) {}
    return null;
  },

  /**
   * Persists a response the server accepted. A HELP is never downgraded to "safe" locally
   * (the server keeps the latest, which the next /pwa/status reply reports anyway).
   * @param {"safe"|"help"} status
   * @param {string} [incident] Incident key; defaults to the last open window this phone saw.
   */
  record(status, incident) {
    try {
      const inc = incident || localStorage.getItem(this.WINDOW_KEY) || null;
      const cur = this.submission();
      if (cur && cur.status === 'help' && status === 'safe' && cur.incident === inc) return;
      localStorage.setItem(this.SUBMISSION_KEY, JSON.stringify({ status, incident: inc, submittedAt: Date.now() }));
    } catch (e) {}
  },

  /**
   * Forgets the closed incident's response (All Clear / window closed). A queued, unsent HELP is kept:
   * it still reaches the Building Safety Officer when the phone reconnects.
   */
  reset() {
    try {
      localStorage.removeItem(this.SUBMISSION_KEY);
      localStorage.removeItem(this.WINDOW_KEY);
      this.LEGACY_KEYS.forEach(k => localStorage.removeItem(k));
      clearPending('safe');
    } catch (e) {}
  },

  /**
   * Resolves the phase and keeps the persisted submission in step with the incident.
   * Order: server's record of THIS phone → persisted submission for this incident → offline queue → active.
   * @param {object|null} ov Reply of GET /api/overview (null when unreachable).
   * @param {object|null} st Reply of GET /api/pwa/status (null when unreachable).
   * @returns {{phase: "idle"|"active"|"safe"|"help"|"queued"|"offline", key: string}}
   */
  resolve(ov, st) {
    try { this.LEGACY_KEYS.forEach(k => localStorage.removeItem(k)); } catch (e) {}   // pre-v28 flags
    const open = this.isOpen(ov, st);
    const key  = this.key(ov, st);
    let pending = null;
    try { pending = JSON.parse(localStorage.getItem('safe_pending_status') || 'null'); } catch (e) {}
    let sub = this.submission();

    // Unknown (no connection): fail OPEN so the offline queue stays usable; the persisted response still shows.
    if (open === null) {
      if (sub) return { phase: sub.status, key };
      if (pending) return { phase: 'queued', key };
      return { phase: 'offline', key };
    }

    if (!open) {                                   // STATE A: All Clear / window closed → the ONLY cleanup point
      if (sub || localStorage.getItem(this.WINDOW_KEY)) this.reset();
      return { phase: 'idle', key };
    }

    // Window open. A submission made before this phone saw the key (e.g. from the drill screen) adopts it;
    // a submission bound to a different, earlier incident is void.
    try {
      if (sub && !sub.incident) { sub.incident = key; localStorage.setItem(this.SUBMISSION_KEY, JSON.stringify(sub)); }
      if (sub && sub.incident !== key) { localStorage.removeItem(this.SUBMISSION_KEY); sub = null; }
      localStorage.setItem(this.WINDOW_KEY, key);
    } catch (e) {}

    // The server's record of this phone wins (it holds the LATEST response, e.g. help after safe).
    const me = st && st.me && st.me.status;
    if (me === 'safe' || me === 'help') {
      if (!sub || sub.status !== me) this.record(me, key);
      return { phase: me, key };
    }
    if (sub) return { phase: sub.status, key };   // reload / pull-to-refresh: restore the locked card
    if (pending) return { phase: 'queued', key };
    return { phase: 'active', key };
  },
};
