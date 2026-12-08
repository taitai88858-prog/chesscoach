// Offline cache for the app shell and the engine (~2 MB), so the coach opens instantly.
// App code is network-first (updates show up right away); engine/libs are cache-first.
const CACHE = 'coach-v19';
const SHELL = ['./', 'index.html', 'js/app.js', 'js/engine.js', 'js/analysis.js', 'js/coach.js', 'js/chat.js', 'js/pieces.js', 'js/gamerating.js', 'js/strategy.js', 'js/study.js', 'js/principles.js', 'js/level.js', 'js/values.js', 'js/chesscom.js', 'lib/chess.js',
  'lib/chessground.min.js', 'lib/chessground.base.css', 'lib/chessground.brown.css', 'lib/chessground.cburnett.css',
  'engine/stockfish-19-lite-single.js', 'engine/stockfish-19-lite-single.wasm', 'manifest.webmanifest', 'icons/icon-180.png'];
self.addEventListener('install', (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL))); self.skipWaiting(); });
self.addEventListener('activate', (e) => { e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k))))); self.clients.claim(); });
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return; // Lichess API: always live
  const heavy = /\/(engine|lib)\//.test(url.pathname);
  e.respondWith(heavy
    ? caches.match(e.request).then((r) => r || fetch(e.request).then((res) => { const cp = res.clone(); caches.open(CACHE).then((c) => c.put(e.request, cp)); return res; }))
    : fetch(e.request).then((res) => { const cp = res.clone(); caches.open(CACHE).then((c) => c.put(e.request, cp)); return res; }).catch(() => caches.match(e.request)));
});
