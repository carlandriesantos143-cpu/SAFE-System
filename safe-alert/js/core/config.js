/**
 * @file safe-alert/js/core/config.js
 * @description Server address, building defaults, poll interval and the Firebase web config.
 * Part of the shared PWA runtime (formerly safe-alert.js). Load order is fixed in every page:
 * config → theme → storage → building → api → ui → account → push → responses → install-banner → siren → status.
 * Classic scripts (not ES modules): top-level names are shared globals, as inline onclick handlers expect.
 */
// Icon library comes from a CDN — if it failed to load (offline, first visit), keep every
// lucide.createIcons() call harmless so buttons never get stuck mid-handler.
if (typeof window !== 'undefined' && !window.lucide) window.lucide = { createIcons() {} };

// ── Config ──────────────────────────────────────────────────
const SAFE_CONFIG = {
API: window.location.hostname === 'localhost'
  ? 'http://localhost:8080/api'
  : `https://${window.location.hostname}/api`,

  // Offline defaults only. The live values come from Manage → Building Information (js/core/building.js).
  BUILDING:      'Saint Benedict Hall',
  ASSEMBLY_AREA: 'Open Grounds & Parking Area of Tamaraw Building (Tamaraw Hills)',
  POLL_MS:  3000,   // 3 s: ~3x less load on the VM with many phones; FCM push still alerts instantly

  FIREBASE: {
    apiKey:            'AIzaSyDNOkh06HtB7L5ZiOHI-MRZ8bbPdQB0e1g',
    projectId:         'safe-system-34ac9',
    messagingSenderId: '996797332649',
    appId:             '1:996797332649:web:ce3445e2c647deebb7fdb8',
  },
  VAPID_KEY: 'BGENyz7ogHz6-oTc_T8yD6TyoQ48CjYnS9eUXdZ9ynWdMeekXFPbTviLG4OyFDSuwh6K_yH7Qg5mDDTxDegzDUg',
};
