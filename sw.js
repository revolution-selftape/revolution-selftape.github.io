// Offline cache for Revolution. Bump VERSION whenever files change (users' data is never in this cache).
const VERSION = 'rev-v1.4';
const FILES = ['./', './index.html', './manifest.webmanifest', './icon.png', './rev/parse.js', './rev/gmail.js', './rev/app.js', './guide.html', './start.html', './guide.css',
  './lib/mammoth.browser.min.js', './lib/pdf.min.js', './lib/pdf.worker.min.js', './asr/asr-worker.js', './asr/sherpa-web.js', './asr/sherpa-asr.js', './asr/reader-worker.js', './asr/sherpa-tts.js', './asr/phonemizer.js', './asr/ffmpeg-worker.js', './asr/ff/ffmpeg-core.js'];
self.addEventListener('install', e => { e.waitUntil(caches.open(VERSION).then(c => c.addAll(FILES)).then(() => self.skipWaiting())); });
// only clear old copies of the app itself — the voice engine keeps its own one-time download
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('rev-') && k !== VERSION).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== self.location.origin) return;   // never cache the queue or anything off-site
  if (/\/asr\/(model\/|reader\/|ff\/core|engine\.part)/.test(url.pathname)) return;                      // big voice files: cached by the voice engine itself
  e.respondWith(fetch(e.request).then(r => {                                   // network first, so updates show up; cache is the offline fallback
    const copy = r.clone(); caches.open(VERSION).then(c => c.put(e.request, copy)).catch(() => {}); return r;
  }).catch(() => caches.match(e.request, { ignoreSearch: true }).then(hit => hit || caches.match('./index.html'))));
});
