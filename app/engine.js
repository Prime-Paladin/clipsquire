// Finds your kills in a recording and cuts vertical clips. Everything happens in this browser.
import * as mb from './lib/mediabunny.min.mjs';
import { readIcon, countShots, whitedOut } from './judge.js?v=12';

export const SETTINGS = {
  gap: 45,          // kills this many seconds apart share a clip
  lead: 10,         // the clip starts this many seconds before the first kill, for build-up
  before: 3,        // after a cut inside the clip, pick up this many seconds before the next kill
  after: 2.2,       // seconds after the last kill
  wait: 8,          // cut waits between kills longer than this
  same: 8,          // the same row seen again within this many seconds is one kill
  match: .72,       // how close the name has to be
  area: [.6, .02, 1, .34], // where the killfeed is: left, top, right, bottom
  look: 2,          // look at the killfeed at least this often
};
export const label = n => n === 5 ? 'Ace' : n + 'K';
const W = 1080, H = 1920;
const BLEND = .45, END = 2.4; // seconds one shot melts into the next, and seconds of the closing card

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
    if (/has(beenremoved|left|entered|joined|found|located|pickedup|dropped|planted)|the(game|match|b[o0]m?.?b?s?|defuser)$/.test(t.join('').toLowerCase().replace(/[^a-z]/g, ''))) continue;
    let victim;
    if (t.length > 1 && alike(t[0], me) >= SETTINGS.match) victim = t.at(-1);
    else {
      const all = t.join('');
      if (all.length < me.length + 3 || alike(all.slice(0, me.length), me) < SETTINGS.match) continue;
      victim = all.slice(me.length);
    }
    victim = victim.replace(/[^\w.-]/g, '').replace(/^[ ?.,|-]+|[ ?.,|-]+$/g, '');
    if (clean(victim).length < 2 || !/[a-z]/i.test(victim) || alike(victim, me) >= SETTINGS.match || clean(me).endsWith(clean(victim))) continue;
    out.push({ victim, name: line[0].slice(0, 4), box: [Math.min(...line.map(w => w[0])), Math.min(...line.map(w => w[2])), Math.max(...line.map(w => w[1])), Math.max(...line.map(w => w[3]))] });
  }
  return out;
}

/** Keeps the spelling that agrees best with every other time the name was read. */
function vote(k, name) {
  k.votes[name] = (k.votes[name] || 0) + 1;
  const all = Object.entries(k.votes), fit = n => all.reduce((s, [o, c]) => s + c * 2 * same(n, o) / (n.length + o.length), 0);
  k.victim = all.map(([n]) => n).reduce((a, b) => fit(b) > fit(a) + 1e-9 ? b : a);
}

/** Follows rows from picture to picture so one kill is only counted once. */
class Tracker {
  constructor(me) { this.me = me; this.kills = []; }
  see(t, words, prev) {
    const fresh = [];
    for (const { victim, box } of myKills(words, this.me)) {
      const k = this.kills.findLast(k => t - k.last <= SETTINGS.same && alike(victim, k.victim) >= .6);
      if (k) { k.last = t; k.seen++; vote(k, victim); }
      else { const n = { t, prev, victim, rows: box, last: t, seen: 1, votes: { [victim]: 1 } }; this.kills.push(n); fresh.push(n); }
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
      const w = new Worker(new URL('./reader.js?v=11', import.meta.url), { type: 'module' });
      w.busy = 0;
      w.onmessage = ({ data }) => { const p = this.wait.get(data.id); this.wait.delete(data.id); w.busy--; data.error ? p.no(Error(data.error)) : p.ok(data.words || data.people); };
      w.onerror = e => { for (const p of this.wait.values()) p.no(Error(e.message || 'The text reader did not start.')); this.wait.clear(); };
      return w;
    });
  }
  /** People in a picture, as [left, top, right, bottom, sureness]. */
  people(img) { return this.read(img, 'people'); }
  read(img, job = 'text') {
    const w = this.all.reduce((a, b) => b.busy < a.busy ? b : a), id = ++this.id;
    w.busy++;
    return new Promise((ok, no) => { this.wait.set(id, { ok, no }); w.postMessage({ id, img, job }, img ? [img] : []); });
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
        vote(k, row.victim);
        // rows slide in, so use where this one comes to rest
        first ||= { t: f.timestamp };
        first.rows = row.box; first.name = row.name; first.rest = f.timestamp - first.t; first.pic = await createImageBitmap(f.canvas);
        if (first.rest > .42) break;
      }
    }
    if (!first || seen + k.seen < 3 || sure.some(s => Math.abs(s.t - first.t) < SETTINGS.same && alike(s.victim, k.victim) >= .6)) { on({ dropped: k }); continue; }
    // read the row once more, enlarged, for the spelling and a snug fit
    const { pic, name, ...found } = first, [l, u, r, d] = found.rows, h = d - u, z = 60 / h, x = Math.max(0, l - h * 1.5), y = Math.max(0, u - h * .5);
    const w = Math.min(pic.width - x, r - l + h * 3), tall = Math.min(pic.height - y, h * 2);
    const near = myKills(await readers.read(await createImageBitmap(pic, x, y, w, tall, { resizeWidth: Math.round(w * z), resizeHeight: Math.round(tall * z), resizeQuality: 'high' })), me).find(m => alike(m.victim, k.victim) >= .5);
    if (near) { k.victim = near.victim; found.rows = near.box.map((n, i) => n / z + (i % 2 ? y : x)); }
    found.how = readIcon(pic, near ? near.name.map((n, i) => n / z + (i > 1 ? y : x)) : name, me);
    sure.push({ ...k, ...found });
  }
  for (const k of sure) if (k.how.kind === 'gun') { stop(signal); try { await judge(v, k); } catch (e) { if (e.name === 'AbortError') throw e; console.error(e); } }
  return sure.sort((a, b) => a.t - b.t);
}

/** Adds rounds, quick and wall to a gun kill. Any of them can stay unset when the recording doesn't show it. */
async function judge(v, k) {
  // flashed right up to the kill: nobody could be seen, but that's not a wall-bang, and the bang spoils the shot count
  if (await flashed(v, k)) { k.how.blind = true; return; }
  if (!v.audio) return;
  const a = Math.max(v.start, k.t - 3), rate = 48000, ctx = new OfflineAudioContext(1, Math.ceil((k.t + .1 - a) * rate), rate);
  for await (const { buffer, timestamp } of new mb.AudioBufferSink(v.audio).buffers(a, k.t + .1)) { const n = ctx.createBufferSource(); n.buffer = buffer; n.connect(ctx.destination); n.start(Math.max(0, timestamp - a), Math.max(0, a - timestamp)); }
  const shots = countShots((await ctx.startRendering()).getChannelData(0), rate, k.t - a);
  if (!shots) return;
  Object.assign(k.how, shots);
  k.how.wall = await hidden(v, k, shots.quick);
}

/** A square around the crosshair, as a share of the picture's height. */
const aim = (v, part) => { const side = Math.round(v.h * part); return { left: Math.round((v.w - side) / 2), top: Math.round((v.h - side) / 2), width: side, height: side }; };

/** True when a flashbang had the screen white in the moments before the kill. */
async function flashed(v, k) {
  const times = [.7, .55, .4, .25, .1].map(t => Math.max(v.start, k.t - t)), c = new OffscreenCanvas(48, 48), g = c.getContext('2d', { willReadFrequently: true });
  let white = 0;
  for await (const f of new mb.CanvasSink(v.video, { crop: aim(v, .62), poolSize: 1 }).canvasesAtTimestamps(times)) {
    if (!f) continue;
    g.drawImage(f.canvas, 0, 0, 48, 48); white += whitedOut(g.getImageData(0, 0, 48, 48).data);
  }
  return white >= 2;
}

/** In how many of n moments someone could be seen near the crosshair. Stops looking once it reaches enough. */
async function sightings(v, part, from, to, n, enough) {
  const crop = aim(v, part), side = crop.width, times = Array.from({ length: n }, (_, i) => Math.max(v.start, from + (to - from) * i / (n - 1)));
  let seen = 0;
  for await (const f of new mb.CanvasSink(v.video, { crop, poolSize: 1 }).canvasesAtTimestamps(times)) {
    if (!f) continue;
    const found = await readers.people(await createImageBitmap(f.canvas));
    if (found.some(([l, t, r, b]) => l < side * .68 && r > side * .32 && t < side * .68 && b > side * .32) && ++seen >= enough) break;
  }
  return seen;
}

/** True when nobody could be seen, near or far, while you were firing. Someone in plain view just before was probably downed first, so that doesn't count. */
async function hidden(v, k, quick) {
  const from = k.t - Math.min(quick, 1.2) - .1, to = k.t - .1;
  return !await sightings(v, .62, from, to, 10, 1) && !await sightings(v, .34, from, to, 10, 1) && await sightings(v, .62, k.t - 2.6, to, 14, 3) < 3
    && !await sightings(v, .34, k.t, Math.min(v.end, k.t + .4), 4, 1); // someone dropping right at your crosshair was in the open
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
  let start = Math.max(v.start, run[0].t - s.lead);
  run.slice(1).forEach((b, i) => { if (b.t - run[i].t > s.wait) { out.push([start, run[i].t + 1.4]); start = b.t - s.before; } });
  out.push([start, end]);
  return out.filter(p => p[1] - p[0] > .05);
}

async function sound(v, shots, total, signal) {
  const rate = 48000, ctx = new OfflineAudioContext(2, Math.ceil(total * rate), rate), sink = new mb.AudioBufferSink(v.audio);
  for (const [i, s] of shots.entries()) {
    const vol = ctx.createGain(), g = vol.gain, end = s.at + s.b - s.a;
    g.setValueAtTime(0, s.at); g.linearRampToValueAtTime(1, s.at + (i ? BLEND : .03)); g.setValueAtTime(1, end - BLEND); g.linearRampToValueAtTime(0, end);
    vol.connect(ctx.destination);
    for await (const { buffer, timestamp } of sink.buffers(s.a, s.b)) {
      stop(signal);
      const n = ctx.createBufferSource(); n.buffer = buffer; n.connect(vol);
      n.start(Math.max(0, s.at + timestamp - s.a), Math.max(0, s.a - timestamp));
    }
  }
  return ctx.startRendering();
}

let voices, asked = 0;
const waiting = new Map();
/** The same sound with the talking taken out. */
async function withoutVoices(audio, signal) {
  if (!voices) {
    voices = new Worker(new URL('./voices.js?v=11', import.meta.url), { type: 'module' });
    voices.onmessage = ({ data }) => { const p = waiting.get(data.id); waiting.delete(data.id); data.error ? p.no(Error(data.error)) : p.ok(data.sides); };
    voices.onerror = () => { for (const p of waiting.values()) p.no(Error('The voice remover did not start.')); waiting.clear(); voices = null; };
  }
  const id = ++asked, sides = [0, 1].map(c => audio.getChannelData(c).slice());
  const clean = await new Promise((ok, no) => { waiting.set(id, { ok, no }); voices.postMessage({ id, sides }, sides.map(s => s.buffer)); });
  stop(signal);
  clean.forEach((s, c) => audio.copyToChannel(s, c));
  return audio;
}

const clamp = x => Math.max(0, Math.min(1, x)), smooth = x => (x = clamp(x), x * x * (3 - 2 * x)), out3 = x => 1 - (1 - clamp(x)) ** 3;
/** A quick, soft push toward the crosshair as a kill lands. */
const punch = d => d < 0 || d > 1 ? 0 : d < .08 ? smooth(d / .08) : (1 - smooth((d - .08) / .8));

let art;
const picture = async f => createImageBitmap(await (await fetch(new URL('../img/' + f, import.meta.url))).blob());
const getArt = () => art ||= Promise.all([picture('closeup.webp'), picture('wordmark.webp')]).catch(e => { art = null; throw e; });

/** The closing card: black, with the squire in a gold ring, then the name and address. Returns a function that draws it at a time. */
async function closing() {
  const [squire, mark] = await getArt(), D = 660, R = D / 2, ring = new OffscreenCanvas(D, D), g = ring.getContext('2d');
  g.imageSmoothingQuality = 'high';
  g.save(); g.beginPath(); g.arc(R, R, R - 8, 0, 7); g.clip();
  const sky = g.createLinearGradient(0, 0, 0, D);
  sky.addColorStop(0, '#1f5070'); sky.addColorStop(1, '#6fb0c8'); g.fillStyle = sky; g.fillRect(0, 0, D, D);
  const w = 610; g.drawImage(squire, (D - w) / 2, 74, w, w * squire.height / squire.width);
  g.restore();
  g.lineWidth = 14; g.strokeStyle = '#e0a92a'; g.beginPath(); g.arc(R, R, R - 8, 0, 7); g.stroke();
  return (g, t) => {
    g.globalAlpha = smooth(t / BLEND); g.fillStyle = '#000'; g.fillRect(0, 0, W, H);
    const p = clamp((t - .2) / .5), q = p - 1, pop = 1 + 2.2 * q ** 3 + 1.2 * q ** 2, z = .7 + .3 * pop; // grows a touch past full size, then settles
    g.globalAlpha = smooth((t - .2) / .25); g.drawImage(ring, W / 2 - R * z, 800 - R * z, D * z, D * z);
    const a = out3((t - .5) / .45), up = (1 - a) * 28, mw = 600;
    g.globalAlpha = a; g.drawImage(mark, (W - mw) / 2, 1190 + up, mw, mw * mark.height / mark.width);
    g.textAlign = 'center'; g.textBaseline = 'alphabetic'; g.fillStyle = '#fff'; g.font = '800 68px Barlow'; g.fillText('clipsquire.com', W / 2, 1460 + up);
    g.globalAlpha = 1;
  };
}

/** Makes one clip and returns it as a video file. quiet takes the talking out. */
export async function cut(v, run, on, signal, { quiet = false } = {}) {
  const fps = v.fps, killAt = [];
  let len = 0;
  const shots = segments(run, v).map(([a, b]) => {
    const s = { a, b, at: len };
    for (const k of run) if (k.t >= a && k.t < b) killAt.push(len + k.t - a);
    len += b - a - BLEND;
    return s;
  });
  const length = len + END, total = Math.floor(length * fps);
  await document.fonts.load('800 120px Barlow');
  const ending = await closing();

  const make = (w, h, alpha) => { const c = new OffscreenCanvas(w, h), g = c.getContext('2d', { alpha }); g.imageSmoothingQuality = 'high'; return [c, g]; };
  const [c, g] = make(W, H, false), [tiny, tg] = make(18, 32, false), [mid, mg] = make(108, 192, false);

  // your killfeed rows, cut out once they've stopped sliding, with the operator icons on both ends
  const rows = [], still = new mb.CanvasSink(v.video, { poolSize: 1 });
  const tall = run.map(k => k.rows[3] - k.rows[1]).sort((a, b) => a - b)[run.length >> 1], wide = Math.max(...run.map(k => k.rows[2] - k.rows[0])) + tall * 2.4;
  const size = Math.min(940 / wide, 78 / tall); // one size for every row in the clip
  for (const [i, k] of run.entries()) {
    const f = await still.getCanvas(k.t + (k.rest || 0)), [l, u, r, d] = k.rows, x = Math.max(0, v.feed.left + l - tall * 1.2), w = Math.min(v.w - x, r - l + tall * 2.4);
    const [p, pg] = make(Math.round(w * size), Math.round(tall * size), true);
    pg.beginPath(); pg.roundRect(0, 0, p.width, p.height, 10); pg.clip(); pg.drawImage(f.canvas, x, v.feed.top + (u + d - tall) / 2, w, tall, 0, 0, p.width, p.height);
    rows.push({ p, on: killAt[i] });
  }
  const step = Math.max(...rows.map(r => r.p.height)) + 10, TOP = 196, GAME_Y = TOP + step * run.length + 14, GAME_H = H - GAME_Y;
  const words = label(run.length).toUpperCase(), [cap, cg] = make(W, 200, true);
  cg.font = '800 112px Barlow'; cg.textAlign = 'center'; cg.textBaseline = 'middle'; cg.lineJoin = 'round';
  cg.lineWidth = 16; cg.strokeText(words, W / 2, 104); cg.fillStyle = '#fff'; cg.fillText(words, W / 2, 104);

  /** One shot: soft backdrop, then the game centered on the crosshair. blur smears it outward for the change of shot. */
  function shot(src, zoom, alpha, blur) {
    const bw = Math.min(v.w, v.h * 9 / 16);
    tg.drawImage(src, (v.w - bw) / 2, 0, bw, v.h, 0, 0, 18, 32); mg.drawImage(tiny, 0, 0, 108, 192);
    g.globalAlpha = alpha; g.drawImage(mid, 0, 0, W, H);
    g.globalAlpha = alpha * .42; g.fillStyle = '#07131d'; g.fillRect(0, 0, W, GAME_Y);
    g.save(); g.beginPath(); g.rect(0, GAME_Y, W, GAME_H); g.clip();
    for (let i = 0, n = blur > .02 ? 7 : 1; i < n; i++) {
      const z = zoom * (1 + blur * .2 * i / n), sh = v.h / z, sw = Math.min(v.w, sh * W / GAME_H);
      g.globalAlpha = alpha / (i + 1); g.drawImage(src, (v.w - sw) / 2, (v.h - sh) / 2, sw, sh, 0, GAME_Y, W, GAME_H);
    }
    g.restore(); g.globalAlpha = 1;
  }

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
    let audio = snd && await sound(v, shots, length, signal);
    if (audio && quiet) audio = await withoutVoices(audio, signal); // if this fails the clip fails, so nobody posts voices by surprise
    const adding = audio ? snd.add(audio).then(() => snd.close()) : null;
    adding?.catch(() => {});
    for (const s of shots) { // each shot reads its own frames, so two can overlap
      s.first = Math.ceil(s.at * fps - 1e-6); s.last = Math.min(total, Math.ceil((s.at + s.b - s.a) * fps - 1e-6));
      s.frames = new mb.CanvasSink(v.video, { poolSize: 2 }).canvasesAtTimestamps(Array.from({ length: s.last - s.first }, (_, i) => s.a + (s.first + i) / fps - s.at));
    }
    for (let i = 0; i < total; i++) {
      stop(signal);
      const t = i / fps, zoom = 1 + .06 * Math.max(...killAt.map(k => punch(t - k)));
      for (const [n, s] of shots.entries()) if (i >= s.first && i < s.last) {
        const f = (await s.frames.next()).value; if (f) s.now = f.canvas;
        if (!s.now) continue;
        const inn = n ? clamp((t - s.at) / BLEND) : 1, out = n < shots.length - 1 ? clamp((t - shots[n + 1].at) / BLEND) : 0;
        shot(s.now, zoom * (1 + .16 * out * out) * (1 + .12 * (1 - out3(inn))), smooth(inn), Math.sin(Math.PI * (inn < 1 ? inn : out)));
      }
      g.drawImage(cap, 0, 0);
      rows.forEach((r, n) => {
        const d = t - r.on; if (d < 0) return;
        const p = out3(d / .4), x = (W - r.p.width) / 2 + (1 - p) * 90, y = TOP + n * step;
        g.globalAlpha = p; g.drawImage(r.p, x, y);
        const glow = d < .6 ? (1 - smooth(d / .6)) * .55 : 0;
        if (glow) { g.globalAlpha = glow; g.fillStyle = '#ffe2a0'; g.beginPath(); g.roundRect(x, y, r.p.width, r.p.height, 10); g.fill(); }
        g.globalAlpha = 1;
      });
      if (t >= len) ending(g, t - len);
      await pic.add(t, 1 / fps);
      if (i % 15 === 0) on?.(i / total);
    }
    pic.close(); await adding; await out.finalize();
  } catch (e) { await out.cancel().catch(() => {}); throw e; }
  finally { for (const s of shots) s.frames?.return?.().catch?.(() => {}); }
  return { blob: new Blob([out.target.buffer], { type: 'video/mp4' }), length };
}
