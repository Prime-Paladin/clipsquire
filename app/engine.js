// Finds your kills in a recording and cuts vertical clips. Everything happens in this browser.
import * as mb from './lib/mediabunny.min.mjs';

export const SETTINGS = {
  gap: 45,          // kills this many seconds apart share a clip
  before: 3,        // seconds before the first kill
  after: 1.8,       // seconds after the last kill
  wait: 8,          // cut waits between kills longer than this
  same: 8,          // the same row seen again within this many seconds is one kill
  match: .72,       // how close the name has to be
  area: [.6, .02, 1, .34], // where the killfeed is: left, top, right, bottom
  look: 2,          // look at the killfeed at least this often
};
export const label = n => n === 5 ? 'Ace' : n + 'K';
const W = 1080, H = 1920, GAME_H = 1440, GAME_Y = 300;

// ---------- names ----------

const SWAP = { 0: 'o', 1: 'i', l: 'i', 5: 's', 8: 'b', 6: 'g', 2: 'z' };
/** Letters that look alike become the same letter, so names still match. */
const clean = s => s.toLowerCase().replace(/[^a-z0-9]/g, '').replace(/[01l5862]/g, c => SWAP[c]);
function same(a, b) { // characters in common, in order, longest pieces first
  let best = 0, x = 0, y = 0, row = [];
  for (let i = 0; i < a.length; i++) { const next = []; for (let j = 0; j < b.length; j++) if (a[i] === b[j]) { const k = next[j] = (row[j - 1] || 0) + 1; if (k > best) { best = k; x = i - k + 1; y = j - k + 1; } } row = next; }
  return best ? best + same(a.slice(0, x), b.slice(0, y)) + same(a.slice(x + best), b.slice(y + best)) : 0;
}
export function alike(a, b) { a = clean(a); b = clean(b); return a && b ? 2 * same(a, b) / (a.length + b.length) : 0; }

function lines(words) {
  const out = [];
  for (const w of words.filter(w => clean(w[4]).length > 1).sort((a, b) => a[2] + a[3] - b[2] - b[3])) {
    const mid = (w[2] + w[3]) / 2, last = out.at(-1);
    if (last && Math.abs(mid - last.mid) < (w[3] - w[2]) * .6) last.w.push(w); else out.push({ mid, w: [w] });
  }
  return out.map(l => l.w.sort((a, b) => a[0] - b[0]));
}

/** Rows with your name on the left (you got the kill) and someone else's on the right. */
export function myKills(words, me) {
  const out = [];
  for (const line of lines(words)) {
    const t = line.map(w => w[4]);
    if (/has(beenremoved|left|entered|joined)|the(game|match)$/.test(t.join('').toLowerCase().replace(/[^a-z]/g, ''))) continue;
    let victim;
    if (t.length > 1 && alike(t[0], me) >= SETTINGS.match) victim = t.at(-1);
    else {
      const all = t.join('');
      if (all.length < me.length + 3 || alike(all.slice(0, me.length), me) < SETTINGS.match) continue;
      victim = all.slice(me.length);
    }
    victim = victim.replace(/[^\x21-\x7e]/g, '').replace(/^[ ?.,|-]+|[ ?.,|-]+$/g, '');
    if (clean(victim).length < 2 || !/[a-z]/i.test(victim) || alike(victim, me) >= SETTINGS.match) continue;
    out.push({ victim, box: [Math.min(...line.map(w => w[0])), Math.min(...line.map(w => w[2])), Math.max(...line.map(w => w[1])), Math.max(...line.map(w => w[3]))] });
  }
  return out;
}

/** Follows rows from picture to picture so one kill is only counted once. */
class Tracker {
  constructor(me) { this.me = me; this.kills = []; }
  see(t, words, prev) {
    const fresh = [];
    for (const { victim, box } of myKills(words, this.me)) {
      const k = this.kills.findLast(k => t - k.last <= SETTINGS.same && alike(victim, k.victim) >= .6);
      if (k) { k.last = t; k.seen++; if (victim.length > k.victim.length) k.victim = victim; }
      else { const n = { t, prev, victim, rows: box, last: t, seen: 1 }; this.kills.push(n); fresh.push(n); }
    }
    return fresh;
  }
}

// ---------- the recording ----------

class Readers {
  constructor() {
    this.n = Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) >> 1));
    this.wait = new Map(); this.id = 0;
    this.all = Array.from({ length: this.n }, () => {
      const w = new Worker(new URL('./reader.js', import.meta.url), { type: 'module' });
      w.busy = 0;
      w.onmessage = ({ data }) => { const p = this.wait.get(data.id); this.wait.delete(data.id); w.busy--; data.error ? p.no(Error(data.error)) : p.ok(data.words); };
      w.onerror = e => { for (const p of this.wait.values()) p.no(Error(e.message || 'The text reader did not start.')); this.wait.clear(); };
      return w;
    });
  }
  read(img) {
    const w = this.all.reduce((a, b) => b.busy < a.busy ? b : a), id = ++this.id;
    w.busy++;
    return new Promise((ok, no) => { this.wait.set(id, { ok, no }); w.postMessage({ id, img }, img ? [img] : []); });
  }
}
let readers;

export async function open(file) {
  const input = new mb.Input({ source: new mb.BlobSource(file), formats: mb.ALL_FORMATS });
  const video = await input.getPrimaryVideoTrack().catch(() => null);
  if (!video) throw Error('That file isn’t a video he can open. Try the .mp4 you downloaded from Twitch.');
  if (!await video.canDecode()) throw Error('Your browser can’t play this kind of video. Try Chrome or Edge, or an .mp4 file.');
  let audio = await input.getPrimaryAudioTrack();
  if (audio && !await audio.canDecode()) audio = null;
  const w = video.displayWidth, h = video.displayHeight, [l, t, r, b] = SETTINGS.area;
  const start = await video.getFirstTimestamp(), end = await video.computeDuration();
  const stats = await video.computePacketStats(200);
  return { file, input, video, audio, w, h, start, end, fps: Math.min(60, Math.round(stats.averagePacketRate) || 30), scans: [], done: false,
    feed: { left: Math.round(w * l), top: Math.round(h * t), width: Math.round(w * (r - l)), height: Math.round(h * (b - t)) } };
}

const stop = s => { if (s?.aborted) throw new DOMException('Stopped', 'AbortError'); };

/** When to look: every full picture in the file, since those are quick to open, and in between if they're far apart. */
async function* moments(v) {
  const sink = new mb.EncodedPacketSink(v.video), o = { metadataOnly: true };
  let p = await sink.getFirstKeyPacket(o);
  while (p) {
    const next = await sink.getNextKeyPacket(p, o), end = next ? next.timestamp : v.end;
    const n = Math.max(1, Math.ceil((end - p.timestamp) / (SETTINGS.look * 1.1)));
    for (let i = 0; i < n; i++) yield p.timestamp + (end - p.timestamp) * i / n;
    p = next;
  }
}

/** Reads the killfeed all the way through. on({at, frame, found}) reports progress. */
export async function findKills(v, me, on, signal) {
  readers ||= new Readers();
  const track = new Tracker(me);
  if (!v.done) {
    await readers.read(null); // wait for the text reader to load
    v.scans = [];
    const sink = new mb.CanvasSink(v.video, { crop: v.feed, poolSize: 2 });
    const queue = [];
    let prev = v.start, lastAt = -1;
    const settle = async () => {
      const q = queue.shift(), words = await q.words;
      v.scans.push({ t: q.t, prev: q.prev, words });
      on({ at: q.t, found: track.see(q.t, words, q.prev) });
    };
    try {
      for await (const f of sink.canvasesAtTimestamps(moments(v))) {
        stop(signal);
        if (!f || f.timestamp <= lastAt) continue;
        lastAt = f.timestamp;
        on({ frame: f.canvas });
        queue.push({ t: f.timestamp, prev, words: readers.read(await createImageBitmap(f.canvas)) });
        prev = f.timestamp;
        while (queue.length >= readers.n * 2) await settle();
      }
      while (queue.length) await settle();
    } finally { for (const q of queue) q.words.catch(() => {}); }
    v.done = true;
  } else for (const s of v.scans) on({ at: s.t, found: track.see(s.t, s.words, s.prev) });

  // look closer to pin down the exact moment, and drop anything that was only a misread
  const sure = [];
  for (const k of track.kills) {
    stop(signal);
    const sink = new mb.CanvasSink(v.video, { crop: v.feed, poolSize: 2 }), times = [];
    for (let t = Math.max(v.start, k.prev - .05); t < Math.min(v.end, k.t + 1.2); t += .1) times.push(t);
    let first = null, seen = 0;
    for await (const f of sink.canvasesAtTimestamps(times)) {
      stop(signal);
      if (!f) continue;
      const mine = myKills(await readers.read(await createImageBitmap(f.canvas)), me);
      const row = mine.find(m => alike(m.victim, k.victim) >= .6);
      if (row) {
        seen++;
        first ||= { t: f.timestamp, rows: row.box };
        if (seen > 1) break;
      }
    }
    if (first && seen + k.seen > 2) sure.push({ ...k, ...first }); else on({ dropped: k });
  }
  return sure.sort((a, b) => a.t - b.t);
}

export function group(kills) {
  const runs = [];
  for (const k of kills) {
    const r = runs.at(-1);
    if (r && k.t - r.at(-1).t <= SETTINGS.gap && r.length < 5) r.push(k); else runs.push([k]);
  }
  return runs;
}

/** Names seen most often on the left side, for when yours isn't found. */
export function namesSeen(v) {
  const seen = [];
  for (const s of v.scans) for (const l of lines(s.words)) if (l.length > 1) {
    const n = l[0][4].replace(/[^\x21-\x7e]/g, ''); if (clean(n).length < 4) continue;
    const e = seen.find(e => alike(e.n, n) > .8); if (e) e.c++; else seen.push({ n, c: 1 });
  }
  return seen.filter(e => e.c > 1).sort((a, b) => b.c - a.c).slice(0, 6).map(e => e.n);
}

// ---------- cutting the clip ----------

/** Parts of the recording to keep, as [start, end]. Long waits between kills are cut. */
export function segments(run, v) {
  const s = SETTINGS, out = [], last = run.at(-1).t, end = Math.min(v.end, last + s.after);
  let start = Math.max(v.start, run[0].t - s.before);
  run.slice(1).forEach((b, i) => { if (b.t - run[i].t > s.wait) { out.push([start, run[i].t + 1.4]); start = b.t - s.before; } });
  out.push([start, end]);
  return out.filter(p => p[1] - p[0] > .05);
}

async function sound(v, segs, signal) {
  const rate = 48000, parts = [];
  const sink = new mb.AudioBufferSink(v.audio);
  for (const [a, b] of segs) {
    const n = Math.round((b - a) * rate), ctx = new OfflineAudioContext(2, n, rate);
    for await (const { buffer, timestamp } of sink.buffers(a, b)) {
      stop(signal);
      const s = ctx.createBufferSource(); s.buffer = buffer; s.connect(ctx.destination);
      s.start(Math.max(0, timestamp - a), Math.max(0, a - timestamp));
    }
    const r = await ctx.startRendering();
    parts.push([r.getChannelData(0), r.getChannelData(1)]);
  }
  const len = parts.reduce((s, p) => s + p[0].length, 0), out = new AudioBuffer({ length: len, numberOfChannels: 2, sampleRate: rate });
  let o = 0;
  for (const p of parts) {
    p.forEach((c, k) => { const f = Math.min(96, c.length >> 1); c = c.slice(); for (let i = 0; i < f; i++) { c[i] *= i / f; c[c.length - 1 - i] *= i / f; } out.copyToChannel(c, k, o); });
    o += p[0].length;
  }
  return out;
}

/** Makes one clip and returns it as a video file. */
export async function cut(v, run, on, signal) {
  const segs = segments(run, v), fps = v.fps, killAt = [], times = [];
  let len = 0;
  for (const [a, b] of segs) { for (const k of run) if (k.t >= a && k.t < b) killAt.push(len + k.t - a); len += b - a; }
  const total = Math.floor(len * fps);
  for (let i = 0, j = 0, o = 0; i < total; i++) {
    const t = i / fps;
    while (j < segs.length - 1 && t >= o + segs[j][1] - segs[j][0]) { o += segs[j][1] - segs[j][0]; j++; }
    times.push(segs[j][0] + t - o);
  }
  await document.fonts.load('800 120px Barlow');

  const c = new OffscreenCanvas(W, H), g = c.getContext('2d', { alpha: false }), tiny = new OffscreenCanvas(18, 32), tg = tiny.getContext('2d', { alpha: false }), mid = new OffscreenCanvas(108, 192), mg = mid.getContext('2d', { alpha: false });
  for (const x of [g, tg, mg]) x.imageSmoothingQuality = 'high';
  const words = label(run.length).toUpperCase();
  const cap = new OffscreenCanvas(W, 260), cg = cap.getContext('2d');
  cg.font = '800 120px Barlow'; cg.textAlign = 'center'; cg.textBaseline = 'middle'; cg.lineJoin = 'round';
  cg.lineWidth = 18; cg.strokeText(words, W / 2, 134); cg.fillStyle = '#fff'; cg.fillText(words, W / 2, 134);

  const pad = v.h * .009, rows = run.map((k, i) => {
    const [l, u, r, d] = k.rows, x = Math.max(0, v.feed.left + l - pad * 1.5), y = Math.max(0, v.feed.top + u - pad / 2);
    const w = Math.min(v.w - x, r - l + pad * 3), h = Math.min(v.h - y, d - u + pad), z = Math.min(960 / w, 330 / h, 2.4 * 1080 / v.h);
    return { x, y, w, h, z, on: killAt[i], pic: new OffscreenCanvas(Math.ceil(w), Math.ceil(h)) };
  });

  const vc = await mb.getFirstEncodableVideoCodec(['avc', 'vp9', 'av1'], { width: W, height: H });
  if (!vc) throw Error('Your browser can’t save video. Try Chrome or Edge on a computer.');
  const out = new mb.Output({ format: new mb.Mp4OutputFormat({ fastStart: 'in-memory' }), target: new mb.BufferTarget() });
  const pic = new mb.CanvasSource(c, { codec: vc, bitrate: fps > 40 ? 12e6 : 8e6, keyFrameInterval: 2 });
  out.addVideoTrack(pic, { frameRate: fps });
  const ac = v.audio && await mb.getFirstEncodableAudioCodec(['aac', 'opus'], { numberOfChannels: 2, sampleRate: 48000 });
  const snd = ac && new mb.AudioBufferSource({ codec: ac, bitrate: 192e3 });
  if (snd) out.addAudioTrack(snd);
  await out.start();
  try {
    const audio = snd && await sound(v, segs, signal);
    const adding = audio ? snd.add(audio).then(() => snd.close()) : null;
    adding?.catch(() => {});
    const gw = Math.min(v.w, v.h * W / GAME_H), sink = new mb.CanvasSink(v.video, { poolSize: 2 });
    let i = 0;
    for await (const f of sink.canvasesAtTimestamps(times)) {
      stop(signal);
      const t = i / fps;
      if (f) {
        const src = f.canvas, bw = Math.min(v.w, v.h * 9 / 16);
        tg.drawImage(src, (v.w - bw) / 2, 0, bw, v.h, 0, 0, 18, 32); mg.drawImage(tiny, 0, 0, 108, 192);
        g.drawImage(mid, 0, 0, W, H); g.fillStyle = '#0000004d'; g.fillRect(0, 0, W, H);
        let z = 1; for (const k of killAt) if (t >= k && t < k + .5) z += .06 * (1 - (t - k) / .5);
        const sw = gw / z, sh = v.h / z;
        g.drawImage(src, (v.w - sw) / 2, (v.h - sh) / 2, sw, sh, 0, GAME_Y, W, GAME_H);
        let y = GAME_Y + 150; // your rows only, newest on top, kept as they looked when the kill landed
        for (const r of rows.filter(r => t >= r.on && t < r.on + 3.5).reverse().slice(0, 3)) {
          if (t < r.on + .2) r.pic.getContext('2d').drawImage(src, r.x, r.y, r.w, r.h, 0, 0, r.pic.width, r.pic.height);
          g.drawImage(r.pic, (W - r.w * r.z) / 2, y, r.w * r.z, r.h * r.z); y += r.h * r.z + 8;
        }
        g.drawImage(cap, 0, 28);
      }
      await pic.add(t, 1 / fps);
      if (++i % 15 === 0) on?.(i / total);
    }
    pic.close(); await adding; await out.finalize();
  } catch (e) { await out.cancel().catch(() => {}); throw e; }
  return { blob: new Blob([out.target.buffer], { type: 'video/mp4' }), length: len };
}
