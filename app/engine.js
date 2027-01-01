// Finds your kills in a recording and cuts vertical clips. Everything happens in this browser.
import * as mb from './lib/mediabunny.min.mjs';
import { readIcon, countShots, whitedOut } from './judge.js?v=13';

export const SETTINGS = {
  gap: 45,          // kills this many seconds apart share a clip
  lead: 10,         // the clip starts this many seconds before the first kill, for build-up
  before: 3,        // after a cut inside the clip, pick up this many seconds before the next kill
  after: 10,        // seconds after the last kill, the last 1.5 of them fading out
  wait: 8,          // cut waits between kills longer than this
  same: 8,          // the same row seen again within this many seconds is one kill
  match: .72,       // how close the name has to be
  area: [.6, .02, 1, .34], // where the killfeed is: left, top, right, bottom
  look: 2,          // look at the killfeed at least this often
};
export const label = n => n === 5 ? 'Ace' : n + 'K';
const W = 1080, H = 1920;
const BLEND = .45, OUT = 1.5, END = 3.5; // seconds one shot melts into the next, the game fades to black, and the closing card lasts (fade included)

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
    g.setValueAtTime(0, s.at); g.linearRampToValueAtTime(1, s.at + (i ? BLEND : .03)); const down = i < shots.length - 1 ? BLEND : Math.min(OUT, (s.b - s.a) / 2);
    g.setValueAtTime(1, end - down); g.linearRampToValueAtTime(0, end);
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
    g.globalAlpha = smooth(t / OUT); g.fillStyle = '#000'; g.fillRect(0, 0, W, H);
    t -= OUT - .5; if (t < 0) { g.globalAlpha = 1; return; } // the squire comes in as the last of the game goes dark
    const p = clamp((t - .2) / .5), q = p - 1, pop = 1 + 2.2 * q ** 3 + 1.2 * q ** 2, z = .7 + .3 * pop; // grows a touch past full size, then settles
    g.globalAlpha = smooth((t - .2) / .25); g.drawImage(ring, W / 2 - R * z, 800 - R * z, D * z, D * z);
    const a = out3((t - .5) / .45), up = (1 - a) * 28, mw = 600;
    g.globalAlpha = a; g.drawImage(mark, (W - mw) / 2, 1190 + up, mw, mw * mark.height / mark.width);
    g.textAlign = 'center'; g.textBaseline = 'alphabetic'; g.fillStyle = '#fff'; g.font = '800 68px Barlow'; g.fillText('clipsquire.com', W / 2, 1460 + up);
    g.globalAlpha = 1;
  };
}

const PANEL = '#10141a';
/** Makes a killfeed row easy to read. It's tiny in a recording, so blowing it up goes soft: this finds the white letters and symbols, redraws them solid, and puts flat team colors behind the names. Operator icons at the ends only get sharpened. */
export function crisp(looks) {
  const { width: w, height: h } = looks[0], n = w * h, px = new Float32Array(n * 3), first = looks[0].data;
  const same = looks.filter(l => { let d = 0; for (let i = 0; i < n * 4; i += 16) d += Math.abs(l.data[i] - first[i]); return d / (n / 4) < 14; }); // leaves out looks where the row moved
  for (const { data } of same) for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) px[i * 3 + c] += data[i * 4 + c] / same.length;
  const plane = f => Float32Array.from({ length: n }, (_, i) => f(px[i * 3], px[i * 3 + 1], px[i * 3 + 2]));
  /** Runs along rows and then columns, taking the lowest or the average of everything within rx and ry. */
  const near = (src, rx, ry, low) => {
    const pass = (a, r, len, step, lines, hop) => { const o = new Float32Array(n); for (let q = 0; q < lines; q++) for (let i = 0; i < len; i++) { let v = low ? 999 : 0, k = 0; for (let j = Math.max(0, i - r); j <= Math.min(len - 1, i + r); j++) { const z = a[q * hop + j * step]; if (low) { if (z < v) v = z; } else v += z; k++; } o[q * hop + i * step] = low ? v : v / k; } return o; };
    return pass(pass(src, rx, w, 1, h, w), ry, h, w, w, 1);
  };
  const R = Math.round(h * .45), m = plane(Math.min), dark = near(near(m, R, R, true), R >> 1, R >> 1);
  // the game behind can peek in along the top and bottom, where there are never letters
  const inside = Float32Array.from({ length: h }, (_, y) => smooth((.47 - Math.abs((y + .5) / h - .5)) / .07));
  const lift = m.map((a, i) => (a - dark[i]) * inside[i / w | 0]), peak = Math.max(50, [...lift].sort((a, b) => a - b)[Math.floor(n * .97)]);
  // thin letters are dimmer than a solid gun symbol, so each spot is judged against the brightest thing near it
  const high = near(near(lift.map(a => -a), Math.round(h * .55), h, true), Math.round(h * .4), 0).map(a => Math.max(peak * .36, 34, -a));
  // the names are the first and last stretch of letters, so each gets its team's color behind all of it
  const edge = h * 1.24, inked = x => { for (let y = 0; y < h; y++) if (lift[y * w + x] > high[y * w + x] * .7) return true; }, from = Math.ceil(edge), to = Math.floor(w - 1 - edge);
  const reach = (x, by, stop) => {
    let last = x, start = null;
    for (; x !== stop; x += by) if (inked(x)) {
      if (start !== null && Math.abs(x - last) > h * .5) { if (Math.abs(last - start) > h * .7) break; start = null; } // a sliver is the edge of an icon, not a name
      last = x; start ??= x;
    }
    return last;
  };
  const pad = h * .16, a1 = reach(from, 1, to) + pad, b0 = reach(to, -1, from) - pad;
  const warmth = (x0, x1) => { let v = 0, k = 0; for (let y = 0; y < h; y++) for (let x = Math.ceil(x0); x < x1; x++) { const i = (y * w + x) * 3; v += px[i] - (px[i + 1] + px[i + 2]) / 2; k++; } return k ? v / k : 0; };
  const TEAL = [26, 92, 106], RED = [138, 20, 30], mine = warmth(from, a1) > 12 ? RED : TEAL, theirs = warmth(b0, to) > 0 ? RED : TEAL;
  const soft = [0, 1, 2].map(c => near(Float32Array.from({ length: n }, (_, i) => px[i * 3 + c]), 2, 2));
  const out = new ImageData(w, h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x, white = smooth((lift[i] / high[i] - .38) / .36);
    const left = smooth((a1 - x) / 6), right = smooth((x - b0) / 6) * (1 - left), mid = smooth((Math.min(x, w - 1 - x) - edge) / 5);
    for (let c = 0; c < 3; c++) {
      let back = [16, 20, 26][c]; back += (mine[c] - back) * left; back += (theirs[c] - back) * right;
      const text = back + (252 - back) * white, icon = clamp((px[i * 3 + c] * 2.1 - soft[c][i] * 1.1) / 255) * 255;
      out.data[i * 4 + c] = text * mid + icon * (1 - mid);
    }
    out.data[i * 4 + 3] = 255;
  }
  return out;
}

/** Finds the top of the score bar (the teams, clock and score), so the empty space above it can go. It's the first thing near the top that stays put while everything else moves. Gives 0 if there's no bar. */
async function scoreBar(v, run, sink) {
  const w = 512, h = 180, c = new OffscreenCanvas(w, h), g = c.getContext('2d', { willReadFrequently: true }), edges = [], from = Math.max(0, run[0].t - 60), to = run.at(-1).t + 8;
  for (let i = 0; i < 14; i++) {
    const f = await sink.getCanvas(from + (to - from) * i / 13).catch(() => null); if (!f) continue;
    g.drawImage(f.canvas, v.w * .3, 0, v.w * .4, v.h * .25, 0, 0, w, h);
    const d = g.getImageData(0, 0, w, h).data, e = new Uint8Array(w * (h - 1)), lum = i => (d[i] * 77 + d[i + 1] * 150 + d[i + 2] * 29) >> 8;
    for (let i = 0; i < e.length; i++) e[i] = Math.abs(lum(i * 4) - lum((i + w) * 4));
    edges.push(e);
  }
  if (edges.length < 8) return 0;
  // how strong each row's edges are in nearly every frame, leaving out a few for menus and replays
  const rows = new Float32Array(h - 1), px = new Uint8Array(edges.length);
  for (let y = 0; y < h - 1; y++) { let n = 0; for (let x = 0; x < w; x++) { for (let k = 0; k < edges.length; k++) px[k] = edges[k][y * w + x]; n += px.sort()[4]; } rows[y] = n / w; }
  const mid = Math.max(.4, [...rows].sort((a, b) => a - b)[h >> 1]), most = Math.max(...rows);
  if (most < mid * 4) return 0;
  const top = rows.findIndex(n => n >= Math.max(most * .3, mid * 2)), bar = rows.slice(top, top + 46);
  return top < 130 && bar.filter(n => n > mid * 1.5).length > 24 ? Math.max(0, top - 5) / 720 * v.h : 0;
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
  const final = shots.at(-1), fade = Math.min(OUT, (final.b - final.a) / 2); len += BLEND - fade;
  const length = len + END, total = Math.floor(length * fps);
  await document.fonts.load('800 120px Barlow');
  const ending = await closing();

  const make = (w, h, alpha) => { const c = new OffscreenCanvas(w, h), g = c.getContext('2d', { alpha }); g.imageSmoothingQuality = 'high'; return [c, g]; };
  const [c, g] = make(W, H, false), [tiny, tg] = make(18, 32, false), [mid, mg] = make(108, 192, false);

  // your killfeed rows, cut out once they've stopped sliding, with the operator icons on both ends
  const rows = [], still = new mb.CanvasSink(v.video, { poolSize: 1 });
  const tall = run.map(k => k.rows[3] - k.rows[1]).sort((a, b) => a - b)[run.length >> 1], wide = Math.max(...run.map(k => k.rows[2] - k.rows[0])) + tall * 2.7;
  // one size for every row in the clip. Tall phones trim the sides of a video, so rows stay inside that
  const size = Math.min(960 / wide, 112 / tall);
  for (const [i, k] of run.entries()) {
    const [l, u, r, d] = k.rows, x = Math.max(0, v.feed.left + l - tall * 1.35), y = v.feed.top + (u + d - tall) / 2, w = Math.min(v.w - x, r - l + tall * 2.7), looks = [];
    for (let n = 0; n < 5; n++) { // a few looks at the same row, averaged, take out most of the video noise
      const f = await still.getCanvas(k.t + (k.rest || 0) + n * .07), [b, bg] = make(Math.round(w * size), Math.round(tall * size), false);
      if (!f) break;
      bg.drawImage(f.canvas, x, y, w, tall, 0, 0, b.width, b.height); looks.push(bg.getImageData(0, 0, b.width, b.height));
    }
    const row = crisp(looks), [p, pg] = make(W, row.height + 36, false);
    pg.fillStyle = PANEL; pg.fillRect(0, 0, W, p.height); pg.putImageData(row, (W - row.width) >> 1, 18);
    rows.push({ p, on: killAt[i] });
  }
  // like in the game, each kill shows for a few seconds and fades. It's gone before the next one, unless they're within 2 seconds. Then they stack, two at most
  const STAY = 4, FADE = .4, near = n => rows[n + 1]?.on - rows[n].on < 2;
  rows.forEach((r, n) => { r.off = Math.min(r.on + STAY, near(n) ? rows[n + 2]?.on ?? Infinity : (rows[n + 1]?.on ?? Infinity) - FADE); });
  const spots = rows.some((r, n) => near(n)) ? 2 : 1;
  // TikTok and Instagram cover about the top 14% (270 of 1920), so everything starts just under that. The title has this spot first, then the kills
  const step = Math.max(...rows.map(r => r.p.height)) + 4, TOP = 272, GAME_Y = TOP + step * spots, skip = await scoreBar(v, run, still), game = v.h - skip;
  // with a score bar, show enough width that tall phones don't trim its ends
  const GAME_H = Math.round(Math.min(H - GAME_Y, skip ? game * W / (v.w * .44) : H));
  const words = label(run.length).toUpperCase(), [cap, cg] = make(W, 200, true);
  cg.font = '800 128px Barlow'; cg.textAlign = 'center'; cg.textBaseline = 'middle'; cg.lineJoin = 'round';
  cg.lineWidth = 18; cg.strokeText(words, W / 2, 104); cg.fillStyle = '#fff'; cg.fillText(words, W / 2, 104);

  /** One shot: soft backdrop, then the game centered on the crosshair. blur smears it outward for the change of shot. */
  function shot(src, zoom, alpha, blur) {
    const bw = Math.min(v.w, v.h * 9 / 16);
    tg.drawImage(src, (v.w - bw) / 2, 0, bw, v.h, 0, 0, 18, 32); mg.drawImage(tiny, 0, 0, 108, 192);
    g.globalAlpha = alpha; g.drawImage(mid, 0, 0, W, H);
    g.globalAlpha = alpha * .42; g.fillStyle = '#07131d'; g.fillRect(0, 0, W, H);
    g.save(); g.beginPath(); g.rect(0, GAME_Y, W, GAME_H); g.clip();
    for (let i = 0, n = blur > .02 ? 7 : 1; i < n; i++) {
      const z = zoom * (1 + blur * .2 * i / n), sh = game / z, sw = Math.min(v.w, sh * W / GAME_H); // it zooms from the top, so the score bar stays put
      g.globalAlpha = alpha / (i + 1); g.drawImage(src, (v.w - sw) / 2, skip, sw, sh, 0, GAME_Y, W, GAME_H);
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
      const gone = Math.max(.8, Math.min(3, killAt[0] - .5)); // the title fades in, stays a moment, and is gone before the first kill
      if (t < gone) { g.globalAlpha = Math.min(smooth(t / .3), smooth((gone - t) / .5)); g.drawImage(cap, 0, (TOP + GAME_Y) / 2 - 104); g.globalAlpha = 1; }
      rows.forEach((r, n) => {
        const d = t - r.on; if (d < 0 || t > r.off + FADE) return;
        // the newest one sits on the score bar and nudges the one before it up
        const up = rows.slice(n + 1).reduce((a, l) => a + out3(clamp((t - l.on) / .3)), 0);
        const a = smooth(d / .18) * (1 - smooth((t - r.off) / FADE)), y = GAME_Y - step * (1 + up), slide = (1 - out3(d / .35)) * 120;
        g.globalAlpha = a; g.fillStyle = PANEL; g.fillRect(0, y, W, r.p.height); g.drawImage(r.p, slide, y);
        const glow = d < .5 ? (1 - smooth(d / .5)) * .35 : 0;
        if (glow) { g.globalAlpha = glow; g.fillStyle = '#ffe2a0'; g.fillRect(0, y, W, r.p.height); }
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
