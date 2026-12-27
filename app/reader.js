// Reads the text in a picture of the killfeed, and spots people in the game. Runs in its own worker so several can go at once.
import * as ort from './lib/ort.wasm.min.mjs';
ort.env.wasm.numThreads = 1;
ort.env.wasm.wasmPaths = new URL('./lib/', import.meta.url).href;

const get = async f => { const r = await fetch(new URL('./models/' + f, import.meta.url)); if (!r.ok) throw Error('Could not load ' + f); return r; };
const ready = (async () => {
  const [a, b, c] = await Promise.all([get('find.onnx').then(r => r.arrayBuffer()), get('read.onnx').then(r => r.arrayBuffer()), get('chars.txt').then(r => r.text())]);
  return { find: await ort.InferenceSession.create(a), read: await ort.InferenceSession.create(b), chars: ['', ...c.split('\n'), ' '] };
})();
const c = new OffscreenCanvas(8, 8), g = c.getContext('2d', { willReadFrequently: true });

/** Draw part of a picture at a new size and return it as a blue, green, red tensor. */
function tensor(img, x, y, w, h, W, H, mean, std) {
  if (c.width < W || c.height < H) { c.width = Math.max(c.width, W); c.height = Math.max(c.height, H); }
  g.imageSmoothingQuality = 'high';
  g.drawImage(img, x, y, w, h, 0, 0, W, H);
  const d = g.getImageData(0, 0, W, H).data, n = W * H, out = new Float32Array(n * 3);
  for (let k = 0; k < 3; k++) for (let i = 0, j = 2 - k; i < n; i++, j += 4) out[k * n + i] = (d[j] / 255 - mean[k]) / std[k];
  return new ort.Tensor('float32', out, [1, 3, H, W]);
}

/** Boxes around each piece of text, in picture pixels. */
async function boxes(m, img) {
  const k = Math.min(1, 608 / Math.max(img.width, img.height)), r = v => Math.max(32, Math.round(v * k / 32) * 32);
  const W = r(img.width), H = r(img.height);
  const p = Object.values(await m.find.run({ x: tensor(img, 0, 0, img.width, img.height, W, H, [.485, .456, .406], [.229, .224, .225]) }))[0].data;
  const on = new Uint8Array(W * H), stack = [], out = [];
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (p[y * W + x] > .3) { on[y * W + x] = 1; if (x + 1 < W) on[y * W + x + 1] = 1; if (y + 1 < H) on[y * W + W + x] = 1; }
  for (let s = 0; s < on.length; s++) if (on[s]) {
    let l = W, t = H, rr = 0, b = 0, sum = 0, n = 0;
    on[s] = 0; stack.push(s);
    while (stack.length) {
      const i = stack.pop(), x = i % W, y = i / W | 0;
      sum += p[i]; n++; l = Math.min(l, x); rr = Math.max(rr, x); t = Math.min(t, y); b = Math.max(b, y);
      if (x && on[i - 1]) { on[i - 1] = 0; stack.push(i - 1); }
      if (x + 1 < W && on[i + 1]) { on[i + 1] = 0; stack.push(i + 1); }
      if (y && on[i - W]) { on[i - W] = 0; stack.push(i - W); }
      if (y + 1 < H && on[i + W]) { on[i + W] = 0; stack.push(i + W); }
    }
    const w = rr - l + 1, h = b - t + 1;
    if (w < 4 || h < 4 || sum / n < .5) continue;
    const e = w * h * 1.6 / (2 * (w + h)), fx = img.width / W, fy = img.height / H;
    const x0 = Math.max(0, (l - e) * fx), y0 = Math.max(0, (t - e) * fy);
    out.push([x0, y0, Math.min(img.width, (rr + 1 + e) * fx) - x0, Math.min(img.height, (b + 1 + e) * fy) - y0]);
  }
  return out;
}

async function text(m, img, [x, y, w, h]) {
  const W = Math.min(960, Math.max(48, Math.ceil(48 * w / h)));
  const o = Object.values(await m.read.run({ x: tensor(img, x, y, w, h, W, 48, [.5, .5, .5], [.5, .5, .5]) }))[0];
  const [, T, C] = o.dims, d = o.data;
  let s = '', sum = 0, n = 0, was = 0;
  for (let t = 0; t < T; t++) {
    let k = 0, v = -1;
    for (let i = 0, j = t * C; i < C; i++, j++) if (d[j] > v) { v = d[j]; k = i; }
    if (k && k !== was) { s += m.chars[k]; sum += v; n++; }
    was = k;
  }
  return [s, n ? sum / n : 0];
}

// ---------- people ----------
let finder;
const S = 416;
async function people(img) {
  const m = await (finder ||= get('people.onnx').then(r => r.arrayBuffer()).then(b => ort.InferenceSession.create(b)));
  const out = Object.values(await m.run({ [m.inputNames[0]]: tensor(img, 0, 0, img.width, img.height, S, S, [0, 0, 0], [1 / 255, 1 / 255, 1 / 255]) }))[0], d = out.data, C = out.dims[2], found = [];
  let i = 0;
  for (const step of [8, 16, 32]) for (let y = 0; y < S / step; y++) for (let x = 0; x < S / step; x++, i += C) {
    const sure = d[i + 4] * d[i + 5]; if (sure < .25) continue;
    const cx = (d[i] + x) * step, cy = (d[i + 1] + y) * step, w = Math.exp(d[i + 2]) * step, h = Math.exp(d[i + 3]) * step, k = img.width / S;
    found.push([(cx - w / 2) * k, (cy - h / 2) * k, (cx + w / 2) * k, (cy + h / 2) * k, sure]);
  }
  return found;
}

onmessage = async ({ data: { id, img, job } }) => {
  try {
    if (job === 'people') { const found = await people(img); img.close(); return postMessage({ id, people: found }); }
    const m = await ready;
    if (!img) return postMessage({ id });
    const words = [];
    for (const b of await boxes(m, img)) {
      const [s, sure] = await text(m, img, b);
      if (sure > .45) words.push([b[0], b[0] + b[2], b[1], b[1] + b[3], s]);
    }
    img.close();
    postMessage({ id, words });
  } catch (e) { postMessage({ id, error: String(e?.message || e) }); }
};
