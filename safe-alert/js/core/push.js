/**
 * @file safe-alert/js/core/push.js
 * @description Push notifications (Firebase Cloud Messaging) and the app-wide service worker registration.
 * Part of the shared PWA runtime (formerly safe-alert.js). Load order is fixed in every page:
 * config → theme → storage → api → ui → account → push → responses → install-banner → status.
 * Classic scripts (not ES modules): top-level names are shared globals, as inline onclick handlers expect.
 * Runs at window load: registers the offline service worker, starts silent push when a profile exists,
 * and retries a profile edit that was saved offline.
 */
// ── FCM Init ─────────────────────────────────────────────────
let _fcmStarted = false;
/**
 * Registers the service worker, asks for notification permission (unless silent), registers the FCM token with
 * the server and routes foreground pushes to the alarm, drill or all-clear screen. Runs once per page.
 * @param {{silent?: boolean}} [opts] silent: never prompt; continue only if permission was already granted.
 * @returns {Promise<void>} Never throws (errors are logged).
 */
async function initFCM(opts = {}) {
  if (_fcmStarted) return;
  if (!('serviceWorker' in navigator)) return;
  _fcmStarted = true;
  try {
    await navigator.serviceWorker.register('/firebase-messaging-sw.js', { updateViaCache: 'none' });
    if (!('Notification' in window)) return;
    // Silent mode (non-Home pages): only proceed if permission is already granted — never prompt here.
    if (opts.silent && Notification.permission !== 'granted') return;

    const { initializeApp } = await import('https://www.gstatic.com/firebasejs/10.12.0/firebase-app.js');
    const { getMessaging, getToken, onMessage } = await import('https://www.gstatic.com/firebasejs/10.12.0/firebase-messaging.js');

    const app = initializeApp(SAFE_CONFIG.FIREBASE);
    const msg = getMessaging(app);

    const perm = Notification.permission === 'granted'
      ? 'granted'
      : await Notification.requestPermission();
    if (perm !== 'granted') return;

    const token = await getToken(msg, { vapidKey: SAFE_CONFIG.VAPID_KEY });
    if (token && token !== FCMStore.get()) {
      FCMStore.set(token);
      await API.post('/fcm/register', { token });
      console.log('[FCM] Token registered');
    }

    onMessage(msg, payload => {
      const mode = payload.data?.mode;
      if (mode === 'ALLCLEAR') {
        stopContinuousVibrate();
        if (typeof Siren !== 'undefined') Siren.clearIncident();
        vibrate([100]);
        showToast(payload.data?.title || 'All Clear', 5000);
        Nav.go('allclear');
      } else if (mode === 'DRILL') {
        startContinuousVibrate([100, 50, 100, 50, 100]);
        showToast(payload.data?.title || 'SAFE Drill', 5000);
        Nav.go('drill');
      } else {
        startContinuousVibrate([300, 100, 300, 100, 300]);
        showToast(payload.data?.title || 'SAFE Alert', 5000);
        Nav.go('alert');
      }
    });

  } catch(e) {
    console.warn('[FCM] Init error:', e.message);
  }
}

// ── App-wide init: caching SW on every page + silent push once a profile exists ──
// (Home/register still prompt for permission explicitly via initFCM().)
window.addEventListener('load', () => {
  try {
    if ('serviceWorker' in navigator)
      navigator.serviceWorker.register('/firebase-messaging-sw.js', { updateViaCache: 'none' }).catch(() => {});
    if (typeof Profile !== 'undefined' && Profile.exists()) initFCM({ silent: true });
    // Retry a registration that was saved offline (see register.html)
    if (localStorage.getItem('safe_pending_register') === '1' && typeof Profile !== 'undefined') {
      const p = Profile.get();
      if (p) API.post('/pwa/register', editablePayload(p)).then(r => {
        if (r && r.success) {
          if (r.device_token) DeviceToken.set(r.device_token);
          localStorage.removeItem('safe_pending_register');
          console.log('[SYNC] offline profile registered');
        }
      });
    }
  } catch (e) {}
});
