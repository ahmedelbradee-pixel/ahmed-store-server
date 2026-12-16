// Ahmed El-Bradee store app (PWA) service worker.
// Online always wins: pages and API are network-first so prices and orders
// are never stale. The cache is only an offline fallback plus static icons.
const CACHE = 'ae-store-v5';
const STATIC = ['/favicon-192.png', '/favicon-512.png', '/apple-touch-icon.png', '/favicon.ico', '/site.webmanifest', '/og-image.jpg'];

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(CACHE).then((c) => c.addAll(STATIC)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return; // never cache the API

  if (e.request.mode === 'navigate') {
    e.respondWith(
      fetch(e.request)
        .then((r) => {
          if (r.ok && url.pathname !== '/admin.html') {
            const copy = r.clone();
            caches.open(CACHE).then((c) => c.put(e.request, copy));
          }
          return r;
        })
        .catch(() => caches.match(e.request).then((m) => m || caches.match('/')))
    );
    return;
  }

  e.respondWith(
    caches.match(e.request).then((m) => m || fetch(e.request).then((r) => {
      if (r.ok && /\.(png|jpg|jpeg|ico|webmanifest)$/.test(url.pathname)) {
        const copy = r.clone();
        caches.open(CACHE).then((c) => c.put(e.request, copy));
      }
      return r;
    }))
  );
});

// App icon badge (like the phone): count pushes since the app was last
// opened, show the number on the installed app's icon, clear on open.
const BADGE_KEY = '/__badge_count__';
async function getBadgeCount() {
  try {
    const c = await caches.open(CACHE);
    const r = await c.match(BADGE_KEY);
    return r ? (parseInt(await r.text(), 10) || 0) : 0;
  } catch (e) { return 0; }
}
async function setBadgeCount(n) {
  try {
    const c = await caches.open(CACHE);
    await c.put(BADGE_KEY, new Response(String(n)));
  } catch (e) {}
  try {
    if (n > 0 && navigator.setAppBadge) await navigator.setAppBadge(n);
    else if (n === 0 && navigator.clearAppBadge) await navigator.clearAppBadge();
  } catch (e) {}
}
self.addEventListener('message', (e) => {
  if (e.data && e.data.type === 'clear-badge') e.waitUntil(setBadgeCount(0));
});

// Push notifications: new orders/customers for the owner, order updates
// for the customer.
self.addEventListener('push', (e) => {
  let data = {};
  try { data = e.data ? e.data.json() : {}; } catch (err) {}
  const title = data.title || 'Elbradee Store';
  e.waitUntil((async () => {
    await setBadgeCount((await getBadgeCount()) + 1);
    await self.registration.showNotification(title, {
      body: data.body || '',
      icon: '/favicon-192.png',
      badge: '/favicon-192.png',
      dir: 'rtl',
      lang: 'ar',
      data: { url: data.url || '/' },
    });
  })());
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = (e.notification.data && e.notification.data.url) || '/';
  e.waitUntil((async () => {
    await setBadgeCount(0);
    const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of clients) {
      if ('focus' in c) { c.navigate(url); return c.focus(); }
    }
    return self.clients.openWindow(url);
  })());
});
