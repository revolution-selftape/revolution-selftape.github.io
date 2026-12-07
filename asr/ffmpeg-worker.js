// The editor: joins and trims keepers WITHOUT re-encoding (stream copy), so the finished file is a normal MP4 with a
// real timeline and duration — no frozen picture, no "Live Broadcast". Re-encodes only if a file is over the size limit.
importScripts('ff/ffmpeg-core.js');
const FF_CACHE = 'editor-ffmpeg-v1', FF_PARTS = ['ff/core.part0', 'ff/core.part1', 'ff/core.part2', 'ff/core.part3'];
let ffCore = null, ffLog = [];
async function ffGrab(url) {
  const c = await caches.open(FF_CACHE); let r = await c.match(url);
  if (!r) { r = await fetch(url, { cache: 'no-store' }); if (!r.ok) throw new Error('download failed ' + url); const b = await r.arrayBuffer(); await c.put(url, new Response(b)); return new Uint8Array(b); }
  return new Uint8Array(await r.arrayBuffer());
}
async function ffLoad() {
  if (ffCore) return ffCore;
  const bufs = []; for (const p of FF_PARTS) bufs.push(await ffGrab(p));
  let n = 0; bufs.forEach(b => n += b.length); const wasm = new Uint8Array(n); let o = 0; bufs.forEach(b => { wasm.set(b, o); o += b.length; });
  ffCore = await createFFmpegCore({ wasmBinary: wasm.buffer });
  ffCore.setLogger(m => { ffLog.push(m.message); if (ffLog.length > 400) ffLog.shift(); });
  ffCore.setProgress(p => self.postMessage({ type: 'progress', p: p.progress, t: p.time }));
  return ffCore;
}
function run(args) { ffLog = []; ffCore.reset && ffCore.reset(); const rc = ffCore.exec(...args); return rc; }
function durOf(name) {   // read duration from ffmpeg's own probe output
  run(['-hide_banner', '-i', name]); const m = ffLog.join('\n').match(/Duration: (\d+):(\d+):([\d.]+)/);
  return m ? (+m[1]) * 3600 + (+m[2]) * 60 + (+m[3]) : 0;
}
self.onmessage = async e => {
  const m = e.data;
  try {
    if (m.type === 'warm') { await ffLoad(); self.postMessage({ type: 'ready' }); return; }
    if (m.type === 'pcm') {             // audio only, 16 kHz mono float, from m.from to the end (for the keeper finder)
      const ff = await ffLoad(), FS = ff.FS, inN = `a_in.${m.ext || 'mp4'}`;
      FS.writeFile(inN, new Uint8Array(m.data));
      const rc = run(['-hide_banner', '-y', '-ss', String(m.from || 0), '-i', inN, '-vn', '-ac', '1', '-ar', '16000', '-f', 'f32le', 'a_out.pcm']);
      try { FS.unlink(inN); } catch (x) {}
      if (rc !== 0) { self.postMessage({ type: 'fail', id: m.id, msg: 'audio failed' }); return; }
      const d = FS.readFile('a_out.pcm'); try { FS.unlink('a_out.pcm'); } catch (x) {}
      const buf = d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength); self.postMessage({ type: 'pcm', id: m.id, data: buf }, [buf]); return;
    }
    if (m.type !== 'edit') return;
    const ff = await ffLoad(), FS = ff.FS, ext0 = m.ext || 'mp4';
    if (m.audio) {   // voiceover: trim each keeper, join, even out the level, one MP3 (M4A if MP3 isn't available)
      const parts = [];
      for (let i = 0; i < m.clips.length; i++) {
        const c = m.clips[i], inN = `in${i}.${ext0}`, outN = `p${i}.wav`;
        FS.writeFile(inN, new Uint8Array(c.data));
        const args = ['-hide_banner', '-y', '-i', inN];
        if (c.start) args.push('-ss', String(c.start));
        if (c.end) args.push('-t', String(Math.max(0.3, c.end - (c.start || 0))));
        args.push('-vn', '-ac', '1', '-ar', '48000', '-c:a', 'pcm_s16le', outN);
        const rc = run(args); try { FS.unlink(inN); } catch (x) {}
        if (rc !== 0) throw new Error('audio trim failed: ' + ffLog.slice(-4).join(' | '));
        parts.push(outN); self.postMessage({ type: 'progress', p: 0.6 * (i + 1) / m.clips.length });
      }
      // even out the level; a little room at the end
      FS.writeFile('list.txt', parts.map(p => `file '${p}'`).join('\n'));
      const af = 'apad=pad_dur=0.6,loudnorm=I=-16:TP=-1.5:LRA=11,aresample=48000';
      let out = 'out.mp3', mime = 'audio/mpeg';
      let rc = run(['-hide_banner', '-y', '-f', 'concat', '-safe', '0', '-i', 'list.txt', '-af', af, '-ac', '1', '-c:a', 'libmp3lame', '-b:a', '192k', out]);
      if (rc !== 0) { out = 'out.m4a'; mime = 'audio/mp4'; rc = run(['-hide_banner', '-y', '-f', 'concat', '-safe', '0', '-i', 'list.txt', '-af', af, '-ac', '1', '-c:a', 'aac', '-b:a', '192k', out]); }
      if (rc !== 0) throw new Error('audio join failed: ' + ffLog.slice(-4).join(' | '));
      const data = FS.readFile(out), dur = durOf(out);
      [...parts, 'list.txt', 'out.mp3', 'out.m4a'].forEach(f => { try { FS.unlink(f); } catch (x) {} });
      const buf = data.slice().buffer;
      self.postMessage({ type: 'done', id: m.id, data: buf, dur, mime }, [buf]); return;
    }
    // Sharpening (or a precise trim) means one re-encode of every piece with identical settings, so they still join cleanly.
    const enc = m.clips.some(c => c.sharp);
    const ext = enc ? 'mp4' : ext0;
    let W = 0, H = 0, total = 0;
    for (let i = 0; i < m.clips.length; i++) { const c = m.clips[i]; FS.writeFile(`in${i}.${ext0}`, new Uint8Array(c.data)); total += Math.max(0.5, (c.end || durOf(`in${i}.${ext0}`) || 30) - (c.start || 0)); }
    if (enc) {   // frame size of the first piece decides the canvas; bitrate fits the casting site's size limit in this same pass
      run(['-hide_banner', '-i', `in0.${ext0}`]); const mm = ffLog.join('\n').match(/Video:.*?(\d{3,5})x(\d{3,5})/); W = mm ? +mm[1] : 1920; H = mm ? +mm[2] : 1080;
    }
    const capK = m.maxBytes ? Math.floor((m.maxBytes * 8 * 0.9 / Math.max(1, total)) / 1000) - 192 : 12000;
    const vK = Math.max(1500, Math.min(H >= 1000 ? 12000 : 7000, capK));
    const parts = [];
    for (let i = 0; i < m.clips.length; i++) {
      const c = m.clips[i], inN = `in${i}.${ext0}`, outN = `p${i}.${ext}`;
      let args;
      if (!enc) {
        args = ['-hide_banner', '-y', '-fflags', '+genpts'];
        if (c.start) args.push('-ss', String(c.start));
        args.push('-i', inN);
        if (c.end) args.push('-t', String(Math.max(0.5, c.end - (c.start || 0))));
        args.push('-map', '0:v:0?', '-map', '0:a:0?', '-c', 'copy', '-shortest', '-avoid_negative_ts', 'make_zero');
        if (ext === 'mp4') args.push('-movflags', '+faststart');
      } else {
        const vf = [`scale=${W}:${H}:force_original_aspect_ratio=decrease`, `pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2`, 'setsar=1', 'fps=30'];
        if (c.sharp) vf.push('unsharp=5:5:0.8:3:3:0.0');
        args = ['-hide_banner', '-y', '-i', inN];
        if (c.start) args.push('-ss', String(c.start));                  // after -i: frame-exact
        if (c.end) args.push('-t', String(Math.max(0.5, c.end - (c.start || 0))));
        args.push('-map', '0:v:0', '-map', '0:a:0?', '-vf', vf.join(','), '-c:v', 'libx264', '-preset', 'superfast', '-profile:v', 'high', '-pix_fmt', 'yuv420p',
          '-b:v', vK + 'k', '-maxrate', Math.round(vK * 1.3) + 'k', '-bufsize', (vK * 2) + 'k', '-g', '60',
          '-c:a', 'aac', '-b:a', '160k', '-ar', '48000', '-ac', '2', '-af', 'aresample=async=1', '-shortest', '-movflags', '+faststart');
      }
      args.push(outN);
      const rc = run(args);
      try { FS.unlink(inN); } catch (x) {}
      if (rc !== 0) throw new Error((enc ? 'encode' : 'trim') + ' failed: ' + ffLog.slice(-4).join(' | '));
      parts.push(outN);
      self.postMessage({ type: 'progress', p: (i + 1) / m.clips.length });
    }
    let out = `out.${ext}`;
    if (parts.length === 1) out = parts[0];
    else {
      FS.writeFile('list.txt', parts.map(p => `file '${p}'`).join('\n'));
      const args = ['-hide_banner', '-y', '-f', 'concat', '-safe', '0', '-i', 'list.txt', '-c', 'copy', '-avoid_negative_ts', 'make_zero'];
      if (ext === 'mp4') args.push('-movflags', '+faststart');
      args.push(out);
      if (run(args) !== 0) throw new Error('join failed: ' + ffLog.slice(-4).join(' | '));
    }
    let data = FS.readFile(out), dur = durOf(out);
    if (m.maxBytes && data.length > m.maxBytes && dur > 0) {     // too big for the site: one re-encode to fit (keeps 1080p unless the limit is tiny)
      const kbps = Math.max(300, Math.floor((m.maxBytes * 8 * 0.92 / dur) / 1000) - 160);
      const args = ['-hide_banner', '-y', '-i', out, '-c:v', 'libx264', '-preset', 'veryfast', '-profile:v', 'high', '-pix_fmt', 'yuv420p', '-b:v', kbps + 'k', '-maxrate', kbps + 'k', '-bufsize', (kbps * 2) + 'k'];
      if (kbps < 2500) args.push('-vf', 'scale=-2:min(ih\\,720)');
      args.push('-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', 'fit.mp4');
      if (run(args) !== 0) throw new Error('resize failed: ' + ffLog.slice(-4).join(' | '));
      data = FS.readFile('fit.mp4'); dur = durOf('fit.mp4'); try { FS.unlink('fit.mp4'); } catch (x) {}
    }
    [...parts, 'list.txt', `out.${ext}`, ...m.clips.map((c, i) => `in${i}.${ext0}`)].forEach(f => { try { FS.unlink(f); } catch (x) {} });
    const buf = data.slice().buffer;
    self.postMessage({ type: 'done', id: m.id, data: buf, dur, mime: ext === 'mp4' ? 'video/mp4' : 'video/webm' }, [buf]);
  } catch (err) { self.postMessage({ type: 'fail', id: m.id, msg: String(err && err.message || err) }); }
};
