// The reader: speaks the other characters' lines with on-device voices (KittenTTS, 4 male + 4 female).
// iPhone's built-in speech voice goes silent and mutes the microphone while the app is listening, so the app makes
// the audio itself and plays it through the same audio channel as the mic. Files are cached once in Cache Storage.
var exports = {};
importScripts('sherpa-web.js', 'sherpa-tts.js', 'phonemizer.js');
const rd_phonemize = exports.phonemize;
const rd_CACHE = 'reader-kitten-v1';
const rd_ENGINE = ['engine.part0', 'engine.part1'];
const rd_MODEL = ['reader/model.part0', 'reader/model.part1', 'reader/model.part2'];
let rdM = null, rdTts = null, rdReady = false, rdJobs = [], rdBusy = false;
const rd_post = (m, t) => self.postMessage(m, t || []);

async function rd_grab(url) {
  const c = await caches.open(rd_CACHE);
  let r = await c.match(url);
  if (!r) {
    // the engine pieces may already be cached by the listener
    const v = await caches.open('voice-kroko-v2'); r = await v.match(url);
  }
  if (!r) { r = await fetch(url, { cache: 'no-store' }); if (!r.ok) throw new Error('download failed (' + r.status + ') ' + url); const b = await r.arrayBuffer(); await c.put(url, new Response(b)); return new Uint8Array(b); }
  return new Uint8Array(await r.arrayBuffer());
}
async function rd_join(parts) { const bufs = []; for (const p of parts) bufs.push(await rd_grab(p)); let n = 0; bufs.forEach(b => n += b.length); const a = new Uint8Array(n); let o = 0; bufs.forEach(b => { a.set(b, o); o += b.length; }); return a; }

async function rd_init() {
  const wasm = await rd_join(rd_ENGINE);
  rdM = await Module({ wasmBinary: wasm.buffer, print: () => {}, printErr: () => {} });
  try { rdM.FS.mkdir('/r'); } catch (e) {}
  rdM.FS.writeFile('/r/model.onnx', await rd_join(rd_MODEL));
  rdM.FS.writeFile('/r/voices.bin', await rd_grab('reader/voices.bin'));
  rdM.FS.writeFile('/r/tokens.txt', await rd_grab('reader/tokens.txt'));
  rdTts = createOfflineTts(rdM, {
    offlineTtsModelConfig: { offlineTtsKittenModelConfig: { model: '/r/model.onnx', voices: '/r/voices.bin', tokens: '/r/tokens.txt' }, numThreads: 1, debug: 0, provider: 'cpu' },
    maxNumSentences: 1
  });
  await rd_phonemize('ready', 'en-us');            // warm up the phonemizer
  rdReady = true; rd_post({ type: 'ready' }); rd_pump();
}
// text → IPA, keeping punctuation (it shapes the delivery), in pieces short enough for the model
async function rd_chunks(text) {
  const parts = text.replace(/\s+/g, ' ').match(/[^,.!?;:…—–-]+[,.!?;:…—–-]*/g) || [text];
  const out = []; let cur = '';
  for (const p of parts) {
    const m = p.match(/^(.*?)([,.!?;:…—–-]*)\s*$/s); if (!m[1].trim()) continue;
    const ipa = (await rd_phonemize(m[1].trim(), 'en-us')).join(' ');
    let punct = (m[2] || '').replace(/[…]/g, '.').replace(/[—–-]+/g, ',').slice(0, 1);
    const piece = ipa + punct;
    if (cur && (cur + ' ' + piece).length > 280) { out.push(cur); cur = piece; } else cur = cur ? cur + ' ' + piece : piece;
    if (/[.!?]$/.test(punct) && cur.length > 140) { out.push(cur); cur = ''; }
  }
  if (cur) out.push(cur);
  return out;
}
async function rd_make(job) {
  const pieces = await rd_chunks(job.text), bufs = []; let rate = 24000, n = 0;
  for (const ipa of pieces) {
    const a = rdTts.generateWithConfig(job.text, { phonemeCodepoints: [Array.from(ipa).map(c => c.codePointAt(0))], sid: job.sid, speed: job.speed || 1 });
    rate = a.sampleRate; bufs.push(a.samples); n += a.samples.length;
    const gap = new Float32Array(Math.round(rate * 0.12)); bufs.push(gap); n += gap.length;
  }
  const all = new Float32Array(n); let o = 0; bufs.forEach(b => { all.set(b, o); o += b.length; });
  return { samples: all, rate };
}
async function rd_pump() {
  if (rdBusy || !rdReady) return; rdBusy = true;
  while (rdJobs.length) {
    const j = rdJobs.shift();
    try { const a = await rd_make(j); rd_post({ type: 'audio', key: j.key, samples: a.samples, rate: a.rate }, [a.samples.buffer]); }
    catch (e) { rd_post({ type: 'fail', key: j.key, msg: String(e && e.message || e) }); }
  }
  rdBusy = false;
}
self.onmessage = e => {
  const m = e.data;
  if (m.type === 'init') rd_init().catch(err => rd_post({ type: 'error', msg: String(err && err.message || err) }));
  else if (m.type === 'say') {                    // urgent lines jump the queue; background lines wait their turn
    if (rdJobs.some(j => j.key === m.key)) { if (m.urgent) { const i = rdJobs.findIndex(j => j.key === m.key); rdJobs.unshift(rdJobs.splice(i, 1)[0]); } }
    else if (m.urgent) rdJobs.unshift(m); else rdJobs.push(m);
    rd_pump();
  }
};
