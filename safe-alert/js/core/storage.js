/**
 * @file safe-alert/js/core/storage.js
 * @description What this phone remembers: profile, FCM token, device token, and the helpers that forget them.
 * Part of the shared PWA runtime (formerly safe-alert.js). Load order is fixed in every page:
 * config → theme → storage → api → ui → account → push → responses → install-banner → status.
 * Classic scripts (not ES modules): top-level names are shared globals, as inline onclick handlers expect.
 * The device token is the occupant credential issued by the server at enrollment (see server/services/device.service.js).
 */
// ── Profile (localStorage) ───────────────────────────────────
/** Occupant profile returned by the server at enrollment (localStorage key safe_profile). */
const Profile = {
  KEY: 'safe_profile',
  /** @returns {object|null} Saved profile, or null when none / unreadable. */
  get() {
    try { return JSON.parse(localStorage.getItem(this.KEY)) || null; }
    catch { return null; }
  },
  /** @param {object} data Profile to save. */
  set(data) { localStorage.setItem(this.KEY, JSON.stringify(data)); },
  /** @returns {boolean} True when a profile is saved. */
  exists()  { return !!this.get(); },
  /** Removes the saved profile. */
  clear()   { localStorage.removeItem(this.KEY); },
};

// ── FCM Token (localStorage) ─────────────────────────────────
/** Last FCM push token sent to the server (localStorage key safe_fcm_token). */
const FCMStore = {
  KEY: 'safe_fcm_token',
  /** @returns {string|null} */
  get()    { return localStorage.getItem(this.KEY) || null; },
  /** @param {string} tok */
  set(tok) { localStorage.setItem(this.KEY, tok); },
};

// ── Device token (occupant auth for /pwa/safe|help) ──────────
// Issued by the server when the phone enrolls (Google SSO or access code: /pwa/auth/*),
// and sent on every safe/help so the server rejects unregistered spoofers.
/** Device token (localStorage key safe_device_token), sent with every safe / help / profile request. */
const DeviceToken = {
  KEY: 'safe_device_token',
  /**
   * Returns the saved token. When none exists, a random placeholder is created (the server only accepts
   * tokens it issued, so the placeholder is replaced at enrollment).
   * @returns {string}
   */
  get() {
    let t = localStorage.getItem(this.KEY);
    if (!t) {
      t = (self.crypto && crypto.randomUUID)
        ? crypto.randomUUID().replace(/-/g, '')
        : (Math.random().toString(16).slice(2) + Date.now().toString(16));
      localStorage.setItem(this.KEY, t);
    }
    return t;
  },
  /** @param {string} tok Token issued by the server (ignored when empty). */
  set(tok) { if (tok) { localStorage.setItem(this.KEY, tok); this.mirror(); } },

  // The push service worker cannot read localStorage, so the token is mirrored into Cache Storage
  // (cache "safe-alert-identity", survives SW cache bumps) for the notification's "I Am Safe" action.
  MIRROR_CACHE: 'safe-alert-identity',
  MIRROR_URL:   '/safe-alert/__device-token',
  /** Copies the saved token into the SW-readable mirror (no-op without Cache Storage). */
  mirror() {
    try {
      const t = localStorage.getItem(this.KEY);
      if (!t || !self.caches) return;
      caches.open(this.MIRROR_CACHE)
        .then(c => c.put(this.MIRROR_URL, new Response(t, { headers: { 'Content-Type': 'text/plain' } })))
        .catch(() => {});
    } catch (e) {}
  },
  /** Removes the SW-readable mirror (logout, admin removal). */
  unmirror() { try { if (self.caches) caches.delete(this.MIRROR_CACHE).catch(() => {}); } catch (e) {} },
};
// Keep the mirror current on every page load (covers phones enrolled before the mirror existed).
DeviceToken.mirror();

// ── Local identity (this phone) ──────────────────────────────
// One place that forgets who this phone belongs to (logout, self-erasure, admin removal).
/**
 * Forgets who this phone belongs to (logout, admin removal): profile, device token, pending queues, FCM token, session.
 * @returns {void}
 */
function clearLocalIdentity() {
  try {
    Profile.clear();
    localStorage.removeItem(DeviceToken.KEY);
    DeviceToken.unmirror();
    localStorage.removeItem('safe_confirmed_event');
    localStorage.removeItem('safe_current_submission');
    localStorage.removeItem('safe_checkin_window');
    localStorage.removeItem('safe_pending_register');
    localStorage.removeItem('safe_pending_status');
    localStorage.removeItem('safe_fcm_token');   // re-sent by initFCM after the next sign-in
    localStorage.removeItem('safe_fcm_linked');
    localStorage.removeItem('safe_google_picture');   // Google profile photo URL (Avatar.PHOTO_KEY)
    sessionStorage.clear();
  } catch (e) {}
}
// Full local wipe for self-erasure: every SAFE key on this phone except display preferences
// (theme, dismissed install banner), plus the whole session store.
/**
 * Self-erasure wipe: every SAFE key on this phone except display preferences (theme, dismissed install banner).
 * @returns {void}
 */
function eraseLocalEverything() {
  const KEEP = ['safe_theme', 'safeInstallDismissed'];
  try {
    Object.keys(localStorage).filter(k => !KEEP.includes(k)).forEach(k => localStorage.removeItem(k));
    sessionStorage.clear();
  } catch (e) {}
}
// Stop this browser's push subscription (the server also drops the FCM token on erasure)
/**
 * Cancels this browser's push subscription (waits at most 1.5 s for the service worker).
 * @returns {Promise<void>} Never throws.
 */
async function unsubscribePush() {
  try {
    if (!('serviceWorker' in navigator)) return;
    const reg = await Promise.race([navigator.serviceWorker.getRegistration('/'), new Promise(r => setTimeout(r, 1500))]);
    const sub = reg && reg.pushManager && await reg.pushManager.getSubscription();
    if (sub) await sub.unsubscribe();
  } catch (e) {}
}
// Fields the occupant may edit (POST /pwa/register is edit-only; name + ID are server-owned)
/**
 * Body for POST /api/pwa/register (edit-only): role, department, floor, device token, and the contact number
 * except for access-code accounts.
 * @param {object} p Saved profile.
 * @returns {object}
 */
function editablePayload(p) {
  const out = { role: p.role, department: p.department, floor: p.floor, device_token: DeviceToken.get() };
  if (p.auth_method !== 'code' && p.contact_number) out.contact_number = p.contact_number;
  return out;
}
