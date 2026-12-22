const CACHE_NAME = 'b3-analyzer-v8';
const ALERT_TABS = new Set(['financas', 'calendario', 'cfg', 'lembretes']);
const ASSETS_TO_CACHE = [
  './',
  './index.html',
  './manifest.json',
  './icon-192.png',
  './icon-512.png',
  './notification-badge.png?v=4',
  'https://fonts.googleapis.com/css2?family=Inter:wght@300;400;500;600;700;800&family=JetBrains+Mono:wght@400;500;600;700&display=swap',
  'https://unpkg.com/lightweight-charts@4.1.3/dist/lightweight-charts.standalone.production.js',
  'https://cdn.jsdelivr.net/npm/chart.js@4.4.0/dist/chart.umd.min.js'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      return cache.addAll(ASSETS_TO_CACHE).catch(() => {});
    })
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => {
      return Promise.all(
        keys.map((key) => {
          if (key !== CACHE_NAME) return caches.delete(key);
        })
      );
    })
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  // Arquivos do proprio site sempre revalidam no servidor (a hospedagem guarda por 1 h e o telefone ficava com a versao antiga)
  const sameOrigin = new URL(event.request.url).origin === self.location.origin;
  event.respondWith(
    (sameOrigin ? fetch(event.request, { cache: 'no-cache' }) : fetch(event.request)).catch(() => {
      return caches.match(event.request);
    })
  );
});

const GO_RE = /^(?:[a-z]{2,6}:[\w|:.\-]{1,100}|agenda|hist)$/;
self.addEventListener('push', (event) => {
  let payload = {};
  try { payload = event.data?.json() || {}; } catch {}
  event.waitUntil(self.registration.showNotification(
    typeof payload.title === 'string' ? payload.title : 'B3 Ações',
    {
      body: typeof payload.body === 'string' ? payload.body : 'Abra o app para conferir seus alertas.',
      icon: './icon-192.png',
      badge: './notification-badge.png?v=4',
      tag: typeof payload.tag === 'string' ? payload.tag : undefined,
      data: { tab: ALERT_TABS.has(payload.tab) ? payload.tab : 'financas', go: typeof payload.go === 'string' && GO_RE.test(payload.go) ? payload.go : '' }
    }
  ));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const tab = ALERT_TABS.has(event.notification.data?.tab) ? event.notification.data.tab : 'financas';
  const page = new URL('index.html', self.registration.scope);
  const go = typeof event.notification.data?.go === 'string' && GO_RE.test(event.notification.data.go) ? event.notification.data.go : '';
  page.searchParams.set('alert', tab);
  if (go) page.searchParams.set('go', go);
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const active = windows.find(client => new URL(client.url).origin === page.origin);
    if (active) {
      await active.focus();
      active.postMessage({ type: 'b3-notification-click', tab, go });
    } else {
      await self.clients.openWindow(page.href);
    }
  })());
});
