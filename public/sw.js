// sw.js — the small service worker that makes Orbital installable as a PWA and
// speeds up repeat launches.  Orbital is inherently online (live TLEs, streamed
// imagery), so we don't pretend to run offline — we just:
//   • serve navigations network-first with a 3 s timeout, so a fresh GitHub
//     Pages deploy always wins on the next launch, but a flaky cellular link
//     falls back to the cached shell instead of hanging the installed app;
//   • cache the app's own hashed bundles stale-while-revalidate, so the second
//     open is fast and light on data;
//   • leave models/ and textures/ to the plain HTTP cache — they're large
//     (multi-MB), immutable-ish, and double-storing them bloated phones'
//     Cache Storage without making anything faster;
//   • leave cross-origin requests (map tiles) and the satellite data untouched;
//   • warm the cache on the FIRST visit.  A service worker only sees requests
//     made after it takes control, and on a first visit that is after the page
//     has already loaded its shell and bundles — so without help the cache is
//     empty until the second visit, and "install it, then open it on a bad
//     connection" got the browser's error page.  The page sends a 'warm'
//     message listing what it loaded (main.js) and we store copies.
// Bump the version on strategy changes; activate() drops old app caches but
// spares the orbital-data-* caches data.js owns.
const CACHE = 'orbital-v2';

self.addEventListener('install', () => self.skipWaiting());

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((k) => k.startsWith('orbital-v') && k !== CACHE).map((k) => caches.delete(k)),
      ))
      .then(() => self.clients.claim()),
  );
});

const HEAVY = (path) => path.includes('/models/') || path.includes('/textures/') || path.includes('/fallback/') || path.includes('/galaxy/')
  // The satellite data (data/*.tle, satcat.json, meta.json): data.js keeps its
  // own copy and decides when to ask for newer — a second copy here would be
  // 4 MB of waste, and a cached meta.json would hide new data.
  || path.includes('/data/');
// version.json is how a running page learns a newer build is live (version.js);
// a cached copy would defeat it, so it always goes to the network.
// missions/recent.json is refreshed twice a week with must-revalidate headers.
const LIVE = (path) => path.endsWith('/version.json') || path.includes('/missions/');

// The bundle name with its content hash stripped (index-Bq2yBMCG.js -> index.js),
// so we can recognise and drop the previous deploy's copy of the same asset.
const family = (path) => path.replace(/-[A-Za-z0-9_-]{8}(\.[a-z0-9]+)$/, '$1');

// After caching a fresh hashed asset, delete any older-hash siblings of it —
// otherwise Cache Storage accrues a full copy of the app (~4 MB) per deploy.
async function evictOldSiblings(cache, keepPath) {
  const fam = family(keepPath);
  const deletes = [];
  for (const r of await cache.keys()) {
    const p = new URL(r.url).pathname;
    if (p !== keepPath && p.includes('/assets/') && family(p) === fam) deletes.push(cache.delete(r));
  }
  await Promise.all(deletes);
}

self.addEventListener('message', (e) => {
  const urls = e.data?.type === 'warm' && Array.isArray(e.data.urls) ? e.data.urls.slice(0, 300) : null;
  if (!urls) return;
  e.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    for (const u of urls) {
      try {
        const url = new URL(u, self.location.href);
        url.hash = '';
        if (url.origin !== self.location.origin) continue;                       // ours only
        if (url.pathname.startsWith('/__data/') || HEAVY(url.pathname) || LIVE(url.pathname)) continue; // same exclusions as fetch
        if (await cache.match(url.href)) continue;
        const res = await fetch(url.href);   // moments after the page load, so normally straight from the HTTP cache
        if (!res.ok) continue;
        await cache.put(url.href, res);
        if (url.pathname.includes('/assets/')) await evictOldSiblings(cache, url.pathname);
      } catch { /* offline or a bad URL — skip it */ }
    }
  })());
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;   // map tiles: straight to network
  if (url.pathname.startsWith('/__data/')) return;   // data.js's Cache API namespace, not ours
  if (HEAVY(url.pathname)) return;                   // big assets ride the HTTP cache
  if (LIVE(url.pathname)) return;                    // must never be answered from cache

  if (req.mode === 'navigate') {                      // app shell: network-first (3 s) → cache fallback
    const cached = caches.match(req);
    const net = fetch(req);
    e.waitUntil(net.then((res) => {
      if (res.ok) {   // never cache a 404/503/captive-portal page as the app shell
        const c = res.clone();
        return caches.open(CACHE).then((ca) => ca.put(req, c));
      }
      return undefined;
    }).catch(() => undefined));
    e.respondWith((async () => {
      try {
        return await Promise.race([
          net,
          new Promise((_, rej) => setTimeout(() => rej(new Error('nav-timeout')), 3000)),
        ]);
      } catch {
        return (await cached) || net;   // reuse the in-flight request instead of duplicating it
      }
    })());
    return;
  }

  let bgDone = Promise.resolve();
  const resPromise = caches.open(CACHE).then((cache) =>
    cache.match(req).then((hit) => {
      const net = fetch(req).then((res) => {
        if (res.ok) {
          bgDone = cache.put(req, res.clone())
            .then(() => evictOldSiblings(cache, url.pathname))
            .catch(() => undefined);
        }
        return res;
      }).catch(() => hit);
      return hit || net;
    }),
  );
  e.respondWith(resPromise);
  e.waitUntil(resPromise.then(() => bgDone).catch(() => undefined));
});
