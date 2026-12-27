// Replaces only the OLD /sw.js registration. New installations register /app/sw.js.
// Let the open diary finish its draft. No automatic skipWaiting, claim, reload,
// cache deletion or DB writes. Old versions already prompt before SKIP_WAITING.
self.addEventListener('message', (event) => {
  if (event.data?.type !== 'SKIP_WAITING') return;
  event.waitUntil((async () => {
    // The old workbox-window can reload *every* controlled diary on takeover.
    // One tab cannot consent for another tab with an unsaved form.
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    if (windows.every(client => client.id === event.source?.id)) await self.skipWaiting();
  })());
});

const scope = self.registration.scope;
const oldPrecache = 'workbox-precache-v2-' + scope;
const newPrecache = 'workbox-precache-v2-' + new URL('app/', scope).href;

async function fromOldShell(path) {
  // Select this exact Workbox store; never search every origin cache.
  if (!await caches.has(oldPrecache)) return;
  return (await caches.open(oldPrecache)).match(new URL(path, scope).href, { ignoreSearch: true });
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;
  if (request.mode === 'navigate' && /^\/(?:index\.html|app\/?|app\/index\.html)?$/.test(url.pathname)) {
    event.respondWith(fetch(request).catch(async () => {
      // Old installed icons may still launch '/'. Once the new app is cached,
      // hand an offline navigation to its narrower scope; fragments are inherited.
      if ((url.pathname === '/' || url.pathname === '/index.html') && await caches.has(newPrecache))
        return Response.redirect(new URL('/app/' + url.search, scope).href, 302);
      return await fromOldShell('/index.html') || Response.error();
    }));
    return;
  }
  // Old lazy imports remain usable by an already-open diary, even after its
  // hashed bundles leave the server. Never match APIs or store new responses.
  if (/^\/(?:assets\/[^/]+\.(?:js|css|woff2)|fonts\/[^/]+\.woff2|telegram-web-app\.js|icon-(?:192|512)\.png|usnee-splash-icon\.svg)$/.test(url.pathname) && !url.search)
    event.respondWith(fromOldShell(url.pathname).then(hit => hit || fetch(request)));
});
