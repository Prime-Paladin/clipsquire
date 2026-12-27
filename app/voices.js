// Takes talking out of a clip's sound. Runs in its own worker. A small AI model picks out the voices, and those are turned down.
import * as ort from './lib/ort.wasm.min.mjs';
ort.env.wasm.numThreads = 1;
ort.env.wasm.wasmPaths = new URL('./lib/', import.meta.url).href;

const get = async f => { const r = await fetch(new URL('./models/' + f, import.meta.url)); if (!r.ok) throw Error('Could not load the voice remover.'); return r; };
let model;
const load = () => model ||= Promise.all([get('voices.onnx').then(r => r.arrayBuffer()).then(b => ort.InferenceSession.create(b)), get('voices.json').then(r => r.json())]).catch(e => { model = null; throw e; });

const N = 960, HOP = 480, BINS = 481, LATE = 4; // the model answers four steps late
const win = Float64Array.from({ length: N }, (_, i) => Math.sin(Math.PI / 2 * Math.sin(Math.PI * (i + .5) / N) ** 2));
const COS = Float64Array.from({ length: N }, (_, i) => Math.cos(2 * Math.PI * i / N)), SIN = Float64Array.from({ length: N }, (_, i) => -Math.sin(2 * Math.PI * i / N));

/** Fourier transform of n numbers, every step-th one from at. n's factors are 2, 3 and 5. */
function fft(re, im, n, at = 0, step = 1) {
  if (n === 1) return [[re[at]], [im[at]]];
  const p = n % 2 === 0 ? 2 : n % 3 === 0 ? 3 : 5, m = n / p, parts = [], R = new Float64Array(n), I = new Float64Array(n), s = N / n;
  for (let k = 0; k < p; k++) parts.push(fft(re, im, m, at + k * step, step * p));
  for (let k = 0; k < n; k++) for (let q = 0; q < p; q++) {
    const j = q * k % n * s, a = parts[q][0][k % m], b = parts[q][1][k % m];
    R[k] += a * COS[j] - b * SIN[j]; I[k] += a * SIN[j] + b * COS[j];
  }
  return [R, I];
}
const zero = new Float64Array(N);
function piece(x, i) { const y = new Float64Array(N); for (let k = 0, j = (i - 1) * HOP; k < N; k++, j++) if (j >= 0 && j < x.length) y[k] = x[j] * win[k]; return y; }

/** How much of each step is talking, from 0 to 1 for each pitch. Listens twice, because the model needs a moment to recognize a voice. */
async function talking(x, steps) {
  const [net, { size, start }] = await load(), specs = [], out = [];
  for (let i = 0; i < steps + LATE; i++) {
    const [re, im] = fft(piece(x, i), zero, N), spec = new Float32Array(BINS * 2);
    for (let k = 0; k < BINS; k++) { spec[k * 2] = re[k]; spec[k * 2 + 1] = im[k]; }
    specs.push(spec);
  }
  let state = new ort.Tensor('float32', new Float32Array(size), [size]); state.data.set(start);
  for (const last of [false, true]) for (let i = 0; i < specs.length; i++) {
    const r = await net.run({ spec: new ort.Tensor('float32', specs[i], [1, 1, BINS, 2]), state_in: state }); state = r.state_out;
    if (!last || i < LATE) continue;
    const v = r.spec_e.data, was = specs[i - LATE], part = new Float32Array(BINS);
    for (let k = 0; k < BINS; k++) part[k] = Math.min(1, Math.hypot(v[k * 2], v[k * 2 + 1]) / (Math.hypot(was[k * 2], was[k * 2 + 1]) + 1e-9));
    out.push(part);
  }
  return out;
}

/** sides: left and right sound at 48,000 samples a second. Returns them without the talking. */
async function remove(sides) {
  const out = sides.map(s => new Float32Array(s.length));
  let end = sides[0].length; while (end && sides.every(s => !s[end - 1])) end--; // skip the silent closing card
  if (!end) return out;
  const steps = Math.ceil(end / HOP) + 1, both = new Float32Array((steps - 1) * HOP);
  for (const s of sides) for (let i = 0; i < end; i++) both[i] += s[i] / sides.length;
  // once forward and once backward, so a voice that's already going when the clip starts is caught too
  const ahead = await talking(both, steps), back = await talking(both.slice().reverse(), steps);
  for (let n = 0; n < steps; n++) {
    const a = ahead[n], b = back[steps - 1 - n], gain = a.map((v, k) => (1 - Math.max(v, b[k])) ** 3);
    sides.forEach((s, c) => {
      const [re, im] = fft(piece(s, n), zero, N);
      for (let k = 0; k < N; k++) { const g = gain[k < BINS ? k : N - k]; re[k] *= g; im[k] *= -g; } // flipped, so the same transform turns it back into sound
      const [y] = fft(re, im, N);
      for (let k = 0, j = (n - 1) * HOP; k < N; k++, j++) if (j >= 0 && j < s.length) out[c][j] += y[k] / N * win[k];
    });
  }
  return out;
}

onmessage = async ({ data: { id, sides } }) => {
  try { const out = await remove(sides); postMessage({ id, sides: out }, out.map(s => s.buffer)); }
  catch (e) { postMessage({ id, error: String(e?.message || e) }); }
};
