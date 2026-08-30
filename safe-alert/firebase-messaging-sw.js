// ══════════════════════════════════════════
//   SAFE Alert PWA — FCM Service Worker
//   firebase-messaging-sw.js
// ══════════════════════════════════════════

importScripts('https://www.gstatic.com/firebasejs/10.12.0/firebase-app-compat.js');
importScripts('https://www.gstatic.com/firebasejs/10.12.0/firebase-messaging-compat.js');

self.addEventListener('install',  () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));

firebase.initializeApp({
  apiKey:            'AIzaSyDNOkh06HtB7L5ZiOHI-MRZ8bbPdQB0e1g',
  projectId:         'safe-system-34ac9',
  messagingSenderId: '996797332649',
  appId:             '1:996797332649:web:ce3445e2c647deebb7fdb8',
});

const messaging = firebase.messaging();

messaging.onBackgroundMessage(payload => {
  const { title, body } = payload.notification || {};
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