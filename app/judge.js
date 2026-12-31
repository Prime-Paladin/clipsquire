// Works out how each kill happened: gun or gadget, headshot, rounds fired, speed, and wall-bangs.

const N = 12, LEVELS = [.5, .6, .42, .7, .34];

/** Splits a killfeed row into the pieces with clear space between them. Sizes are in row heights. */
function pieces(d, w, h, white) {
  const on = (x, y) => { const j = (y * w + x) * 4; return Math.min(d[j], d[j + 1], d[j + 2]) > white; };
  const out = []; let s = -1, e = -1;
  for (let x = 0; x <= w; x++) {
    let n = 0; if (x < w) for (let y = 0; y < h; y++) n += on(x, y);
    if (n >= 2) { if (s < 0) s = x; e = x; }
    else if (s >= 0 && (x - e > .26 * h || x === w)) {
      let t = h, b = 0;
      for (let y = 0; y < h; y++) for (let k = s; k <= e; k++) if (on(k, y)) { t = Math.min(t, y); b = Math.max(b, y); }
      const x0 = s, pw = e - s + 1, ph = b - t + 1;
      const grid = () => { const g = []; for (let r = 0; r < N; r++) for (let q = 0; q < N; q++) {
        let c = 0, a = 0;
        for (let y = t + (ph * r / N | 0); y < t + ph * (r + 1) / N; y++) for (let k = x0 + (pw * q / N | 0); k < x0 + pw * (q + 1) / N; k++) { a++; c += on(k, y); }
        g.push(a ? c / a : 0);
      } return g; };
      out.push({ w: pw / h, h: ph / h, grid }); s = -1;
    }
  }
  return out;
}
const mean = a => a.reduce((x, y) => x + y, 0) / a.length;

/** The headshot mark: a ring with a cross through it. */
function isRing(p) {
  const r = p.w / p.h; if (r < .75 || r > 1.55 || p.h < .5) return false;
  const g = p.grid(), at = (y, x) => g[y * N + x];
  const cross = mean([2, 3, 4, 7, 8, 9].flatMap(i => [Math.max(at(i, 5), at(i, 6)), Math.max(at(5, i), at(6, i))]));
  const hollow = mean([[3, 3], [3, 8], [8, 3], [8, 8], [4, 3], [3, 4], [4, 8], [8, 4], [3, 7], [7, 3], [7, 8], [8, 7]].map(([y, x]) => at(y, x)));
  return cross > .3 && hollow < .15;
}
/** A pistol is short like a gadget, but it's full along the top with only a grip at the lower left. */
function isPistol(p) {
  if (p.w < .6 || p.w / p.h < 1.05) return false;
  const g = p.grid(), part = (r0, r1, q0, q1) => { const a = []; for (let r = r0; r < r1; r++) for (let q = q0; q < q1; q++) a.push(g[r * N + q]); return mean(a); };
  return part(0, 4, 0, 12) > .58 && part(8, 12, 0, 5) > .35 && part(8, 12, 6, 12) < .15;
}

/** name: where your name sits in the picture, as [left, right, top, bottom]. Returns {kind, headshot}; kind is null if the icon can't be made out. */
export function readIcon(pic, name, me) {
  const tall = name[3] - name[2], z = 48 / tall, h = 40, top = (name[2] + name[3]) / 2 - tall * .42;
  const w = Math.min(1100, Math.round((pic.width - name[0]) * z)), c = new OffscreenCanvas(w, h), g = c.getContext('2d', { willReadFrequently: true });
  g.imageSmoothingQuality = 'high'; g.drawImage(pic, name[0], top, w / z, tall * .84, 0, 0, w, h);
  const d = g.getImageData(0, 0, w, h).data; let p, i, icon;
  // a faded row or a bright room can hide the symbol, so look again at other brightnesses before giving up
  // white is measured against this row's own lettering and background, so faded and washed-out rows still work
  const lum = []; for (let q = 0; q < d.length; q += 4) lum.push(Math.min(d[q], d[q + 1], d[q + 2]));
  lum.sort((a, b) => a - b); const dark = lum[lum.length * .35 | 0], lit = lum[lum.length * .975 | 0];
  for (const share of LEVELS) {
    const white = dark + (lit - dark) * share;
    p = pieces(d, w, h, white); i = p.findIndex(k => k.w > Math.max(.9, me.length * .3)); icon = p[i + 1];
    if (i >= 0 && icon && icon.w <= 6 && icon.w >= .3 && p[i + 2]) break; // there has to be a name after it
    icon = null;
  }
  if (!icon) return { kind: null, headshot: false };
  // any symbol that isn't a gun is a gadget
  const kind = icon.w >= 1.9 || isPistol(icon) ? 'gun' : 'util';
  return { kind, headshot: kind === 'gun' && isRing(p[i + 2]) };
}

/** Counts the shots in the last burst before a kill, from sharp jumps in the sound. at is the kill, in seconds into d. */
export function countShots(d, rate, at) {
  const n = rate / 100 | 0, e = [], on = [];
  for (let k = 0; k + n < Math.min(d.length, (at + .05) * rate); k += n) { let s = 0; for (let j = k + 1; j < k + n; j++) { const x = d[j] - d[j - 1]; s += x * x; } e.push(Math.sqrt(s / n)); }
  const loud = [...e].sort((a, b) => b - a)[3]; if (!(loud > 1e-3)) return null;
  for (let k = 3; k < e.length - 1; k++) if (e[k] > loud * .3 && e[k] > Math.min(e[k - 1], e[k - 2], e[k - 3]) * 1.7 && e[k] >= e[k + 1] * .8 && (!on.length || k - on.at(-1) > 5)) on.push(k);
  if (!on.length || at - on.at(-1) / 100 > .6) return null;
  let i = on.length - 1; while (i && on[i] - on[i - 1] <= 30) i--;
  return { rounds: on.length - i, quick: at - on[i] / 100 };
}

const gun = k => k.how?.kind === 'gun';
/** Clips under each heading of ClipSquire's Favorites. More kills in a clip moves it up every list. */
export function favorites(clips, most = 2) {
  const list = clips.map(c => {
    const g = c.run.filter(gun), low = f => Math.min(...g.map(k => k.how[f] ?? Infinity));
    return { c, kills: c.run.length, rounds: low('rounds'), quick: low('quick'), heads: g.filter(k => k.how.headshot).length, walls: g.filter(k => k.how.wall).length, blind: g.filter(k => k.how.blind).length };
  });
  const pick = (title, ok, score, why) => ({ title, picks: list.filter(ok).sort((a, b) => score(a) - score(b) || b.kills - a.kills).slice(0, most).map(x => ({ clip: x.c, why: why(x) })) });
  const s = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  return [
    pick('Most kills', x => x.kills > 1, x => -x.kills, x => s(x.kills, 'kill') + ' in one clip'),
    pick('Maybe wall-bangs', x => x.walls, x => -x.walls * 2 - x.kills, () => 'Might be a kill through a wall. Check it'),
    pick('Flashed kills', x => x.blind, x => -x.blind * 2 - x.kills, () => 'You got this one while flashed'),
    pick('Fewest rounds fired', x => x.rounds <= 8, x => x.rounds - (x.kills - 1), x => `About ${s(x.rounds, 'round')} for the kill`),
    pick('Quick reaction time', x => x.quick <= .9, x => x.quick * (1 - .15 * (x.kills - 1)), x => `${Math.max(.1, x.quick).toFixed(1)} seconds from first shot to kill`),
    pick('Headshots', x => x.heads, x => -x.heads * 2 - x.kills, x => s(x.heads, 'headshot')),
  ].filter(f => f.picks.length);
}

/** True when the picture is close to solid white, the way a flashbang leaves it. d is a small RGBA picture. */
export function whitedOut(d) {
  let sum = 0, sq = 0; const n = d.length / 4;
  for (let i = 0; i < d.length; i += 4) { const l = (d[i] + d[i + 1] + d[i + 2]) / 3; sum += l; sq += l * l; }
  const m = sum / n; return m > 200 && Math.sqrt(Math.max(0, sq / n - m * m)) < 30;
}

const H = k => k.how || {}, special = k => H(k).headshot || H(k).wall || H(k).blind || H(k).kind === 'util';
/** How a kill was made. Every kill counts for at least one of these. */
export const STYLES = [
  ['head', 'Headshots', k => H(k).headshot],
  ['body', 'Body shots', k => H(k).kind === 'gun' && !special(k)],
  ['wall', 'Maybe wall-bangs', k => H(k).wall],
  ['blind', 'Flashed kills', k => H(k).blind],
  ['util', 'Util kills', k => H(k).kind === 'util'],
  ['other', 'Couldn’t tell', k => H(k).kind !== 'gun' && !special(k)],
];
/** Extra things a clip can be narrowed to. */
export const ONLY = [
  ['multi', 'Multi-kills'],
  ['few', '3 shots or fewer', k => H(k).rounds <= 3],
  ['quick', 'Quick kills', k => H(k).quick <= .5],
];
/** How many kills in a clip count for each style. */
export function stylesOf(run) {
  const out = {};
  for (const [id, , is] of [...STYLES, ...ONLY]) { const n = is ? run.filter(is).length : run.length > 1 ? run.length : 0; if (n) out[id] = n; }
  return out;
}
export const inWords = t => [['head', 'headshot'], ['wall', 'maybe a wall-bang'], ['blind', 'flashed kill'], ['util', 'util kill']].filter(([id]) => t[id]).map(([id, w]) => t[id] > 1 ? id === 'wall' ? `maybe ${t[id]} wall-bangs` : `${t[id]} ${w}s` : w).join(', ').replace(/^./, c => c.toUpperCase());
