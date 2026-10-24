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
    building:   SAFE_CONFIG.BUILDING,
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
      if (st && st.registered === false) { RegistrationGuard.handleRemoved(); return res; }
    }
  }

  stopContinuousVibrate();
  if (res?.success) {
    clearPending('safe');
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
    building:   SAFE_CONFIG.BUILDING,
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
      if (st && st.registered === false) { RegistrationGuard.handleRemoved(); return res; }
    }
  }

  stopContinuousVibrate();
  if (res?.success) {
    clearPending('help');
    vibrate([500, 100, 500]);
    showToast('Help request sent to the Building Safety Officer', 5000);
    return res;
  }
  queuePending('help', body);
  vibrate([100, 100, 100, 100, 100]);
  showToast('HELP NOT SENT — no connection. Call or shout for help, or use Emergency Contacts. Retrying automatically.', 9000);
  return { success: false, queued: true };
}
