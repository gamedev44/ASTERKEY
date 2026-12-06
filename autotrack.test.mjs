// Runs the real inline script of index.html against a stubbed DOM and MediaPipe, then checks Auto Track.
// Usage from the repo root:  node tests/autotrack.test.mjs [path/to/index.html]
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const file = process.argv[2] ?? new URL('../index.html', import.meta.url);
const html = readFileSync(file, 'utf8');
const appJs = html.match(/<script>([\s\S]*?)<\/script>/)[1]; // CDN tags carry src=
const ids = [...html.matchAll(/ id="([^"]+)"/g)].map(m => m[1]);

// Deterministic noise
function rng(a) {
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const R = rng(1);
const gauss = () => Math.sqrt(-2 * Math.log(1 - R())) * Math.cos(2 * Math.PI * R());

// Face mesh whose extremes sit exactly at cx ± w/2 and cy ± h/2
function mesh(cx, cy, w, h = w * 1.3) {
  const pts = [[cx - w / 2, cy], [cx + w / 2, cy], [cx, cy - h / 2], [cx, cy + h / 2]].map(([x, y]) => ({ x, y }));
  for (let i = 0; i < 60; i++) pts.push({ x: cx + (R() - 0.5) * w * 0.9, y: cy + (R() - 0.5) * h * 0.9 });
  return pts;
}

// Fresh page: runs the inline script once against stubs
function boot() {
  const clock = { t: 0 }, log = { errors: [], alerts: [], gum: 0 }, els = new Map();
  const ctx2d = new Proxy({}, {
    get: (t, k) => (k in t ? t[k] : k === 'getImageData' ? (x, y, w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }) : () => {}),
    set: (t, k, v) => ((t[k] = v), true),
  });
  const make = (id, props = {}) => {
    const ls = {};
    return {
      id, value: '', checked: false, disabled: false, min: '', max: '', innerText: '', width: 0, height: 0,
      classList: { toggle() {} }, getContext: () => ctx2d, toBlob: cb => cb({}),
      addEventListener: (type, fn) => { (ls[type] ??= []).push(fn); },
      emit(type) { (ls[type] || []).forEach(fn => fn({ target: this })); },
      click() { this.emit('click'); },
      ...props,
    };
  };
  const video = { videoWidth: 320, videoHeight: 240, srcObject: null, play: async () => {} };
  const defaults = {
    zoom: { min: '1', max: '3', value: '1' }, panX: { min: '-0.5', max: '0.5', value: '0' },
    panY: { min: '-0.5', max: '0.5', value: '0' }, autoZoom: { min: '0.2', max: '5', value: '1' },
    autoOffX: { min: '-0.5', max: '0.5', value: '0' }, autoOffY: { min: '-0.5', max: '0.5', value: '0' },
  };
  const document = {
    getElementById(id) { if (!els.has(id)) els.set(id, make(id, defaults[id])); return els.get(id); },
    createElement: tag => (tag === 'video' ? video : make(tag)),
    addEventListener() {},
  };
  const navigator = { mediaDevices: { getUserMedia: async () => { log.gum++; return {}; } } };
  class SelfieSegmentation { setOptions() {} onResults(cb) { this.cb = cb; } async send() {} }
  class FaceMesh { setOptions() {} onResults(cb) { this.cb = cb; } async send() {} }
  class Camera {
    constructor(_video, opts) { this.o = opts; }
    async start() { await navigator.mediaDevices.getUserMedia({ video: {} }); } // camera_utils opens the camera itself
  }
  const sandbox = {
    document, navigator, SelfieSegmentation, FaceMesh, Camera,
    performance: { now: () => clock.t },
    console: { log() {}, warn() {}, error: (...a) => log.errors.push(a.map(String).join(' ')) },
    alert: m => log.alerts.push(m), prompt: () => null,
    URL: { createObjectURL: () => 'blob:stub', revokeObjectURL() {} },
    Image: class { set src(_v) {} },
  };
  for (const id of ids) Object.defineProperty(sandbox, id, { get: () => document.getElementById(id), configurable: true });
  const ctx = vm.createContext(sandbox);
  vm.runInContext(appJs, ctx, { filename: 'index.html' });
  const get = name => vm.runInContext(name, ctx);
  return {
    clock, log, get,
    zoom: () => get('zoom'), panX: () => get('panX'), track: () => get('track'),
    onFace: get('onFace'), onResults: get('onResults'),
    el: id => document.getElementById(id),
  };
}

const tick = () => new Promise(r => setImmediate(r));
// One camera frame: a FaceMesh result (null = no face, undefined = no result this frame), then a composite
function frame(app, lm, dtMs = 1000 / 30) {
  app.clock.t += dtMs;
  if (lm !== undefined) app.onFace({ multiFaceLandmarks: lm ? [lm] : [] });
  app.onResults({ segmentationMask: {} });
}
const setAuto = (app, on) => { const el = app.el('autoTrack'); el.checked = on; el.emit('change'); };
const reversals = xs => {
  let n = 0, prev = 0;
  for (let i = 1; i < xs.length; i++) {
    const d = xs[i] - xs[i - 1];
    if (Math.abs(d) < 1e-9) continue;
    if (prev && Math.sign(d) !== prev) n++;
    prev = Math.sign(d);
  }
  return n;
};

const tests = [];
const test = (name, fn) => tests.push({ name, fn });
const note = s => console.log(`      ${s}`);

for (const sigma of [0.01, 0.02, 0.04]) {
  test(`static face with ${sigma * 100}% width noise: zoom does not hunt`, () => {
    const app = boot(); setAuto(app, true);
    const zs = [];
    for (let i = 0; i < 30 * 20; i++) {
      frame(app, mesh(0.5 + 0.002 * gauss(), 0.5 + 0.002 * gauss(), 0.4 * (1 + sigma * gauss())));
      if (i >= 30 * 10) zs.push(app.zoom());
    }
    const rev = reversals(zs), range = Math.max(...zs) - Math.min(...zs);
    note(`reversals after settling: ${rev}, zoom range: ${range.toFixed(4)}, final: ${zs.at(-1).toFixed(3)}`);
    return rev === 0 && range < 0.01 && Math.abs(zs.at(-1) - 2.5) < 0.05;
  });
}

test('real approach 0.50 → 0.33: monotone, capped at 0.35/s, reaches the 3x limit', () => {
  const app = boot(); setAuto(app, true);
  let prev = app.zoom(), rateMax = 0, down = 0, over = 0;
  for (let i = 0; i < 30 * 8; i++) {
    const t = Math.min(i / 30, 4);
    frame(app, mesh(0.5, 0.5, (0.5 - 0.17 * t / 4) * (1 + 0.01 * gauss())));
    const z = app.zoom();
    if (z < prev - 1e-12) down++;
    rateMax = Math.max(rateMax, (z - prev) * 30);
    over = Math.max(over, z - 3);
    prev = z;
  }
  note(`decreases: ${down}, max rate: ${rateMax.toFixed(3)}/s, final: ${prev.toFixed(3)}`);
  return down === 0 && rateMax <= 0.35 + 1e-6 && over <= 1e-9 && prev > 2.99;
});

test('3 s without a face: zoom and pan hold', () => {
  const app = boot(); setAuto(app, true);
  for (let i = 0; i < 30 * 15; i++) frame(app, mesh(0.6, 0.45, 0.4));
  const z0 = app.zoom(), p0 = app.panX();
  for (let i = 0; i < 30 * 3; i++) frame(app, null);
  note(`zoom drift ${Math.abs(app.zoom() - z0).toExponential(1)}, pan drift ${Math.abs(app.panX() - p0).toExponential(1)}`);
  return Math.abs(app.zoom() - z0) < 1e-4 && Math.abs(app.panX() - p0) < 1e-4;
});

test('0.6 s dropout: same face resumes without re-acquiring', () => {
  const app = boot(); setAuto(app, true);
  for (let i = 0; i < 30 * 10; i++) frame(app, mesh(0.5, 0.5, 0.4));
  for (let i = 0; i < 18; i++) frame(app, null);
  frame(app, mesh(0.5, 0.5, 0.4));
  const tr = app.track();
  return Math.abs(tr.w - 0.4) < 0.002 && tr.outliers === 0;
});

test('3 s dropout: next face re-acquires directly, then zoom glides at the rate limit', () => {
  const app = boot(); setAuto(app, true);
  for (let i = 0; i < 30 * 10; i++) frame(app, mesh(0.5, 0.5, 0.4));
  for (let i = 0; i < 90; i++) frame(app, null);
  const z0 = app.zoom();
  let maxStep = 0, prev = z0;
  for (let i = 0; i < 30 * 4; i++) {
    frame(app, mesh(0.5, 0.5, 0.3));
    maxStep = Math.max(maxStep, Math.abs(app.zoom() - prev));
    prev = app.zoom();
  }
  note(`re-acquired width ${app.track().w.toFixed(3)}, zoom ${z0.toFixed(3)} → ${prev.toFixed(3)}, max step ${maxStep.toFixed(4)}`);
  return Math.abs(app.track().w - 0.3) < 1e-9 && prev > z0 + 0.4 && maxStep <= 0.35 / 30 + 1e-9;
});

test('spikes are held back; a sustained width change is accepted on the 4th measurement', () => {
  const app = boot(); setAuto(app, true);
  for (let i = 0; i < 30 * 10; i++) frame(app, mesh(0.5, 0.5, 0.4));
  const w0 = app.track().w, z0 = app.zoom();
  frame(app, mesh(0.5, 0.5, 0.9));   // width spike
  frame(app, mesh(0.5, 0.5, 0.05));  // width spike
  frame(app, mesh(0.2, 0.5, 0.4));   // centre jump of 0.3
  const held = app.track().w === w0 && Math.abs(app.zoom() - z0) < 1e-3;
  frame(app, mesh(0.5, 0.5, 0.4));   // back to normal, clears the count
  frame(app, mesh(0.5, 0.5, 0.2)); frame(app, mesh(0.5, 0.5, 0.2)); frame(app, mesh(0.5, 0.5, 0.2));
  const stillOld = app.track().w === w0;
  frame(app, mesh(0.5, 0.5, 0.2));
  return held && stillOld && Math.abs(app.track().w - 0.2) < 1e-12;
});

test('empty, zero-width, non-finite and frame-clipped meshes are ignored', () => {
  const app = boot(); setAuto(app, true);
  for (let i = 0; i < 30 * 10; i++) frame(app, mesh(0.5, 0.5, 0.4));
  const before = { ...app.track() };
  const bad = [
    [{ x: 0.5, y: 0.4 }, { x: 0.5, y: 0.6 }],                                         // zero width
    [{ x: NaN, y: NaN }, { x: NaN, y: NaN }],                                         // non-finite
    [{ x: -0.02, y: 0.5 }, { x: 0.3, y: 0.5 }, { x: 0.1, y: 0.6 }, { x: 0.1, y: 0.4 }], // clipped at left edge
    [],                                                                               // empty mesh
  ];
  for (const lm of bad) frame(app, lm);
  const after = app.track();
  return after.w === before.w && after.x === before.x && after.seen === before.seen && after.outliers === 0;
});

test('auto zoom is clamped to the manual 1–3 range and the zoom slider mirrors it', () => {
  const app = boot(); setAuto(app, true);
  const az = app.el('autoZoom');
  az.value = '5'; az.emit('input');
  for (let i = 0; i < 360; i++) frame(app, mesh(0.5, 0.5, 0.2));   // target 25 → limit 3
  const hi = app.zoom(), hiShown = +app.el('zoom').value;
  az.value = '0.2'; az.emit('input');
  for (let i = 0; i < 360; i++) frame(app, mesh(0.5, 0.5, 0.5));   // target 0.4 → limit 1
  const lo = app.zoom();
  note(`max applied ${hi.toFixed(3)} (slider shows ${hiShown}), min applied ${lo.toFixed(3)}`);
  return hi <= 3 + 1e-9 && hi > 2.99 && Math.abs(hiShown - hi) < 0.01 && lo >= 1 - 1e-9 && lo < 1.01;
});

test('manual zoom/pan work with Auto Track off; their sliders lock while it is on', () => {
  const app = boot();
  const zEl = app.el('zoom'), pEl = app.el('panX');
  zEl.value = '1.7'; zEl.emit('input');
  pEl.value = '0.2'; pEl.emit('input');
  for (let i = 0; i < 60; i++) frame(app, mesh(0.5, 0.5, 0.4));
  const manualOk = app.zoom() === 1.7 && app.panX() === 0.2;
  setAuto(app, true);
  const locked = zEl.disabled === true && pEl.disabled === true;
  setAuto(app, false);
  return manualOk && locked && zEl.disabled === false;
});

test('pan depends only on face position, not on size changes', () => {
  const run = widthAt => {
    const app = boot(); setAuto(app, true);
    const pans = [];
    for (let i = 0; i < 30 * 8; i++) {
      const t = i / 30;
      frame(app, mesh(t < 4 ? 0.5 - 0.2 * t / 4 : 0.3, 0.5, widthAt(t)));
      pans.push(app.panX());
    }
    return pans;
  };
  const a = run(() => 0.4), b = run(t => 0.4 - 0.15 * Math.min(t / 4, 1));
  const maxDiff = Math.max(...a.map((v, i) => Math.abs(v - b[i])));
  note(`max pan difference between runs with different sizes: ${maxDiff}, final pan ${a.at(-1).toFixed(3)}`);
  return maxDiff < 1e-12 && Math.abs(a.at(-1) - 0.2) < 0.01;
});

test('zoom result is the same at 30 fps and 15 fps', () => {
  const run = fps => {
    const app = boot(); setAuto(app, true);
    for (let i = 0; i < fps * 8; i++) frame(app, mesh(0.5, 0.5, 0.5 - 0.17 * Math.min(i / fps, 4) / 4), 1000 / fps);
    return app.zoom();
  };
  const a = run(30), b = run(15);
  note(`30 fps ${a.toFixed(4)}, 15 fps ${b.toFixed(4)}`);
  return Math.abs(a - b) < 0.03;
});

test('a failing MediaPipe send does not stop the camera loop', async () => {
  const app = boot(); await tick();
  const cam = app.get('cam'), seg = app.get('seg');
  seg.send = async () => { throw new Error('boom'); };
  let rejected = false;
  await cam.o.onFrame().catch(() => { rejected = true; });
  return !rejected && app.log.errors.length > 0;
});

test('the webcam is requested once', async () => {
  const app = boot(); await tick();
  return app.log.gum === 1;
});

test('UI handlers run without throwing before the models load', async () => {
  const app = boot();
  try {
    app.el('toggleMode').click();
    app.el('toggleChroma').click();
    app.el('toggleUI').click();
    app.el('uploadLocal').click();
    app.el('snapshot').click();
    await tick();
    return true;
  } catch (e) {
    note(e.message);
    return false;
  }
});

let failed = 0;
for (const { name, fn } of tests) {
  let ok = false, why = '';
  try { ok = await fn(); } catch (e) { why = ` (${e.message})`; }
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${why}`);
}
console.log(`${tests.length - failed}/${tests.length} passed`);
process.exitCode = failed ? 1 : 0;
