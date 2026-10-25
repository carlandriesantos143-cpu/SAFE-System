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
let _fcmMessaging = null, _fcmDeleteToken = null;   // kept so signOut() can drop the token in this page
const FCM_LINK_KEY = 'safe_fcm_linked';           // device token the current FCM token was last linked to
// Firebase's default service-worker scope. getToken() without serviceWorkerRegistration registers a SECOND
// worker here; a phone could then hold push subscriptions on two registrations and show two banners per alert.
const FCM_STRAY_SCOPE = 'firebase-cloud-messaging-push-scope';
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
    const swReg = await navigator.serviceWorker.register('/firebase-messaging-sw.js', { updateViaCache: 'none' });
    if (!('Notification' in window)) return;
    // Silent mode (non-Home pages): only proceed if permission is already granted — never prompt here.
    if (opts.silent && Notification.permission !== 'granted') return;

    const { initializeApp } = await import('https://www.gstatic.com/firebasejs/10.12.0/firebase-app.js');
    const { getMessaging, getToken, deleteToken, onMessage } = await import('https://www.gstatic.com/firebasejs/10.12.0/firebase-messaging.js');

    const app = initializeApp(SAFE_CONFIG.FIREBASE);
    const msg = getMessaging(app);
    _fcmMessaging = msg; _fcmDeleteToken = deleteToken;

    const perm = Notification.permission === 'granted'
      ? 'granted'
      : await Notification.requestPermission();
    if (perm !== 'granted') return;

    // ONE registration for push: the app's own worker (scope "/"), never Firebase's default extra scope.
    // getToken needs an ACTIVE worker; a freshly registered one may still be installing.
    const activeReg = (await Promise.race([navigator.serviceWorker.ready, new Promise(r => setTimeout(() => r(null), 5000))])) || swReg;
    const token = await getToken(msg, { vapidKey: SAFE_CONFIG.VAPID_KEY, serviceWorkerRegistration: activeReg });
    const devTok = DeviceToken.get();
    const prev = FCMStore.get();
    // (Re)register when the token changed OR it was never linked to this phone's device binding
    // (the link lets the server stop pushes on logout / sign-in elsewhere and keep one token per phone).
    if (token && (token !== prev || localStorage.getItem(FCM_LINK_KEY) !== devTok)) {
      const r = await API.post('/fcm/register', { token, device_token: devTok, replaces: prev && prev !== token ? prev : undefined });
      if (r && r.success) {
        FCMStore.set(token);
        try { localStorage.setItem(FCM_LINK_KEY, devTok); } catch (e) {}
        console.log('[FCM] Token registered');
      }
    }
    await removeStrayPushWorkers();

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

/**
 * Unsubscribes and removes Firebase's extra default-scope worker (left by older versions of this app),
 * so only ONE push subscription remains per browser and each alert shows ONE banner.
 * @returns {Promise<void>} Never throws.
 */
async function removeStrayPushWorkers() {
  try {
    const regs = await navigator.serviceWorker.getRegistrations();
    for (const reg of regs) {
      if (!reg.scope.includes(FCM_STRAY_SCOPE)) continue;
      try { const sub = await reg.pushManager.getSubscription(); if (sub) await sub.unsubscribe(); } catch (e) {}
      try { await reg.unregister(); console.log('[FCM] Removed duplicate push worker'); } catch (e) {}
    }
  } catch (e) {}
}

/**
 * Stops push to this browser at logout: deletes the FCM token (when Firebase is loaded on this page) and
 * unsubscribes every push subscription of this origin. Bounded so logout never hangs offline.
 * @returns {Promise<void>} Never throws.
 */
async function dropPushToken() {
  const work = (async () => {
    try { if (_fcmMessaging && _fcmDeleteToken) await _fcmDeleteToken(_fcmMessaging); } catch (e) {}
    try {
      if (!('serviceWorker' in navigator)) return;
      for (const reg of await navigator.serviceWorker.getRegistrations()) {
        try { const sub = reg.pushManager && await reg.pushManager.getSubscription(); if (sub) await sub.unsubscribe(); } catch (e) {}
      }
    } catch (e) {}
  })();
  await Promise.race([work, new Promise(r => setTimeout(r, 2500))]);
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
