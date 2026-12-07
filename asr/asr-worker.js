// On-device speech recognition for Self-Tape Studio (works in the home-screen app, offline, nothing leaves the phone).
// Engine: sherpa-onnx (WebAssembly) + Kroko streaming English model. Files are cached once in Cache Storage.
importScripts('sherpa-web.js', 'sherpa-asr.js');
const CACHE = 'voice-kroko-v2';
const FILES = [
  ['tokens.txt', ['model/tokens.txt']],
  ['decoder.onnx', ['model/decoder.onnx']],
  ['joiner.onnx', ['model/joiner.onnx']],
  ['encoder.onnx', ['model/encoder.part0', 'model/encoder.part1', 'model/encoder.part2', 'model/encoder.part3', 'model/encoder.part4', 'model/encoder.part5', 'model/encoder.part6', 'model/encoder.part7']]
];
const TOTAL = 15203446 + 617488 + 336817 + 6310 + 70092599;
let M = null, rec = null, st = null, got = 0, lastText = '', ready = false, queue = [];

async function grab(url) {
  const c = await caches.open(CACHE);
  let r = await c.match(url);
  if (!r) {
    r = await fetch(url, { cache: 'no-store' });
    if (!r.ok) throw new Error('download failed (' + r.status + ') for ' + url);
    const buf = await r.arrayBuffer();
    await c.put(url, new Response(buf));
    got += buf.byteLength; post({ type: 'progress', pct: Math.round(got / TOTAL * 100) });
    return new Uint8Array(buf);
  }
  const buf = await r.arrayBuffer(); got += buf.byteLength; post({ type: 'progress', pct: Math.round(got / TOTAL * 100) });
  return new Uint8Array(buf);
}
const post = m => self.postMessage(m);
async function join(parts) {             // files are stored in <10 MB pieces so a Netlify drag-and-drop deploy stays happy
  const bufs = []; for (const p of parts) bufs.push(await grab(p));
  let n = 0; bufs.forEach(b => n += b.length);
  const all = new Uint8Array(n); let o = 0; bufs.forEach(b => { all.set(b, o); o += b.length; });
  return all;
}

async function init() {
  const wasm = await join(['engine.part0', 'engine.part1']);
  M = await Module({ wasmBinary: wasm.buffer, print: () => {}, printErr: () => {} });
  try { M.FS.mkdir('/m'); } catch (e) {}
  for (const [name, parts] of FILES) M.FS.writeFile('/m/' + name, await join(parts));
  rec = createOnlineRecognizer(M, {
    featConfig: { sampleRate: 16000, featureDim: 80 },
    modelConfig: { transducer: { encoder: '/m/encoder.onnx', decoder: '/m/decoder.onnx', joiner: '/m/joiner.onnx' }, tokens: '/m/tokens.txt', numThreads: 1, provider: 'cpu', debug: 0, modelType: '' },
    decodingMethod: 'greedy_search', enableEndpoint: 1, rule1MinTrailingSilence: 2.0, rule2MinTrailingSilence: 0.9, rule3MinUtteranceLength: 25
  });
  st = rec.createStream();
  ready = true; post({ type: 'ready' });
  queue.forEach(feed); queue = [];
}
function feed(m) {
  st.acceptWaveform(m.rate, m.data);
  while (rec.isReady(st)) rec.decode(st);
  const t = rec.getResult(st).text.trim();
  if (t !== lastText) { lastText = t; post({ type: 'partial', text: t }); }
  if (rec.isEndpoint(st)) { if (t) post({ type: 'final', text: t }); rec.reset(st); lastText = ''; }
}
// Listen back to a stretch of a finished take (16 kHz mono) and return every word with the time it started.
// Used by the editor to find "that's a keeper" on the tape itself, even if it was missed live.
function scan(m) {
  const s2 = rec.createStream(), pcm = m.pcm, step = 1600;
  for (let i = 0; i < pcm.length; i += step) { s2.acceptWaveform(16000, pcm.subarray(i, Math.min(pcm.length, i + step))); while (rec.isReady(s2)) rec.decode(s2); }
  s2.acceptWaveform(16000, new Float32Array(8000)); s2.inputFinished(); while (rec.isReady(s2)) rec.decode(s2);
  const r = rec.getResult(s2), toks = r.tokens || [], ts = r.timestamps || [], out = [];
  for (let i = 0; i < toks.length; i++) {
    const tk = toks[i], t = (ts[i] || 0) + (m.offset || 0);
    if (/^[▁ ]/.test(tk) || !out.length) out.push({ w: tk.replace(/^[▁ ]+/, ''), t }); else out[out.length - 1].w += tk;
  }
  try { s2.free && s2.free(); } catch (x) {}
  post({ type: 'scanned', id: m.id, words: out.filter(x => x.w), text: r.text || '' });
}
self.onmessage = e => {
  const m = e.data;
  if (m.type === 'scan') { if (ready) { try { scan(m); } catch (err) { post({ type: 'scanned', id: m.id, words: [], err: String(err) }); } } else post({ type: 'scanned', id: m.id, words: [], err: 'not ready' }); return; }
  if (m.type === 'init') init().catch(err => post({ type: 'error', msg: String(err && err.message || err) }));
  else if (m.type === 'audio') { if (ready) feed(m); else if (queue.length < 20) queue.push(m); }
  else if (m.type === 'reset') { if (ready) { rec.reset(st); lastText = ''; } }
};
