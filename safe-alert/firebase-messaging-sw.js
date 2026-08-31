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
const CACHE = 'safe-alert-v1';
const SHELL = [
  '/safe-alert/index.html', '/safe-alert/home.html', '/safe-alert/register.html',
  '/safe-alert/iamsafe.html', '/safe-alert/emergency.html', '/safe-alert/history.html',
  '/safe-alert/exit.html', '/safe-alert/alert.html', '/safe-alert/drill.html', '/safe-alert/allclear.html',
  '/safe-alert/safe-alert.css', '/safe-alert/safe-alert.js', '/safe-alert/manifest.json',
  '/safe-alert/icon-192.png', '/safe-alert/icon-512.png',
  '/safe-alert/duck.png', '/safe-alert/cover.png', '/safe-alert/hold.png',
];

self.addEventListener('install', e => {
  e.waitUntil(
    caches.open(CACHE)
      .then(c => Promise.allSettled(SHELL.map(u => c.add(u))))   // don't fail install if one asset is missing
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  const url = new URL(e.request.url);
  const sameOrigin = url.origin === self.location.origin;

  // GET /api/* → network-first, fall back to last cached response (keeps building info,
  // contacts, events, floor plans available offline).
  if (sameOrigin && url.pathname.startsWith('/api/')) {
    e.respondWith(
      fetch(e.request)
        .then(r => { const cp = r.clone(); caches.open(CACHE).then(c => c.put(e.request, cp)); return r; })
        .catch(() => caches.match(e.request))
    );
    return;
  }

  // PWA shell (/safe-alert/*, the SW) + the CDN libs it needs → cache-first, then network.
  const isPwa = sameOrigin && (url.pathname.startsWith('/safe-alert/') || url.pathname === '/firebase-messaging-sw.js');
  const isCdn = !sameOrigin && /(^|\.)unpkg\.com$|gstatic\.com$|googleapis\.com$/.test(url.hostname);
  if (isPwa || isCdn) {
    e.respondWith(
      caches.match(e.request).then(cached =>
        cached ||
        fetch(e.request)
          .then(r => { const cp = r.clone(); caches.open(CACHE).then(c => c.put(e.request, cp)); return r; })
          .catch(() => cached || (isPwa && url.pathname.endsWith('.html') ? caches.match('/safe-alert/home.html') : undefined))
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

messaging.onBackgroundMessage(payload => {
  const { title, body } = payload.data || {};
  const mode = payload.data?.mode;
  const isAllClear = mode === 'ALLCLEAR';
  const isDrill    = mode === 'DRILL';
  const url = isAllClear ? '/safe-alert/allclear.html' : isDrill ? '/safe-alert/drill.html' : '/safe-alert/alert.html';
  const tag = isAllClear ? 'safe-allclear' : isDrill ? 'safe-drill-alert' : 'safe-earthquake-alert';

  self.registration.showNotification(title || 'SAFE Alert', {
    body:             body || 'Earthquake detected at Saint Benedict Hall',
    icon:             '/safe-alert/icon-192.png',
    badge:            '/safe-alert/icon-192.png',
    vibrate:          isAllClear ? [200] : [300, 100, 300, 100, 300],
    tag:              tag,
    renotify:         true,
    requireInteraction: !isAllClear,
    data: { mode, url },
    actions: isAllClear
      ? [ { action: 'open', title: 'View' } ]
      : [ { action: 'open', title: 'View Alert' }, { action: 'safe', title: 'I Am Safe' } ],
  });
});

// Handle notification click
self.addEventListener('notificationclick', event => {
  event.notification.close();
  const url = event.notification.data?.url || '/safe-alert/home.html';

  if (event.action === 'safe') {
    // Open I Am Safe page
    event.waitUntil(clients.openWindow('/safe-alert/iamsafe.html'));
  } else {
    event.waitUntil(clients.openWindow(url));
  }
});