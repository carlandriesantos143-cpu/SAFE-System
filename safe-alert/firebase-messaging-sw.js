// ══════════════════════════════════════════
//   SAFE Alert PWA — FCM Service Worker
//   firebase-messaging-sw.js
// ══════════════════════════════════════════

importScripts('https://www.gstatic.com/firebasejs/10.12.0/firebase-app-compat.js');
importScripts('https://www.gstatic.com/firebasejs/10.12.0/firebase-messaging-compat.js');

// ══════════════════════════════════════════
//   Offline app-shell cache — so SAFE Alert still opens when the
//   network is down during an earthquake. Bump CACHE to invalidate.
// ══════════════════════════════════════════
const CACHE = 'safe-alert-v54';  // v54: plain-language push copy from the server (no m/s² / peak values), short titles, per-kind actions (Open Alert / View Drill / I Am Safe / Dismiss), I Am Safe checks in straight from the notification (POST /api/pwa/safe with the mirrored device token), monochrome badge-96.png; alert / drill screens switch to Confirmed Safe when I Am Safe is tapped on the notification (Triage listens for the worker's safe-checkin message) · v53: Plus Jakarta Sans (UI) + JetBrains Mono (codes, IDs, step counters, readouts) replace IBM Plex, matching the Admin Dashboard; ALL CLEAR / EARTHQUAKE DRILL headlines in the display face (800) like the alarm screen · v52: decorative grab handle (.sheet-grip) removed from the sign-in sheet, 24px bottom padding (or safe-area inset + 16px) under the last caption · v51: sign-in hero glow blob replaced by three faint 1px epicenter ripples (scale .85 → 1.52, fade out, centered on the logo), heavier tighter-tracked SAFE Alert title, dot-separated subtitle · v50: showCustomConfirm / showCustomAlert (js/core/ui.js) on the shared #customConfirmModal: one-button notice mode, typed icons, multi-line messages, primary-button focus for non-destructive dialogs · v49: sign-in step of register.html locked to one viewport (measured --app-h, no page scroll / rubber-band; hero gives way, sheet scrolls inside itself only if needed), compacted hero / banner / sheet, 50px sign-in buttons; profile form still scrolls · v48: Safety Guide action (View Evacuation Routes, 52px) docked to the nav's bottom edge (position:fixed, 76px + inset), measured --app-h, compacted intro / steps / advisory, short-screen rules now actually apply (moved after the base rules) · v47: check-in buttons docked to the nav's bottom edge (position:fixed, 76px + inset clearance, 64px buttons kept), measured --app-h on iamsafe, compacted status card; I Need Help keeps the siren sounding as a distress signal (only I Am Safe, All Clear or Mute stop it; no 5-minute ceiling after a help request) · v46: Duck-Cover-Hold cards no longer move: one shared CSS cycle (accent border + ring + icon scale 1.08, 2 s per step) on guide / alert / drill, JS class toggling removed · v45: alert / drill Duck-Cover-Hold rebuilt on the Safety Guide row structure (near-white cards, 2 s steps), uniform 52px / 16px emergency actions, action sheet carries 12px + safe-area padding and the page background is white under it (no red / amber line at the bottom edge), strict 100dvh lock on iamsafe / guide, in-app confirmation modal (#customConfirmModal) replaces window.confirm on logout · v44: Safety Guide steps take 2 s turns automatically (6 s stepCycle, transform + box-shadow only; ring pulse under reduced motion; tap = scale .98), Google profile photo in the header avatar + account menu with initials fallback (photo URL kept on the phone only) (v43 skipped) · v42: OLFU institutional badge (assets/images/olfu-logo.png) on Home + avatar menu, Exit Map on neutral cards with a fully tappable plan preview and 44px floor tabs, check-in buttons docked above the nav, Safety Guide action docked + step card elevation / staggered float, Edit Profile field order and neutral Data Privacy & Account card (v41 skipped) · v40: Safety Guide split out of the alarm screen (new guide.html + js/pages/guide.js, no siren code; alert.html?guide=1 redirects there), check-in screen shows only the occupant's own status (headcount card removed) with 64px emerald / crimson buttons, building + quick-action icons, 36px round theme toggle · v39: All Clear no longer clipped by the Android navigation bar (allclear.html: viewport-fit=cover, measured visible height via js/core/screen-fit.js, bottom clearance max(28px, inset + 16px, system-bar fallback + 16px), tighter hero spacing); screen-fit.js also detects a window drawn under the navigation bar only; Safety Guide (alert.html?guide=1) drops the white emergency panel for a solid white Exit Map button on the navy with 24px+ bottom clearance and larger step cards. New cache name because v37 / v38 are already published · v38: same v37 layout with the compact spec values below (46px hero icon, clamp(1.25rem, 4.5vw, 1.5rem) titles, 42px step icons, 12px captions, one-line hazard warning, 12/16/max(14px, inset) panel padding) and the Safety Guide re-fit; a new cache name because safe-alert-v37 was already published in 00d3156 and installed phones would otherwise keep that stylesheet · v37: installed-PWA bottom clipping fix on alert.html / drill.html (Android WebAPK with gesture bar): new js/core/screen-fit.js sizes the screen from the measured visible height (--app-h), adds system-bar fallbacks when an edge-to-edge window reports no safe-area insets, and steps through compaction levels until the triage panel is fully visible; shared v37 layout in safe-alert.css (shrinkable .fit-mid / .dch-container for Duck/Cover/Hold, flex-shrink:0 triage panel with 12/16/max(14px, inset) padding, 50/50/46px buttons with 8px gaps, 46px hero icon, clamp(1.25rem, 4.5vw, 1.5rem) titles, 42px step icons, 12px captions, one-line 11px hazard warning); Safety Guide (?guide=1) re-fits after its longer text so the Exit Map panel is never below the fold · v36: direct check-in on the emergency screens (alert.html / drill.html send I Am Safe / I Need Help in place via new js/core/triage.js, reusing submitIAmSafe / submitNeedHelp, the offline queue and safe_current_submission; "Report Safety Status" detour removed; white triage sheet, Emergency Contacts as a corner button), All Clear locked to one 100dvh viewport so Check Headcount is never clipped, symmetric Home quick-actions grid (equal 2x2 rows, badge wraps) · v35: zero-scroll emergency screens (alert.html / drill.html locked to one 100dvh viewport with safe-area padding, larger Duck/Cover/Hold cards, 56-58px thumb-zone actions, cut-off Emergency Contacts on drill fixed), 60px solid emerald / crimson check-in buttons in the thumb zone (iamsafe.html), bottom-docked All Clear actions, sticky page header that docks under the emergency strip (safe-alert.css, js/core/siren.js --em-strip-h) · v34: js/core/building.js binds the building name and assembly area from Manage on every page (saved on the phone for offline first paint), NODE_ID removed from config · v33: Department of Psychology added to the Department / College list (students + faculty) · v32: one push worker + one tag (no duplicate banners), push token dropped on logout, factual sign-out notices · v31: boosted siren (gain → compressor → output), 2.6 s vibration loop, stronger notification vibration · v30: shared siren + sticky emergency strip (js/core/siren.js) across Home / Exit Map / Check-in / Contacts · v29: check-in survives reload (safe_current_submission, device-token fix on iamsafe) · v28: check-in state machine (buttons locked outside an incident, All Clear resets Confirmed Safe / Help Requested) · v27: Duck/Cover/Hold images resized to 96x96 and moved to assets/images/, retired history.html removed, favicon-16x16 precached · v26: modular scripts (js/core/*, js/pages/*) replace safe-alert.js and inline page scripts · v25: versioned floor-plan URLs (?v=25) + legacy-upload filter, contextual install guide on register · v23: blueprint-traced floor plans (sheets 1-5), dual-stairwell guidance, Tamaraw Building assembly area · v22: 09XXXXXXXXX contact numbers, building name from Manage · v21: account-aware profile form (Student ID / Employee ID, role + college locks, empty "Others") · v20: single-use access codes (logout warning, code_already_claimed) · v19: QR from a gallery / Files image in the scanner sheet · v18: ?code= links, in-app QR scanner, Visitor Pass ID label · v17: code-only visitor sign-in (code + consent; survey cards ask role/department/floor once) · v16: 4-tier plain-language shake scale (Minor/Moderate/Strong/Severe, 0.90 m/s² threshold) · v15: occupant UX overhaul (no History tab / sensor telemetry, Exit Map in bottom nav, action-only alert screen) · v14: self-erasure moved to Edit Profile · v13: verified sign-in (Google SSO / access codes), avatar menu, dark-mode form contrast · v12: floor-plan network-first + cache-busting, light UI, favicons · v11: precache default SVG floor plans · v10: reuse open window on notification tap · v9: audit 3 labels / no cached live status
// Device-token mirror written by js/core/storage.js (DeviceToken.mirror). Not versioned: never deleted on activate.
const IDENTITY_CACHE = 'safe-alert-identity';
const IDENTITY_URL   = '/safe-alert/__device-token';
// Must match FLOORPLAN_VER in js/pages/exit.js: the page requests these exact versioned URLs.
const FLOORPLAN_VER = 25;
const FLOORPLANS = ['floor-ground', 'floor-2', 'floor-3', 'floor-4', 'floor-5']
  .map(f => `/safe-alert/assets/floorplans/${f}.svg?v=${FLOORPLAN_VER}`);
const SHELL = [
  '/safe-alert/index.html', '/safe-alert/home.html', '/safe-alert/register.html',
  '/safe-alert/iamsafe.html', '/safe-alert/emergency.html',
  '/safe-alert/exit.html', '/safe-alert/guide.html', '/safe-alert/alert.html', '/safe-alert/drill.html', '/safe-alert/allclear.html',
  '/safe-alert/safe-alert.css', '/safe-alert/manifest.json',
  // Shared runtime (load order as in the pages) and per-page scripts: all needed offline
  '/safe-alert/js/core/config.js', '/safe-alert/js/core/theme.js', '/safe-alert/js/core/storage.js', '/safe-alert/js/core/building.js', '/safe-alert/js/core/api.js',
  '/safe-alert/js/core/ui.js', '/safe-alert/js/core/account.js', '/safe-alert/js/core/push.js', '/safe-alert/js/core/responses.js', '/safe-alert/js/core/install-banner.js', '/safe-alert/js/core/siren.js', '/safe-alert/js/core/status.js', '/safe-alert/js/core/triage.js', '/safe-alert/js/core/screen-fit.js',
  '/safe-alert/js/pages/alert.js',
  '/safe-alert/js/pages/allclear.js',
  '/safe-alert/js/pages/drill.js',
  '/safe-alert/js/pages/emergency.js',
  '/safe-alert/js/pages/guide.js',
  '/safe-alert/js/pages/exit.js',
  '/safe-alert/js/pages/home.js',
  '/safe-alert/js/pages/iamsafe.js',
  '/safe-alert/js/pages/index.js',
  '/safe-alert/js/pages/register/register-erase.js',
  '/safe-alert/js/pages/register/register-fields.js',
  '/safe-alert/js/pages/register/register-install-guide.js',
  '/safe-alert/js/pages/register/register-qr-file.js',
  '/safe-alert/js/pages/register/register-qr.js',
  '/safe-alert/js/pages/register/register-screens.js',
  '/safe-alert/js/pages/register/register-sso.js',
  '/safe-alert/js/pages/register/register-submit.js',
  '/safe-alert/js/pages/register/register-validation.js',
  '/safe-alert/icon-192.png', '/safe-alert/icon-512.png',
  '/safe-alert/assets/images/olfu-logo.png', '/safe-alert/assets/images/badge-96.png', '/safe-alert/assets/images/duck.png', '/safe-alert/assets/images/cover.png', '/safe-alert/assets/images/hold.png',
  '/safe-alert/vendor/lucide.min.js',   // icons served locally — no CDN needed on defense day / offline
  // Default evacuation floor plans — must be on the phone BEFORE the quake (offline fallback in exit.html)
  ...FLOORPLANS,
  '/safe-alert/assets/favicon.ico', '/safe-alert/assets/favicon-16x16.png', '/safe-alert/assets/favicon-32x32.png', '/safe-alert/assets/apple-touch-icon.png',
];

self.addEventListener('install', e => {
  e.waitUntil(
    caches.open(CACHE)
      .then(c => Promise.allSettled(SHELL.map(u => c.add(new Request(u, { cache: 'reload' })))))  // fetch fresh from network
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE && k !== IDENTITY_CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// network-first: always try the network (so code updates take effect immediately),
// fall back to cache only when offline. Keeps the app usable with no network.
function networkFirst(request) {
  return fetch(request)
    .then(r => { const cp = r.clone(); caches.open(CACHE).then(c => c.put(request, cp)); return r; })
    .catch(() => caches.match(request)
      .then(c => c || (request.url.includes('/assets/floorplans/') ? caches.match(request, { ignoreSearch: true }) : null))
      .then(c => c || (request.mode === 'navigate' ? caches.match('/safe-alert/home.html') : Response.error()))
    );
}

self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  const url = new URL(e.request.url);
  const sameOrigin = url.origin === self.location.origin;

  // NEVER intercept the service worker script itself — let the browser update it normally.
  if (sameOrigin && url.pathname === '/firebase-messaging-sw.js') return;

  // LIVE state must never come from cache: an old /api/overview could show "Monitoring Active" while
  // the phone is offline, or replay a cached EARTHQUAKE mode and fire a false alarm.
  if (sameOrigin && /^\/api\/(overview|heartbeat|pwa\/status|pwa\/allclear|pwa\/auth\/)/.test(url.pathname)) return;   // sign-in mode is live too

  // Floor plans: always fetch the newest upload (the page adds a ?t= cache-buster), store ONE copy per floor
  // under the query-less URL, and serve that copy when offline. The bundled SVGs stay the last fallback.
  if (sameOrigin && url.pathname.startsWith('/api/manage/floorplan/')) {
    const key = new Request(url.origin + url.pathname);
    e.respondWith(
      fetch(e.request, { cache: 'no-store' })
        .then(r => { if (r.ok) { const cp = r.clone(); caches.open(CACHE).then(c => c.put(key, cp)); } return r; })
        .catch(() => caches.match(key).then(c => c || Response.error()))
    );
    return;
  }
  // PWA pages/assets (/safe-alert/*) and reference API GETs (contacts, building, floor plans, events)
  // → network-first (fresh online, cached offline).
  if (sameOrigin && (url.pathname.startsWith('/safe-alert/') || url.pathname.startsWith('/api/'))) {
    e.respondWith(networkFirst(e.request));
    return;
  }

  // CDN libs (lucide, fonts) rarely change → cache-first for speed/offline.
  const isCdn = !sameOrigin && /(^|\.)unpkg\.com$|gstatic\.com$|googleapis\.com$/.test(url.hostname);
  if (isCdn) {
    e.respondWith(
      caches.match(e.request).then(cached =>
        cached ||
        fetch(e.request).then(r => { const cp = r.clone(); caches.open(CACHE).then(c => c.put(e.request, cp)); return r; })
                        .catch(() => cached)
      )
    );
    return;
  }
  // Anything else (admin dashboard, etc.) → default network, don't intercept.
});

firebase.initializeApp({
  apiKey:            'AIzaSyDNOkh06HtB7L5ZiOHI-MRZ8bbPdQB0e1g',
  projectId:         'safe-system-34ac9',
  messagingSenderId: '996797332649',
  appId:             '1:996797332649:web:ce3445e2c647deebb7fdb8',
});

const messaging = firebase.messaging();

const PAGES = {
  EARTHQUAKE: '/safe-alert/alert.html',
  DRILL:      '/safe-alert/drill.html',
  ALLCLEAR:   '/safe-alert/allclear.html',
};
// Fallback copy when an older server build sends no `actions` (same wording as server/config/fcm.js ALERT_COPY).
const DEFAULT_ACTIONS = {
  EARTHQUAKE: [ { action: 'view_alert', title: 'Open Alert' }, { action: 'i_am_safe', title: 'I Am Safe' } ],
  DRILL:      [ { action: 'view_drill', title: 'View Drill' }, { action: 'i_am_safe', title: 'I Am Safe' } ],
  ALLCLEAR:   [ { action: 'view_allclear', title: 'Dismiss' } ],
};
const KNOWN_ACTIONS = new Set(['view_alert', 'view_drill', 'i_am_safe', 'view_allclear']);
const TAG   = 'safe-alert-emergency';   // ONE tag: a repeat push or the All Clear REPLACES the banner, never stacks
const ICON  = '/safe-alert/icon-192.png';
const BADGE = '/safe-alert/assets/images/badge-96.png';   // white-on-transparent: Android draws the badge as a mask

/** Server actions, filtered to the ones this worker handles (anything else, e.g. "unsubscribe", is dropped). */
function actionsFor(mode, raw) {
  let list = null;
  try { list = JSON.parse(raw || 'null'); } catch (e) {}
  if (!Array.isArray(list) || !list.length) list = DEFAULT_ACTIONS[mode];
  return list.filter(a => a && KNOWN_ACTIONS.has(a.action) && typeof a.title === 'string').slice(0, 2);
}

messaging.onBackgroundMessage(payload => {
  const d    = payload.data || {};
  const mode = PAGES[d.mode] ? d.mode : 'EARTHQUAKE';
  const isAllClear = mode === 'ALLCLEAR';
  const isQuake    = mode === 'EARTHQUAKE';

  return self.registration.showNotification(d.title || '🚨 EARTHQUAKE DETECTED!', {
    body:               d.body || 'Saint Benedict Hall · Take cover immediately! Duck, Cover, and Hold On.',
    icon:               ICON,
    badge:              BADGE,
    vibrate:            isAllClear ? [200] : [500, 120, 500, 120, 800, 200, 1000],
    tag:                TAG,
    renotify:           true,
    requireInteraction: isQuake,          // real quake stays until handled; drill / All Clear may auto-dismiss
    data:               { mode, url: PAGES[mode] },
    actions:            actionsFor(mode, d.actions),
  });
});

/** Focuses an open SAFE Alert window on `target`, or opens one (no tab per notification). */
function openPage(target) {
  return clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    const win = list.find(c => c.url.includes('/safe-alert/'));
    if (win) return win.navigate(target).then(c => (c || win).focus()).catch(() => clients.openWindow(target));
    return clients.openWindow(target);
  });
}

/**
 * "I Am Safe" from the notification: POST /api/pwa/safe with the mirrored device token (the server takes the
 * occupant identity from the token only). Offline, unregistered or rate-limited → open the check-in screen
 * so the occupant can still report manually.
 */
async function checkInSafe(mode) {
  try {
    const cached = await (await caches.open(IDENTITY_CACHE)).match(IDENTITY_URL);
    const token  = cached ? (await cached.text()).trim() : '';
    if (!token) throw new Error('no device token');
    const res = await fetch('/api/pwa/safe', {
      method:  'POST',
      headers: { 'Content-Type': 'application/json', 'X-Device-Token': token },
      body:    JSON.stringify({ device_token: token, is_drill: mode === 'DRILL', timestamp: new Date().toISOString() }),
    });
    const out = await res.json().catch(() => ({}));
    if (!res.ok || !out.success) throw new Error('HTTP ' + res.status);
    // Tell any open SAFE page so it can show the confirmed state without a second tap.
    (await clients.matchAll({ type: 'window', includeUncontrolled: true }))
      .forEach(c => c.postMessage({ type: 'safe-checkin', status: 'safe', is_drill: mode === 'DRILL' }));
    return self.registration.showNotification('✅ Check-in sent', {
      body: 'You are marked safe. Proceed to the assembly area.',
      icon: ICON, badge: BADGE, tag: TAG, renotify: false, silent: true, requireInteraction: false,
      data: { mode: 'CHECKIN', url: '/safe-alert/iamsafe.html' },
    });
  } catch (e) {
    console.warn('[SW] I Am Safe from notification failed:', e.message);
    return openPage('/safe-alert/iamsafe.html');
  }
}

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const data = event.notification.data || {};
  const mode = data.mode;

  switch (event.action) {
    case 'view_allclear': return;                                          // Dismiss: closing is the action
    case 'i_am_safe':     event.waitUntil(checkInSafe(mode)); return;
    case 'view_drill':    event.waitUntil(openPage(PAGES.DRILL)); return;
    case 'view_alert':    event.waitUntil(openPage(PAGES.EARTHQUAKE)); return;
    default:              event.waitUntil(openPage(data.url || '/safe-alert/home.html'));   // body tap
  }
});
