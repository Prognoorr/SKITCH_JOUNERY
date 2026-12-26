// Sketch Journey — Service Worker
//
// IMPORTANT: bump CACHE_VERSION every time you deploy a real update to the
// app. This is what lets old cached files get cleaned up automatically —
// without it, a service worker can accidentally "trap" users on an old
// version of the app forever, since it would keep serving whatever was
// cached the first time they visited.
const CACHE_VERSION = 'v3';
const CACHE_NAME = `sketch-journey-${CACHE_VERSION}`;
// NOTE: icon-192-maskable.png / icon-512-maskable.png were removed from this list:
// those two files do not exist in the repository (404), so the pre-cache of them
// only produced warnings. If you upload them later they are cached on first use.
const STATIC_ASSETS = [
  './',
  './index.html',
  './manifest.json',
  './icon-192.png',
  './icon-512.png'
];
// A fetch handler must ALWAYS hand the browser a real Response. Returning
// `undefined` (what used to happen when the network failed and nothing was
// cached) is what threw "Failed to convert value to 'Response'".
const offlineResponse = () => new Response('Offline', { status: 503, statusText: 'Offline', headers: { 'Content-Type': 'text/plain; charset=utf-8' } });

self.addEventListener('install', (event) => {
  event.waitUntil(
    // Add each file on its own: cache.addAll() fails as a whole if ONE file
    // is missing (e.g. a 404 icon), so nothing at all got pre-cached before.
    caches.open(CACHE_NAME).then((cache) =>
      Promise.all(STATIC_ASSETS.map((u) =>
        cache.add(u).catch((err) => console.warn('SW: skipped pre-cache of', u, '-', err && err.message))
      ))
    )
  );
  self.skipWaiting();
});
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((names) =>
      Promise.all(names.filter((n) => n !== CACHE_NAME).map((n) => caches.delete(n)))
    )
  );
  self.clients.claim();
});
self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  // Never intercept Firebase/Google API calls or anything cross-origin —
  // auth, Firestore, and the AI Coach request must always hit the network
  // live. This service worker only ever handles this app's own static files.
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  // Network-first for the main HTML page: always try to fetch the latest
  // version first, and only fall back to the cached copy if the network
  // request fails (i.e. actually offline). This is what makes future
  // updates show up normally instead of getting stuck on old cached code.
  if (req.mode === 'navigate' || req.destination === 'document') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          // only keep good pages (never cache a 404 / error page)
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(req, copy)).catch(() => {});
          }
          return res;
        })
        .catch(async () => {
          // Offline: try this exact URL, then the same page ignoring ?query strings,
          // then the app shell, and as a last resort a plain "Offline" page.
          return (
            (await caches.match(req)) ||
            (await caches.match(req, { ignoreSearch: true })) ||
            (await caches.match('./index.html')) ||
            (await caches.match('./')) ||
            offlineResponse()
          );
        })
    );
    return;
  }
  // Cache-first for static assets (icons, manifest) — these rarely change,
  // so serving them instantly from cache is safe and fast.
  event.respondWith(
    caches.match(req).then((cached) =>
      cached ||
      fetch(req).then((res) => {
        if (res && res.ok) {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, copy)).catch(() => {});
        }
        return res;
      }).catch(() => offlineResponse())
    )
  );
});

// ============================================================
// PUSH NOTIFICATIONS — this is the missing piece: without a 'push'
// listener, the browser receives the push from FCM but has nothing
// telling it to actually display a notification, so it just gets
// silently dropped. This listener reads the incoming message and
// shows it on the phone's notification tray.
// ============================================================
self.addEventListener('push', (event) => {
  let payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch (e) {
    try { payload = { notification: { body: event.data.text() } }; } catch (e2) {}
  }
  const notification = payload.notification || payload || {};
  const title = notification.title || 'Sketch Journey';
  const body = notification.body || '';
  const link = (payload.fcmOptions && payload.fcmOptions.link) || './';

  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      icon: './icon-192.png',
      badge: './icon-192.png',
      data: { url: link }
    })
  );
});

// When the user taps the notification:
//  - if the app is already open (even in the background), bring it to the
//    front AND tell it which page to open. Before, this only focused the
//    window, so the app stayed on whatever page it was last on and the
//    link carried by the notification was thrown away.
//  - if the app is closed, open it with the link (…/?go=notifications).
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url) || './';
  let page = null;
  try { page = new URL(url, self.location.origin).searchParams.get('go'); } catch (e) {}
  event.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        if (client.url.includes(self.location.origin) && 'focus' in client) {
          return client.focus().then((c) => {
            try { (c || client).postMessage({ type: 'sj-open', page: page || 'notifications' }); } catch (e) {}
            return c;
          });
        }
      }
      if (clients.openWindow) return clients.openWindow(url);
    })
  );
});
