// Fractal Dream renderer: endlessly morphing random fractals (WebGL2).
// All state is a pure function of Date.now() + a seed, so separate instances
// (one per monitor) stay in sync without talking to each other.
'use strict';

const DEFAULT_SETTINGS = {
  mode: 'span',          // span | mirror | independent
  speed: 1.0,
  holdSeconds: 12,
  morphSeconds: 8,
  brightness: 1.0,
  renderScale: 0.6,      // fraction of native resolution for the fractal pass
  trail: 0.55,
  fps: 30,
  story: '',             // '' = none, 'builtin:<id>' or 'user:<id>'
  storyStart: 0,         // epoch seconds
  storyPace: 1.0,        // >1 = slower story
  vignette: 0.5,
  debug: false,          // diagnostics overlay on every screen (host setting)
  engine: 'both',        // classic (escape-time) | flames | both | journey (3D flight, journey.js)
  levelSeconds: 90,      // journey: length of one level (world)
  style: 'varied',       // classic engine: varied (every family below, picked per genome) | bold (big graphic shapes) | lace (the Plasma renderer's dense filaments)
  fly: 0,                // layered flight when no story sets it (0 = off, 1 = full)
  flyPace: 1.0,          // flight speed multiplier
  flameShare: 0.5,       // in 'both': fraction of genomes that are flames (a story's `flames` overrides)
  videoSrc: '',          // video to mix in, a URL the host serves (CORS-enabled); '' = none
  videoMix: 0.5,         // 0 = fractals only, 0.5 = both (screen blend), 1 = video only (a story's `video` overrides)
  videoStart: 0,         // epoch seconds: video time = (now - videoStart) mod duration, the same on every screen
  videoState: 'playing', // playing | paused (held at videoPos, still mixed in) | stopped (not playing, not mixed in)
  videoPos: 0,           // seconds since videoStart where a paused video is held (the page applies mod duration)
  skip: 0,               // host's "Next fractal" count: genome offset, the same for every page (screens, preview)
};

// Per-instance data supplied by the host via the URL (never synced):
//   vr=x,y,w,h  this screen's normalised rect in the whole field (span)
//   aspect=     whole field aspect ratio (span)
//   screen=     screen index (salt for independent mode)
const params = new URLSearchParams(location.search);
const instance = {
  viewRect: (params.get('vr') || '0,0,1,1').split(',').map(Number),
  fieldAspect: params.has('aspect') ? +params.get('aspect') : 0,
  screen: +(params.get('screen') || 0),
  debug: params.has('debug'),
};

let settings = Object.assign({}, DEFAULT_SETTINGS);
for (const k of Object.keys(DEFAULT_SETTINGS)) {
  if (params.has(k)) {
    const v = params.get(k);
    settings[k] = typeof DEFAULT_SETTINGS[k] === 'number' ? +v : v;
  }
}

let skip = 0;          // local "next genome" offset (Space key)
let paused = false;
let story = null;      // compiled story or null
let storyId = null;

// ---------- genomes ----------
function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const SYMS = [1, 1, 2, 3, 4, 5, 6, 6, 8, 12];
const genomeCache = new Map();

function genome(i) {
  const salt = settings.mode === 'independent' ? (instance.screen + 1) * 0x9E3779B1 : 0;
  const key = i + ':' + salt;
  if (genomeCache.has(key)) return genomeCache.get(key);
  const r = mulberry32((Math.imul(i, 2654435761) ^ salt) >>> 0);
  r(); r();
  // Variation weights: one dominant variation plus random small amounts of the others.
  // Minor variations are often exactly 0, so the shader can skip them.
  const minor = (k) => (r() < 0.5 ? 0 : r() * k);
  const w = [minor(0.35), minor(0.35), minor(0.3), minor(0.3), minor(0.25)];
  const dom = r() < 0.4 ? 0 : r() < 0.3 ? 4 : Math.floor(r() * 4);
  w[dom] += 1.0;
  const sum = w[0] + w[1] + w[2] + w[3] + w[4];
  // Constant c: Kali-friendly (negative quadrant) blended with a Julia-friendly ring.
  const ka = [-(0.35 + r() * 0.75), -(0.15 + r() * 0.85)];
  const ja = r() * Math.PI * 2, jr = 0.62 + r() * 0.2;
  const jw = w[1] / sum;
  const c = [ka[0] * (1 - jw) + Math.cos(ja) * jr * jw, ka[1] * (1 - jw) + Math.sin(ja) * jr * jw];
  const g = new Float32Array([
    c[0], c[1], 0.15 + r() * 0.85, 0.7 + r() * 1.1,
    w[0], w[1], w[2], w[3],
    SYMS[Math.floor(r() * SYMS.length)], r() * Math.PI * 2, r(), r() < 0.7 ? 0 : r(),
    r(), 0.25 + r() * 0.75, 0.75 + r() * 0.35, 0.6 + r() * 0.9,
    w[4], 0.9 + r() * 0.5, 0, 0,                       // bubbles: weight, inversion radius
  ]);
  if (genomeCache.size > 64) genomeCache.clear();
  genomeCache.set(key, g);
  return g;
}

// 'lace' style: the Plasma renderer's genome generator, unchanged (same draws in the same order), so
// at the same clock and settings it shows the same fractal as the Plasma wallpaper did.
const LACE_SYMS = [1, 2, 3, 4, 5, 6, 8];
function laceGenome(i) {
  const salt = settings.mode === 'independent' ? (instance.screen + 1) * 0x9E3779B1 : 0;
  const key = 'lace:' + i + ':' + salt;
  if (genomeCache.has(key)) return genomeCache.get(key);
  const R = mulberry32((Math.imul(i, 2654435761) ^ salt) >>> 0);
  const rnd = (a, b) => a + R() * (b - a);
  const wk = rnd(0.4, 1.0);
  const wj = R() < 0.5 ? rnd(0.0, 0.6) : 0;
  const ws = R() < 0.5 ? rnd(0.0, 0.7) : 0;
  const ww = R() < 0.4 ? rnd(0.0, 0.5) : 0;
  const g = [
    rnd(-1.3, -0.35), rnd(-1.3, -0.35), rnd(-0.6, 0.6), rnd(0.85, 1.12),
    wk, wj, ws, ww,
    LACE_SYMS[Math.floor(R() * LACE_SYMS.length)], rnd(1.0, 3.5), rnd(0.2, 1.2), rnd(1.2, 3.5),
    R(), R(), R(), rnd(0.02, 0.12),
  ];
  // bubbles, drawn last: dominant in ~18 % of genomes, a faint flavour in some
  const wb = R() < 0.18 ? rnd(2.0, 3.5) : (R() < 0.5 ? 0 : rnd(0.0, 0.25));
  g.push(wb, rnd(0.9, 1.4), 0, 0);
  const out = new Float32Array(g);
  if (genomeCache.size > 64) genomeCache.clear();
  genomeCache.set(key, out);
  return out;
}

// Flames: own genome stream (same index, different seed), and a per-index engine choice.
const flameCache = new Map();
function flameGenome(i) {
  const salt = settings.mode === 'independent' ? (instance.screen + 1) * 0x9E3779B1 : 0;
  const key = i + ':' + salt;
  if (!flameCache.has(key)) {
    if (flameCache.size > 32) flameCache.clear();
    flameCache.set(key, Flame.genome((Math.imul(i, 2654435761) ^ salt ^ 0x5F1A3E) >>> 0));
  }
  return flameCache.get(key);
}
function isFlame(i, fx) {
  if (!flamesOk || settings.engine === 'classic') return 0;
  if (settings.engine === 'flames') return 1;
  const salt = settings.mode === 'independent' ? (instance.screen + 1) * 0x9E3779B1 : 0;
  const share = fx.flames >= 0 ? fx.flames : settings.flameShare;
  return mulberry32((Math.imul(i, 0x85EBCA6B) ^ salt ^ 0x2C1B3C6D) >>> 0)() < share ? 1 : 0;
}

// ---------- varied style: many families, a chosen spot to look at, several palette types ----------
// Families: julia, box, kleinian, newton, liquid (families.js) plus bold and lace. Each genome picks one, its
// parameters and palette, then probes a few camera spots at 64x36 on the GPU and keeps the most interesting
// one (contrast, detail spread over the screen, not noise, not empty). Genomes that stay dull are rerolled.
// The probe renders the whole field, so every screen (span) picks the same spot.
const VARIED = [['julia', 0.19], ['box', 0.13], ['kleinian', 0.14], ['newton', 0.12], ['liquid', 0.13],
                ['bold', 0.16], ['lace', 0.13]];
const variedCache = new Map();
const probe = { fbo: null, tex: null, w: 64, h: 36, px: null };

function hsv(h, s, v) {
  const f = (n) => { const k = (n + h * 6) % 6; return v - v * s * Math.max(0, Math.min(k, 4 - k, 1)); };
  return [f(5), f(3), f(1)];
}

// Renders g into the probe target. vr = part of the field (x, y, w, h; GL y-up).
function probeRender(prog, g, vr) {
  if (!probe.fbo) {
    probe.tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, probe.tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, probe.w, probe.h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    probe.fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, probe.fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, probe.tex, 0);
    probe.px = new Uint8Array(probe.w * probe.h * 4);
  }
  gl.bindFramebuffer(gl.FRAMEBUFFER, probe.fbo);
  gl.viewport(0, 0, probe.w, probe.h);
  gl.useProgram(prog.p);
  const u = prog.u;
  gl.uniform4f(u.uViewRect, vr[0], vr[1], vr[2], vr[3]);
  gl.uniform1f(u.uAspect, 16 / 9);
  gl.uniform1f(u.uTime, 0);
  gl.uniform1f(u.uMorph, 0);
  gl.uniform4fv(u.uGA, g);
  gl.uniform4fv(u.uGB, g);
  gl.uniform4f(u.uFxA, 1, 1, 0, 0);
  gl.uniform4f(u.uFxB, 0, 0, 0, 0);
  gl.uniform4f(u.uFxC, 0, 0, 0, 0);
  gl.uniform4f(u.uFxD, 0, 0, 0, 0);
  gl.uniform1f(u.uBright, 1);
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  gl.readPixels(0, 0, probe.w, probe.h, gl.RGBA, gl.UNSIGNED_BYTE, probe.px);
  return probe.px;
}

// Mean colour difference between neighbouring pixels: high where the formula is chaotic per pixel (noise).
function colourNoise(d, W, H) {
  let n = 0;
  for (let y = 0; y < H; y++) for (let x = 0; x + 1 < W; x++) {
    const i = (y * W + x) * 4;
    n += (Math.abs(d[i] - d[i + 4]) + Math.abs(d[i + 1] - d[i + 5]) + Math.abs(d[i + 2] - d[i + 6])) / 765;
  }
  return n / (H * (W - 1));
}

// Noise at real pixel density: two small patches of the field, each probe pixel ~ one screen pixel.
function probeNoise(prog, g) {
  const W = probe.w, H = probe.h, pw = W / 1150, ph = H / 650;
  const n = colourNoise(probeRender(prog, g, [0.5 - pw / 2, 0.5 - ph / 2, pw, ph]), W, H);
  return Math.max(n, colourNoise(probeRender(prog, g, [0.27, 0.62, pw, ph]), W, H));
}

// Interest of the whole view at 64x36.
function probeScore(prog, g) {
  const W = probe.w, H = probe.h;
  const d = probeRender(prog, g, [0, 0, 1, 1]), L = new Float32Array(W * H);
  let mean = 0, dark = 0, bright = 0, sat = 0;
  for (let i = 0; i < W * H; i++) {
    const r = d[i * 4] / 255, gg = d[i * 4 + 1] / 255, b = d[i * 4 + 2] / 255;
    const l = 0.299 * r + 0.587 * gg + 0.114 * b;
    L[i] = l; mean += l; if (l < 0.04) dark++; if (l > 0.97) bright++;
    sat += Math.max(r, gg, b) - Math.min(r, gg, b);
  }
  mean /= W * H; dark /= W * H; bright /= W * H; sat /= W * H;
  let varSum = 0, grad = 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const l = L[y * W + x];
    varSum += (l - mean) ** 2;
    if (x + 1 < W) grad += Math.abs(L[y * W + x + 1] - l);
    if (y + 1 < H) grad += Math.abs(L[(y + 1) * W + x] - l);
  }
  const sd = Math.sqrt(varSum / (W * H));
  grad /= 2 * W * H;
  // detail coverage: share of 8x6 blocks with their own contrast (interest spread over the screen)
  let busy = 0;
  for (let by = 0; by < 6; by++) for (let bx = 0; bx < 8; bx++) {
    let m = 0, v = 0, n = 0;
    for (let y = by * 6; y < by * 6 + 6; y++) for (let x = bx * 8; x < bx * 8 + 8; x++) { m += L[y * W + x]; n++; }
    m /= n;
    for (let y = by * 6; y < by * 6 + 6; y++) for (let x = bx * 8; x < bx * 8 + 8; x++) v += (L[y * W + x] - m) ** 2;
    if (Math.sqrt(v / n) > 0.05) busy++;
  }
  const cover = busy / 48;
  let score = sd + 0.8 * Math.min(grad, 0.12) + 0.25 * cover + 0.15 * Math.min(sat, 0.5);
  score -= 2.0 * Math.max(0, grad - 0.2);     // aliasing at probe scale
  score -= 0.8 * Math.max(0, dark - 0.55);    // mostly empty
  score -= 0.8 * Math.max(0, bright - 0.25);  // blown out
  if (mean < 0.05 || sd < 0.05) score -= 1;
  return score;
}

// Parameters, palette and camera candidates of one family. r = RNG.
function familyParams(fam, r) {
  const g = new Float32Array(32);
  const pick = (a) => a[Math.floor(r() * a.length)];
  let variant = 0, cams;
  const ring = (rad, zLo, zHi, cx = 0, cy = 0) => () => {
    const a = r() * Math.PI * 2, d = Math.sqrt(r()) * rad;
    return [cx + Math.cos(a) * d, cy + Math.sin(a) * d, zLo + r() * (zHi - zLo), r() * Math.PI * 2];
  };
  if (fam === 'julia') {
    variant = r() < 0.62 ? 0 : r() < 0.6 ? 1 : 2;
    const pw = variant === 0 ? pick([2, 2, 2, 3, 3, 4, 5]) : 2;
    let c;
    if (pw === 2 && variant === 0) {
      // on the Mandelbrot set's main cardioid edge: the most intricate Julia sets
      const t = r() * Math.PI * 2, s = 0.96 + r() * 0.08;
      c = [s * (0.5 * Math.cos(t) - 0.25 * Math.cos(2 * t)), s * (0.5 * Math.sin(t) - 0.25 * Math.sin(2 * t))];
    } else {
      const t = r() * Math.PI * 2, d = variant === 0 ? 0.45 + r() * 0.5 : 0.3 + r() * 1.3;
      c = [Math.cos(t) * d, Math.sin(t) * d];
    }
    g.set([c[0], c[1], pw, 0, 0.2 + r() * 0.8, 0.5 + r() * 2.5, 0, 0], 4);
    cams = ring(1.1, -0.6, 2.6);
  } else if (fam === 'box') {
    variant = r() < 0.3 ? 1 : 0;
    const sc = (r() < 0.6 ? -1 : 1) * (1.5 + r() * 1.5), julia = r() < 0.45 ? 1 : 0;
    g.set([sc, 0.15 + r() * 0.45, 0.8 + r() * 0.4, 0.8 + r() * 0.5, (r() - 0.5) * 2, (r() - 0.5) * 2, julia, 0], 4);
    cams = ring(julia ? 2.5 : 4.5, julia ? -1.2 : -1.8, 1.8);
  } else if (fam === 'kleinian') {
    variant = r() < 0.4 ? 1 : 0;
    g.set([0.8 + r() * 0.6, 0.55 + r() * 0.75, r() < 0.5 ? 0 : (r() - 0.5) * 1.2, 0, (r() - 0.5) * 0.8, (r() - 0.5) * 0.8, 0, 0], 4);
    cams = ring(2.5, -1.2, 1.4);
  } else if (fam === 'newton') {
    variant = r() < 0.4 ? 1 : 0;
    const nova = r() < 0.4 ? 0.12 + r() * 0.35 : 0, na = r() * Math.PI * 2;
    g.set([pick([3, 3, 4, 5, 6, 7]), 0.7 + r() * 0.9, (r() - 0.5) * 0.8, 0, Math.cos(na) * nova, Math.sin(na) * nova, 0, 0], 4);
    cams = ring(1.3, -0.4, 2.2);
  } else {   // liquid
    variant = r() < 0.4 ? 1 : 0;
    g.set([0.6 + r() * 1.6, 1.5 + r() * 3.5, 1.5 + r() * 4.5, 0.015 + r() * 0.06, 4 + Math.floor(r() * 3), 0, 0, 0], 4);
    cams = ring(8, -0.4, 0.5);
  }
  // palette: type, frequency, phase; three colours (hues apart by type)
  const type = Math.floor(r() * 5);
  const h = r(), sp = type === 3 ? 0.5 : (r() < 0.5 ? 1 : -1) * (0.08 + r() * 0.3);
  const c1 = type === 0 ? [r(), r(), r()] : hsv(h, 0.55 + r() * 0.45, 0.75 + r() * 0.25);
  const c2 = hsv((h + sp + 1) % 1, 0.5 + r() * 0.5, 0.7 + r() * 0.3);
  const c3 = hsv((h + 2 * sp + 1.3) % 1, 0.4 + r() * 0.6, 0.6 + r() * 0.4);
  g.set([type, 0.5 + r() * 2.0, r(), 0], 12);
  g.set([...c1, 0.4 + r() * 1.1], 16);
  g.set([...c2, r()], 20);
  g.set(c3, 24);
  g[28] = r() < 0.3 ? pick([2, 3, 4, 5, 6, 8]) : 1;    // kaleidoscope only sometimes
  g[30] = variant;
  g[31] = FAMILIES.indexOf(fam);
  return { g, cams, variant };
}

function variedGenome(i) {
  const salt = settings.mode === 'independent' ? (instance.screen + 1) * 0x9E3779B1 : 0;
  const key = i + ':' + salt;
  if (variedCache.has(key)) return variedCache.get(key);
  const r = mulberry32((Math.imul(i, 0x27D4EB2F) ^ salt ^ 0x7A3D19) >>> 0);
  let x = r() * VARIED.reduce((s, f) => s + f[1], 0), fam = VARIED[0][0];
  for (const [name, w] of VARIED) { if ((x -= w) < 0) { fam = name; break; } }
  let out;
  if (fam === 'bold') {
    const g = Float32Array.from(genome(i));
    if (r() < 0.6) g[8] = 1;   // fewer mandalas than the bold style alone
    out = { kind: 'bold', name: 'bold', prog: progFractal, g };
  } else if (fam === 'lace') {
    out = { kind: 'lace', name: 'lace', prog: progLace, g: laceGenome(i), lace: true };
  } else {
    const prog = progFamily[FAMILIES.indexOf(fam)];
    let best = null;
    for (let attempt = 0; attempt < 4 && !(best && best.score > 0.3); attempt++) {
      const { g, cams, variant } = familyParams(fam, r);
      const cand = [];
      for (let k = 0; k < 6; k++) {
        g.set(cams(), 0);
        cand.push({ score: probeScore(prog, g), g: Float32Array.from(g), variant });
      }
      // the best views first; per-pixel noise (chaotic regions) costs a lot, checked only for these
      cand.sort((x, y) => y.score - x.score);
      for (const c of cand.slice(0, 2)) {
        c.score -= 4.0 * Math.max(0, probeNoise(prog, c.g) - 0.06);
        if (!best || c.score > best.score) best = c;
      }
    }
    out = { kind: fam + ':' + best.variant, name: fam + (best.variant ? ' ' + best.variant : ''), prog, g: best.g, score: best.score };
  }
  if (variedCache.size > 16) variedCache.clear();
  variedCache.set(key, out);
  return out;
}

// ---------- time / story ----------
function fxAt(nowSec) {
  let fx, storyT = 0;
  if (story) {
    storyT = (nowSec - (settings.storyStart || 0)) / Math.max(settings.storyPace, 0.05);
    fx = Story.evaluate(story, storyT);
    const P = Math.max(settings.storyPace, 0.05);
    fx.zoomPhase = Story.integral(story, storyT, 'zoomSpeed') * P;
    fx.rotPhase = Story.integral(story, storyT, 'rotSpeed') * P;
    fx.huePhase = Story.integral(story, storyT, 'hueSpeed') * P;
    fx.flyDist = Story.integral(story, storyT, 'flySpeed') * P;
    // Genome clock: absolute start + integrated morph rate (deterministic).
    fx.clock = (settings.storyStart || 0) + Story.integral(story, storyT, 'morphRate') * P;
  } else {
    fx = Story.idle();
    fx.zoomPhase = nowSec * fx.zoomSpeed;
    fx.rotPhase = nowSec * fx.rotSpeed;
    fx.huePhase = nowSec * fx.hueSpeed;
    fx.flyDist = nowSec * fx.flySpeed;
    fx.clock = nowSec;
  }
  fx.storyT = storyT;
  // Flight: amount (story or setting), distance with surges, wandering focus. All from the clock, so
  // every screen flies the same path.
  fx.flyAmt = Math.min(1, Math.max(0, fx.fly >= 0 ? fx.fly : settings.fly));
  if (fx.flyAmt > 0) {
    const t = nowSec, sharp = (x) => Math.sign(x) * x * x * x * x;
    // surges: quick rushes forward and recoils (displacement; ~1 log-unit/s peaks at surge 1)
    const surge = fx.surge * (0.8 * sharp(Math.sin(t * 0.9)) + 0.5 * sharp(Math.sin(t * 0.37 + 1.3)));
    fx.flyD = fx.flyDist * settings.flyPace + surge;
    const st = fx.steer;
    fx.foe = [0.5 + st * (0.12 * Math.sin(t * 0.13) + 0.08 * Math.sin(t * 0.051 + 2.0)),
              0.5 + st * (0.10 * Math.sin(t * 0.11 + 1.0) + 0.07 * Math.sin(t * 0.043))];
  }
  return fx;
}

// ---------- WebGL ----------
const canvas = document.getElementById('c');
const gl = canvas.getContext('webgl2', { antialias: false, preserveDrawingBuffer: false, powerPreference: 'low-power' });
if (!gl) document.body.innerHTML = '<p style="color:#fff;font:16px sans-serif;padding:2em">WebGL2 is not available.</p>';
const halfFloat = gl && !!gl.getExtension('EXT_color_buffer_float');
const flamesOk = halfFloat;   // the flame accumulation buffer needs a float render target

// ---------- diagnostics: GPU timers per pass (EXT_disjoint_timer_query_webgl2, if the driver has it) ----------
const timerExt = gl && gl.getExtension('EXT_disjoint_timer_query_webgl2');
const glInfo = (() => {
  if (!gl) return {};
  const dbgInfo = gl.getExtension('WEBGL_debug_renderer_info');
  return {
    renderer: dbgInfo ? gl.getParameter(dbgInfo.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
    vendor: dbgInfo ? gl.getParameter(dbgInfo.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR),
    version: gl.getParameter(gl.VERSION), floatTargets: halfFloat, gpuTimers: !!timerExt,
  };
})();
const diag = {
  gpu: { flame: 0, classic: 0, journey: 0, post: 0 },   // ms, smoothed
  cpuMs: 0, frameMs: 0, lastTs: 0, pending: [], host: null,
};
function diagActive() { return instance.debug || settings.debug; }
function gpuBegin(name) {
  if (!timerExt || !diagActive()) return null;
  const q = gl.createQuery();
  gl.beginQuery(timerExt.TIME_ELAPSED_EXT, q);
  return { q, name };
}
function gpuEnd(t) {
  if (!t) return;
  gl.endQuery(timerExt.TIME_ELAPSED_EXT);
  diag.pending.push(t);
}
function gpuCollect() {
  if (!timerExt) return;
  const disjoint = gl.getParameter(timerExt.GPU_DISJOINT_EXT);
  while (diag.pending.length) {
    const t = diag.pending[0];
    if (!gl.getQueryParameter(t.q, gl.QUERY_RESULT_AVAILABLE)) break;
    if (!disjoint) {
      const ms = gl.getQueryParameter(t.q, gl.QUERY_RESULT) / 1e6;
      diag.gpu[t.name] = diag.gpu[t.name] * 0.9 + ms * 0.1;
    }
    gl.deleteQuery(t.q);
    diag.pending.shift();
  }
  if (diag.pending.length > 30) { for (const t of diag.pending) gl.deleteQuery(t.q); diag.pending = []; }
}

function compile(type, src) {
  const s = gl.createShader(type);
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
  return s;
}
function program(fsrc, vsrc, attrib, feedback) {
  const p = gl.createProgram();
  gl.attachShader(p, compile(gl.VERTEX_SHADER, vsrc || SHADERS.vert));
  gl.attachShader(p, compile(gl.FRAGMENT_SHADER, fsrc));
  gl.bindAttribLocation(p, 0, attrib || 'aPos');
  if (feedback) gl.transformFeedbackVaryings(p, feedback, gl.SEPARATE_ATTRIBS);
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
  const u = {};
  const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
  for (let i = 0; i < n; i++) {
    const name = gl.getActiveUniform(p, i).name.replace(/\[0\]$/, '');
    u[name] = gl.getUniformLocation(p, name);
  }
  return { p, u };
}

let progFamily = [], progJourney = [], progFractal, progLace, progTrail, progCopy, progFlame, progZero, progTone;
const targets = { w: 0, h: 0, fractal: null, flame: null, acc: null, fb: [null, null], cur: 0, fresh: true };
const flameState = { n: 0, bufs: [], vaos: [], tf: null, cur: 0, frame: 0, active: false };

function makeTarget(w, h) {
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  if (halfFloat) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
  else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  // mirrored repeat: flight layers sample outside 0..1 (shrunken far layers tile without seams)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.MIRRORED_REPEAT);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.MIRRORED_REPEAT);
  const fbo = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
  return { tex, fbo };
}
function freeTarget(t) { if (t) { gl.deleteTexture(t.tex); gl.deleteFramebuffer(t.fbo); } }

function resize() {
  const dpr = window.devicePixelRatio || 1;
  const W = Math.max(1, Math.round(canvas.clientWidth * dpr));
  const H = Math.max(1, Math.round(canvas.clientHeight * dpr));
  if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; }
  const s = Math.min(1, Math.max(0.2, settings.renderScale));
  const w = Math.max(1, Math.round(W * s)), h = Math.max(1, Math.round(H * s));
  if (w !== targets.w || h !== targets.h) {
    freeTarget(targets.fractal); freeTarget(targets.fractalB); freeTarget(targets.fb[0]); freeTarget(targets.fb[1]);
    freeTarget(targets.flame); freeTarget(targets.acc); freeTarget(targets.journey); freeTarget(targets.journeyB);
    targets.fractal = makeTarget(w, h);
    targets.fractalB = makeTarget(w, h);   // the other family while two different ones crossfade
    if (flamesOk) { targets.flame = makeTarget(w, h); targets.acc = makeTarget(w, h); flameState.active = false; }
    targets.fb = [makeTarget(w, h), makeTarget(w, h)];
    targets.journey = targets.journeyB = null;
    targets.w = w; targets.h = h; targets.fresh = true;
  }
  // journey: ray marching is the costliest pass, drawn smaller (adaptive) and filtered up by the trail pass
  const jw = Math.max(16, Math.round(w * journeyCost.scale)), jh = Math.max(9, Math.round(h * journeyCost.scale));
  if (!targets.journey || jw !== targets.jw || jh !== targets.jh) {
    freeTarget(targets.journey); freeTarget(targets.journeyB);
    targets.journey = makeTarget(jw, jh);
    targets.journeyB = makeTarget(jw, jh);   // the next level while its iris opens
    targets.jw = jw; targets.jh = jh;
  }
}

function init() {
  progFractal = program(SHADERS.fractal);
  progLace = program(SHADERS.lace);
  progFamily = FAMILIES.map((_, n) => program(SHADERS.family(n)));
  progJourney = Journey.WORLDS.map((_, w) => program(Journey.shader(w)));
  progTrail = program(SHADERS.trail);
  progCopy = program(SHADERS.copy);
  if (flamesOk) {
    progFlame = program(SHADERS.flameFrag, SHADERS.flameVert, 'aState', ['vState']);
    progZero = program(SHADERS.zero);
    progTone = program(SHADERS.flameTone);
    flameState.tf = gl.createTransformFeedback();
  }
  const vbo = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
}

// Point buffers for the chaos game, sized to the pixels this screen shows (not the whole span field):
// density comes from accumulating over ~22 frames instead of from more points. Splatting is the main GPU cost:
// 1 M points/screen measured ~42 % GPU on a mid-range GPU, 0.3 M ~17 %.
function ensureFlamePoints(localPixels) {
  const n = Math.max(150000, Math.min(700000, Math.round(localPixels * 0.25 / 50000) * 50000));
  if (n === flameState.n) return;
  for (const b of flameState.bufs) gl.deleteBuffer(b);
  for (const v of flameState.vaos) gl.deleteVertexArray(v);
  const init = new Float32Array(n * 4);   // age 0 -> every point is re-seeded on its first step
  flameState.bufs = []; flameState.vaos = [];
  for (let i = 0; i < 2; i++) {
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    const b = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, b);
    gl.bufferData(gl.ARRAY_BUFFER, init, gl.DYNAMIC_COPY);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 0, 0);
    flameState.bufs.push(b); flameState.vaos.push(vao);
  }
  // Leave no state buffer bound to ARRAY_BUFFER: when the transform feedback writes into it, Chromium
  // rejects the draw ("transform feedback buffer ... also bound to a non-transform-feedback target").
  gl.bindBuffer(gl.ARRAY_BUFFER, null);
  gl.bindVertexArray(null);
  flameState.n = n;
}

const lerpArr = (a, b, m, out) => { for (let i = 0; i < out.length; i++) out[i] = a[i] + (b[i] - a[i]) * m; return out; };
const flameX = new Float32Array(Flame.NT * Flame.TV * 4);
const flameA = new Float32Array(Flame.NT * 8), flameVI = new Int32Array(Flame.NT * 4), flameVW = new Float32Array(Flame.NT * 4);

// Packs the interpolated genome into affine params + up to 4 active variations per transform.
function packFlame() {
  const TV4 = Flame.TV * 4;
  for (let t = 0; t < Flame.NT; t++) {
    for (let k = 0; k < 8; k++) flameA[t * 8 + k] = flameX[t * TV4 + k];
    const act = [];
    for (let v = 0; v < Flame.VARS.length; v++) {
      const w = flameX[t * TV4 + 8 + v];
      if (Math.abs(w) > 1e-4) act.push([v, w]);
    }
    act.sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]));
    for (let j = 0; j < 4; j++) {
      flameVI[t * 4 + j] = j < act.length ? act[j][0] : 0;
      flameVW[t * 4 + j] = j < act.length ? act[j][1] : 0;
    }
  }
}

function drawFlame(fA, fB, m, fx, vr, aspect, t) {
  const M = Flame.META, dom = m < 0.5 ? fA : fB;
  const fieldPixels = targets.w * targets.h / Math.max(1e-3, vr[2] * vr[3]);
  ensureFlamePoints(targets.w * targets.h);
  lerpArr(fA.subarray(0, flameX.length), fB.subarray(0, flameX.length), m, flameX);
  packFlame();
  const cum = [0, 0, 0, 0];
  let tot = 0;
  for (let k = 0; k < 4; k++) { tot += flameX[k * Flame.TV * 4 + 6]; cum[k] = tot; }
  const sym = dom[M], symShare = sym > 1 ? (sym - 1) / (sym - 1 + 2) : 0;
  const finalOn = fA[M + 2] > 0.5 || fB[M + 2] > 0.5 ? 1 : 0;
  const scale = Math.exp(Math.log(fA[M + 8]) + (Math.log(fB[M + 8]) - Math.log(fA[M + 8])) * m);
  const decay = 0.955, steps = 1;

  gl.bindFramebuffer(gl.FRAMEBUFFER, targets.acc.fbo);
  gl.viewport(0, 0, targets.w, targets.h);
  if (!flameState.active) { gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT); flameState.active = true; }
  gl.enable(gl.BLEND);
  // decay in place: dst = dst * decay
  gl.blendFunc(gl.ZERO, gl.CONSTANT_COLOR);
  gl.blendColor(decay, decay, decay, decay);
  gl.useProgram(progZero.p);
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  // chaos game step + additive splat
  gl.blendFunc(gl.ONE, gl.ONE);
  const u = progFlame.u;
  gl.useProgram(progFlame.p);
  gl.uniform4fv(u.uA, flameA);
  gl.uniform4iv(u.uVI, flameVI);
  gl.uniform4fv(u.uVW, flameVW);
  gl.uniform4f(u.uCum, cum[0], cum[1], cum[2], cum[3]);
  const forced = fx.sym > 1 ? fx.symMix * 0.45 : 0;
  const tunnel = fx.tunnel * 0.22, lattice = fx.lattice * 0.18;
  gl.uniform4f(u.uSym, sym, dom[M + 1], symShare, finalOn);
  gl.uniform4f(u.uPal, fA[M + 4] + (fB[M + 4] - fA[M + 4]) * m, fA[M + 5] + (fB[M + 5] - fA[M + 5]) * m,
    fA[M + 6] + (fB[M + 6] - fA[M + 6]) * m, fx.huePhase % 1);
  gl.uniform4f(u.uCam, scale / Math.exp(0.55 * Math.sin(fx.zoomPhase)), -fx.rotPhase,
    fA[M + 10] + (fB[M + 10] - fA[M + 10]) * m, fA[M + 11] + (fB[M + 11] - fA[M + 11]) * m);
  gl.uniform4f(u.uWarp, fx.breathing, fx.drift, fx.spiral, t);
  gl.uniform4f(u.uCopies, tunnel, lattice, fx.sym, forced);
  gl.uniform4f(u.uViewRect, vr[0], 1 - vr[1] - vr[3], vr[2], vr[3]);
  gl.uniform1f(u.uAspect, aspect);
  gl.uniform1ui(u.uFrame, (flameState.frame++ * 7919 + instance.screen * 104729) >>> 0);
  gl.uniform1i(u.uSteps, steps);
  const cur = flameState.cur;
  gl.bindVertexArray(flameState.vaos[cur]);
  gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, flameState.tf);
  gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, flameState.bufs[1 - cur]);
  gl.beginTransformFeedback(gl.POINTS);
  gl.drawArrays(gl.POINTS, 0, flameState.n);
  gl.endTransformFeedback();
  gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, null);
  gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, null);
  gl.bindVertexArray(null);
  flameState.cur = 1 - cur;
  gl.disable(gl.BLEND);

  // tone map -> targets.flame
  gl.bindFramebuffer(gl.FRAMEBUFFER, targets.flame.fbo);
  gl.useProgram(progTone.p);
  gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, targets.acc.tex);
  const ut = progTone.u;
  gl.uniform1i(ut.uAcc, 0);
  gl.uniform1f(ut.uMean, flameState.n / (1 - decay) / fieldPixels);
  gl.uniform4f(ut.uViewRect, vr[0], 1 - vr[1] - vr[3], vr[2], vr[3]);
  gl.uniform1f(ut.uAspect, aspect);
  gl.uniform1f(ut.uTime, t);
  gl.uniform1f(ut.uBright, settings.brightness);
  gl.uniform4f(ut.uFxA, fx.intensity, fx.saturation, fx.breathing, fx.drift);
  gl.uniform4f(ut.uFxC, 0, 0, 0, fx.flash);
  gl.uniform4f(ut.uFxD, fx.fade, fx.noise, fx.sym, settings.vignette);
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
}

const smoothstep = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

function fieldGeometry() {
  if (settings.mode === 'span') {
    const vr = instance.viewRect;
    const aspect = instance.fieldAspect || (canvas.clientWidth / vr[2]) / (canvas.clientHeight / vr[3]);
    return { vr, aspect };
  }
  return { vr: [0, 0, 1, 1], aspect: canvas.clientWidth / Math.max(1, canvas.clientHeight) };
}

let state = {};

function drawClassic(target, A, B, m, fx, vr, aspect, t) {
  gl.viewport(0, 0, targets.w, targets.h);
  gl.bindFramebuffer(gl.FRAMEBUFFER, target.fbo);
  const prog = A.prog;
  gl.useProgram(prog.p);
  const u = prog.u;
  gl.uniform4f(u.uViewRect, vr[0], 1 - vr[1] - vr[3], vr[2], vr[3]); // GL y-up
  gl.uniform1f(u.uAspect, aspect);
  gl.uniform1f(u.uTime, t);
  gl.uniform1f(u.uMorph, m);
  gl.uniform4fv(u.uGA, A.g);
  gl.uniform4fv(u.uGB, B.g);
  gl.uniform4f(u.uFxA, fx.intensity, fx.saturation, fx.breathing, fx.drift);
  gl.uniform4f(u.uFxB, fx.tunnel, fx.spiral, fx.lattice, fx.symMix);
  // lace scrolls its tunnel with period 2, the others zoom with sin(): each needs its own wrap
  gl.uniform4f(u.uFxC, fx.zoomPhase % (A.lace ? 2 : Math.PI * 2), fx.rotPhase % (Math.PI * 2), fx.huePhase % 1, fx.flash);
  gl.uniform4f(u.uFxD, fx.fade, fx.noise, fx.sym, settings.vignette);
  gl.uniform1f(u.uBright, settings.brightness);
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
}

// ---------- journey: 3D worlds, level after level (journey.js) ----------
// The journey's resolution follows its GPU time (when the driver has timer queries): it aims at a budget per
// frame, so a slow GPU or several screens get a softer picture instead of a slide show.
const journeyCost = { scale: 0.75, ms: 0, pending: [], checked: 0, budget: 8 };
function journeyTimerBegin() {
  if (!timerExt) return null;
  const q = gl.createQuery();
  gl.beginQuery(timerExt.TIME_ELAPSED_EXT, q);
  return q;
}
function journeyTimerEnd(q, nowSec, passes) {
  if (!q) return;
  gl.endQuery(timerExt.TIME_ELAPSED_EXT);
  const J = journeyCost;
  J.pending.push([q, passes]);   // per pass: the iris draws two levels for a few seconds
  const disjoint = gl.getParameter(timerExt.GPU_DISJOINT_EXT);
  while (J.pending.length && gl.getQueryParameter(J.pending[0][0], gl.QUERY_RESULT_AVAILABLE)) {
    const [p, n] = J.pending.shift();
    const ms = gl.getQueryParameter(p, gl.QUERY_RESULT) / 1e6 / n;
    if (!disjoint) J.ms = J.ms ? J.ms * 0.9 + ms * 0.1 : ms;
    gl.deleteQuery(p);
  }
  if (J.pending.length > 30) { for (const [p] of J.pending) gl.deleteQuery(p); J.pending = []; }
  diag.gpu.journey = J.ms;
  if (nowSec - J.checked > 2 && J.ms > 0) {
    J.checked = nowSec;
    // cost ~ pixels ~ scale^2
    const want = Math.min(1, Math.max(0.3, J.scale * Math.sqrt(J.budget / J.ms)));
    if (Math.abs(want - J.scale) / J.scale > 0.12) { J.scale = J.scale + (want - J.scale) * 0.6; J.ms = 0; }
  }
}

function drawJourney(target, L, time, levelLen, fx, vr, aspect, t) {
  const cam = Journey.camera(L, time, levelLen);
  gl.viewport(0, 0, targets.jw, targets.jh);
  gl.bindFramebuffer(gl.FRAMEBUFFER, target.fbo);
  const prog = progJourney[L.world], u = prog.u;
  gl.useProgram(prog.p);
  gl.uniform4f(u.uViewRect, vr[0], 1 - vr[1] - vr[3], vr[2], vr[3]);
  gl.uniform1f(u.uAspect, aspect);
  gl.uniform1f(u.uTime, t);
  gl.uniform4fv(u.uG, L.g);
  gl.uniformMatrix3fv(u.uRot, false, L.R);
  gl.uniform3f(u.uCamPos, cam.pos[0], cam.pos[1], cam.pos[2]);
  gl.uniform3f(u.uCamFwd, cam.dir[0], cam.dir[1], cam.dir[2]);
  gl.uniform3f(u.uCamUp, cam.up[0], cam.up[1], cam.up[2]);
  gl.uniform1f(u.uCamD, cam.d);
  gl.uniform1f(u.uPix, 2 / Journey.focal / (targets.jh / vr[3]));
  gl.uniform4f(u.uFxA, fx.intensity, fx.saturation, fx.breathing, fx.drift);
  gl.uniform4f(u.uFxB, fx.tunnel, fx.spiral, fx.lattice, fx.symMix);
  gl.uniform4f(u.uFxC, fx.zoomPhase % (Math.PI * 2), fx.rotPhase % (Math.PI * 2), fx.huePhase % 1, fx.flash);
  gl.uniform4f(u.uFxD, fx.fade, fx.noise, fx.sym, settings.vignette);
  gl.uniform1f(u.uBright, settings.brightness);
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  return cam;
}

// Level of the journey at clock s: the current world, and the previous one while the iris opens.
function journeyLevels(s) {
  const len = Math.max(20, settings.levelSeconds || 90);
  const x = s / len, li = Math.floor(x) + skip + (settings.skip | 0), u = (x - Math.floor(x)) * len;
  const salt = settings.mode === 'independent' ? (instance.screen + 1) * 0x9E3779B1 : 0;
  const cur = Journey.genome(li, salt);
  const prev = u < Journey.PORTAL ? Journey.genome(li - 1, salt) : null;
  return { len, u, cur, prev, iris: prev ? smoothstep(0, Journey.PORTAL, u) : 0 };
}

function frame(nowMs) {
  resize();
  const nowSec = Date.now() / 1000;
  const fx = fxAt(nowSec);

  const hold = Math.max(0, settings.holdSeconds), morph = Math.max(0.1, settings.morphSeconds);
  const cycle = hold + morph;
  const s = fx.clock * settings.speed;
  const idx = Math.floor(s / cycle);
  const f = s - idx * cycle;
  const m = smoothstep(hold, cycle, f);
  const gi = idx + skip + (settings.skip | 0);   // genome index: clock + host skips + local (Space) skips
  let sA, sB;
  if (settings.style === 'varied') { sA = variedGenome(gi); sB = variedGenome(gi + 1); }
  else {
    const lace = settings.style === 'lace', gen = lace ? laceGenome : genome;
    const side = (i) => ({ kind: settings.style, name: settings.style, prog: lace ? progLace : progFractal, g: gen(i), lace });
    sA = side(gi); sB = side(gi + 1);
  }
  const { vr, aspect } = fieldGeometry();
  const trail = fx.trail >= 0 ? fx.trail : settings.trail;
  const t = (s % 86400);
  // Engine per genome: same engine -> interpolate genomes; different -> crossfade the two renders.
  const eA = isFlame(gi, fx), eB = isFlame(gi + 1, fx);
  const wFlame = eA + (eB - eA) * m;
  const vOn = videoTexture();
  const vMix = vOn && settings.videoState !== 'stopped' ? Math.min(1, Math.max(0, fx.video >= 0 ? fx.video : settings.videoMix)) : 0;
  if (vOn && nowSec - videoSyncAt > 1) { videoSyncAt = nowSec; syncVideo(false); }
  const vOnly = vMix >= 0.999;   // nothing of the fractals shows: skip their passes
  // journey weight: a story's `journey` or the engine setting; a ramp crossfades only in its middle part
  // -1 = the setting; between -1 and 0 it eases from the setting to 0, so a story ramping from "setting" to
  // an explicit value never jumps
  const jSet = settings.engine === 'journey' ? 1 : 0;
  const jRaw = fx.journey >= 0 ? Math.min(1, fx.journey) : fx.journey > -1 ? jSet * -fx.journey : jSet;
  const jW = jRaw <= 0.001 ? 0 : jRaw >= 0.999 ? 1 : smoothstep(0.3, 0.7, jRaw);
  const flatOff = vOnly || jW >= 0.999;   // the 2D engines don't show

  // 1) journey -> targets.journey (+ targets.journeyB while a level's iris opens)
  let jl = null;
  if (jW > 0.001 && !vOnly) {
    const tq = journeyTimerBegin();
    jl = journeyLevels(s);
    if (jl.prev) {
      jl.cam = drawJourney(targets.journey, jl.prev, jl.len + jl.u, jl.len, fx, vr, aspect, t);
      drawJourney(targets.journeyB, jl.cur, jl.u, jl.len, fx, vr, aspect, t);
    } else jl.cam = drawJourney(targets.journey, jl.cur, jl.u, jl.len, fx, vr, aspect, t);
    journeyTimerEnd(tq, nowSec, jl.prev ? 2 : 1);
  } else diag.gpu.journey = 0;

  // 1a) flames -> targets.flame
  if (wFlame > 0.001 && !flatOff) {
    const fA = flameGenome(gi), fB = flameGenome(gi + 1);
    // Morphing from a classic genome: hold the flame genome that is fading in.
    const tq = gpuBegin('flame');
    drawFlame(eA ? fA : fB, eB ? fB : fA, eA && eB ? m : 0, fx, vr, aspect, t);
    gpuEnd(tq);
  } else { flameState.active = false; diag.gpu.flame = 0; }

  // 1b) classic -> targets.fractal (+ targets.fractalB). A flame side holds the other side's classic image.
  // Same family: one pass interpolating the genomes; different families: both rendered, the trail pass crossfades.
  const cA = eA && !eB ? sB : sA, cB = eB && !eA ? sA : sB;
  const sameFam = cA.kind === cB.kind;
  const famMix = sameFam ? 0 : m;
  if (wFlame < 0.999 && !flatOff) {
    const tq = gpuBegin('classic');
    if (sameFam) drawClassic(targets.fractal, cA, cB, m, fx, vr, aspect, t);
    else {
      if (famMix < 0.999) drawClassic(targets.fractal, cA, cA, 0, fx, vr, aspect, t);
      if (famMix > 0.001) drawClassic(targets.fractalB, cB, cB, 0, fx, vr, aspect, t);
    }
    gpuEnd(tq);
  } else diag.gpu.classic = 0;
  const tqPost = gpuBegin('post');

  // 2) blend with previous frame -> fb[cur]
  const prev = targets.fb[1 - targets.cur], out = targets.fb[targets.cur];
  gl.bindFramebuffer(gl.FRAMEBUFFER, out.fbo);
  gl.viewport(0, 0, targets.w, targets.h);
  gl.useProgram(progTrail.p);
  gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, targets.fractal.tex);
  gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, prev.tex);
  gl.uniform1i(progTrail.u.uNew, 0);
  gl.uniform1i(progTrail.u.uPrev, 1);
  gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, (targets.flame || targets.fractal).tex);
  gl.uniform1i(progTrail.u.uFlame, 2);
  gl.uniform1f(progTrail.u.uMix, flamesOk ? wFlame : 0);
  gl.activeTexture(gl.TEXTURE4); gl.bindTexture(gl.TEXTURE_2D, targets.fractalB.tex);
  gl.uniform1i(progTrail.u.uNewB, 4);
  gl.uniform1f(progTrail.u.uFam, famMix <= 0.001 ? 0 : famMix >= 0.999 ? 1 : famMix);
  gl.uniform4f(progTrail.u.uViewRect, vr[0], 1 - vr[1] - vr[3], vr[2], vr[3]);
  gl.uniform1f(progTrail.u.uTrail, targets.fresh ? 0 : Math.min(0.97, trail));
  gl.uniform1f(progTrail.u.uChroma, 0.5 + fx.noise);
  gl.uniform1f(progTrail.u.uSplit, Math.max(0, fx.chroma || 0));
  gl.uniform1f(progTrail.u.uAspect, aspect);
  gl.uniform1f(progTrail.u.uFly, (fx.flyAmt || 0) * (1 - jW));   // layered flight fakes depth: not over 3D
  gl.uniform1f(progTrail.u.uFlyD, fx.flyAmt > 0 ? fx.flyD % 3600 : 0);
  // field uv is GL y-up in the shaders
  gl.uniform2f(progTrail.u.uFlyFoe, fx.foe ? fx.foe[0] : 0.5, fx.foe ? 1 - fx.foe[1] : 0.5);
  gl.uniform1f(progTrail.u.uVideoMix, vMix);
  gl.uniform1f(progTrail.u.uMelt, Math.max(0, fx.melt || 0));
  gl.uniform1f(progTrail.u.uJMix, jW);
  gl.uniform1f(progTrail.u.uIris, jl && jl.prev ? Math.max(1e-3, jl.iris) : 0);
  if (jW > 0) {
    gl.activeTexture(gl.TEXTURE5); gl.bindTexture(gl.TEXTURE_2D, targets.journey.tex);
    gl.uniform1i(progTrail.u.uJourney, 5);
    gl.activeTexture(gl.TEXTURE6); gl.bindTexture(gl.TEXTURE_2D, targets.journeyB.tex);
    gl.uniform1i(progTrail.u.uJourneyB, 6);
  }
  gl.uniform1f(progTrail.u.uTime, t % 3600);
  if (vMix > 0) {
    gl.activeTexture(gl.TEXTURE3); gl.bindTexture(gl.TEXTURE_2D, video.tex);
    gl.uniform1i(progTrail.u.uVideo, 3);
    // cover the whole field: crop the video's longer side; y flipped (video rows top-down, field GL y-up)
    const va = video.w / Math.max(1, video.h);
    gl.uniform2f(progTrail.u.uVideoFit, va > aspect ? aspect / va : 1, va > aspect ? -1 : -va / aspect);
    gl.uniform1f(progTrail.u.uVideoGain, settings.brightness);
  }
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  targets.fresh = false;

  // 3) present
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.viewport(0, 0, canvas.width, canvas.height);
  gl.useProgram(progCopy.p);
  gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, out.tex);
  gl.uniform1i(progCopy.u.uTex, 0);
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  gpuEnd(tqPost);
  targets.cur = 1 - targets.cur;

  state = { idx: gi, morph: m, fx, story: story ? story.name : '(none)', storyLen: story ? story.length : 0,
            engine: jW > 0.5 ? 'journey' : wFlame > 0.5 ? 'flame' : 'classic', wFlame, vMix, jW,
            level: jl ? jl.cur : null, levelU: jl ? jl.u : 0, levelLen: jl ? jl.len : 0, cam: jl ? jl.cam : null,
            family: sameFam ? cA.name : cA.name + ' → ' + cB.name, score: cA.score, points: wFlame > 0.001 ? flameState.n : 0 };
}

// ---------- video ----------
// A <video> element feeds a texture that the trail pass mixes into the image, so trails, chroma, flight and
// the screen blend all apply to it. Every screen plays its own element and keeps it at the shared clock
// position (small drift: playback rate nudge; large: seek), like the genomes are kept in sync.
const video = { el: null, src: '', tex: null, ready: false, fresh: false, w: 0, h: 0 };
function setVideo(src) {
  if (src === video.src) return;
  video.src = src;
  video.ready = false;
  if (video.el) { video.el.pause(); video.el.removeAttribute('src'); video.el.load(); video.el = null; }
  if (!src) return;
  const el = document.createElement('video');
  el.muted = true; el.loop = true; el.playsInline = true; el.preload = 'auto';
  el.crossOrigin = 'anonymous';   // the host's server sends CORS headers, so WebGL may read the frames
  el.addEventListener('loadeddata', () => {
    if (video.el !== el) return;
    video.ready = true; video.w = el.videoWidth; video.h = el.videoHeight;
    syncVideo(true);
  });
  el.addEventListener('error', () => {
    if (video.el === el) { video.ready = false; console.warn('fractaldream: video failed', src, el.error && el.error.message); }
  });
  if (el.requestVideoFrameCallback) {
    const onFrame = () => { if (video.el !== el) return; video.fresh = true; el.requestVideoFrameCallback(onFrame); };
    el.requestVideoFrameCallback(onFrame);
  }
  el.src = src;
  video.el = el;
  if (!paused && videoPlaying()) el.play().catch(() => {});
}
const videoPlaying = () => (settings.videoState || 'playing') === 'playing';
function syncVideo(force) {
  const el = video.el, d = el && el.duration;
  if (!el || !video.ready || !isFinite(d) || d <= 0) return;
  if (!videoPlaying()) {
    // paused: every screen holds the same frame; stopped: nothing plays (the mix is 0)
    if (!el.paused) el.pause();
    if (settings.videoState === 'paused') {
      const hold = (((settings.videoPos || 0) % d) + d) % d;
      if (Math.abs(el.currentTime - hold) > 0.05) el.currentTime = hold;
    }
    return;
  }
  if (el.paused && !paused) el.play().catch(() => {});
  const want = (((Date.now() / 1000 - (settings.videoStart || 0)) % d) + d) % d;
  let err = el.currentTime - want;
  if (err > d / 2) err -= d; else if (err < -d / 2) err += d;
  if (force || Math.abs(err) > 1.5) { el.currentTime = want; el.playbackRate = 1; }
  else el.playbackRate = Math.abs(err) < 0.04 ? 1 : 1 - Math.max(-0.1, Math.min(0.1, err * 0.5));
}
// Uploads a new video frame; returns whether a frame is available.
function videoTexture() {
  const el = video.el;
  if (!el || !video.ready || el.readyState < 2) return false;
  if (!video.tex) {
    video.tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, video.tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.MIRRORED_REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.MIRRORED_REPEAT);
    video.fresh = true;
  }
  if (video.fresh || !el.requestVideoFrameCallback) {
    gl.bindTexture(gl.TEXTURE_2D, video.tex);
    try { gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, el); }
    catch (e) { console.warn('fractaldream: video frame not readable', e); video.ready = false; return false; }
    video.fresh = false;
    video.w = el.videoWidth; video.h = el.videoHeight;
  }
  return true;
}
let videoSyncAt = 0;

// ---------- loop with FPS cap ----------
let last = 0, fpsCount = 0, fpsTime = 0, fpsShown = 0;
function loop(ts) {
  if (paused) return;
  requestAnimationFrame(loop);
  const minDt = 1000 / Math.max(1, settings.fps);
  if (ts - last < minDt - 2) return;
  if (diag.lastTs) diag.frameMs = diag.frameMs * 0.9 + (ts - diag.lastTs) * 0.1;
  diag.lastTs = ts;
  last = ts;
  const c0 = performance.now();
  frame(ts);
  diag.cpuMs = diag.cpuMs * 0.9 + (performance.now() - c0) * 0.1;
  gpuCollect();
  fpsCount++;
  if (ts - fpsTime > 1000) {
    fpsShown = fpsCount * 1000 / (ts - fpsTime); fpsCount = 0; fpsTime = ts;
    updateDebug();
    sendStats();
  }
}

// Once a second while diagnostics are on: this screen's numbers to the host (Settings → Diagnostics).
function sendStats() {
  if (!diagActive() || !HostBridge.present) return;
  HostBridge.post({
    type: 'stats', screen: instance.screen, fps: +fpsShown.toFixed(1), cap: settings.fps,
    cpuMs: +diag.cpuMs.toFixed(2), gpu: { flame: +diag.gpu.flame.toFixed(2), classic: +diag.gpu.classic.toFixed(2), journey: +diag.gpu.journey.toFixed(2), post: +diag.gpu.post.toFixed(2) },
    w: targets.w, h: targets.h, engine: state.engine, points: state.points, genome: state.idx,
    story: state.story, phase: state.fx ? state.fx.phase : '', gl: glInfo,
  });
}

function setPaused(p) {
  if (p === paused) return;
  paused = p;
  if (video.el) { if (paused) video.el.pause(); else { if (videoPlaying()) video.el.play().catch(() => {}); syncVideo(true); } }
  if (!paused) { targets.fresh = true; diag.lastTs = 0; requestAnimationFrame(loop); }
  else updateDebug();
}

// ---------- stories ----------
// Hosts that can't serve stories over the page's origin (the Plasma plugin loads web/ from file://, where
// fetch() is blocked) hand them over as {type:'storyData', id, story}; those win over fetching.
const inlineStories = new Map();
async function loadStory(id) {
  // a trip is generated here, seeded by its start: a new arc for every start, the same on every screen
  const key = id && id.startsWith('trip:') ? id + '@' + (settings.storyStart | 0) : id;
  if (key === storyId) return;
  storyId = key;
  if (!id) { story = null; return; }
  if (id.startsWith('trip:')) {
    const data = Trip.generate(id, settings.storyStart | 0);
    story = data ? Story.compile(data) : null;
    return;
  }
  if (inlineStories.has(id)) { story = Story.compile(inlineStories.get(id)); return; }
  if (location.protocol === 'file:') return;   // fetch can't work there: the host sends {type:'storyData'}
  const [kind, name] = id.split(':');
  const url = (kind === 'user' ? 'userstories/' : 'stories/') + encodeURIComponent(name) + '.json';
  try {
    const res = await fetch(url, { cache: 'no-store' });
    if (!res.ok) throw new Error(res.status + ' ' + res.statusText);
    const data = await res.json();
    if (storyId === id) story = Story.compile(data);
  } catch (e) {
    if (storyId === id && inlineStories.has(id)) return;   // arrived from the host meanwhile
    console.warn('fractaldream: could not load story', id, e);
    if (storyId === id) story = null;
  }
}

function applySettings(next) {
  const oldScale = settings.renderScale, oldMode = settings.mode;
  settings = Object.assign({}, settings, next);
  if (settings.renderScale !== oldScale) targets.w = 0;
  if (settings.mode !== oldMode) { genomeCache.clear(); flameCache.clear(); }
  if (!['varied', 'bold', 'lace'].includes(settings.style)) settings.style = 'varied';
  if (settings.mode !== oldMode) variedCache.clear();
  loadStory(settings.story);
  setVideo(settings.videoSrc || '');
  if (video.ready && (next.videoStart !== undefined || next.videoState !== undefined || next.videoPos !== undefined)) syncVideo(true);
  updateDebug();
}

// Host messages (bridge.js: WebView2 on Windows, Qt WebChannel on Linux/Plasma):
// {type:'settings', settings:{...}} | {type:'pause', value:bool} | {type:'skip'} | {type:'hostStats', stats}
// | {type:'storyData', id, story}
if (HostBridge.present) {
  HostBridge.listen((msg) => {
    if (msg.type === 'settings') applySettings(msg.settings || {});
    else if (msg.type === 'pause') setPaused(!!msg.value);
    else if (msg.type === 'skip') skip++;
    else if (msg.type === 'hostStats') { diag.host = msg.stats; updateDebug(); }
    else if (msg.type === 'storyData' && msg.id && msg.story) {
      inlineStories.set(msg.id, msg.story);
      if (storyId === msg.id) story = Story.compile(msg.story);
    }
  });
  HostBridge.post({ type: 'ready' });
}
// Embedding page (a parent window posting {type:'settings'}); the hosts' native settings windows use the bridge instead.
window.addEventListener('message', (e) => {
  if (e.source === window.parent && e.data && e.data.type === 'settings') applySettings(e.data.settings || {});
});

// ---------- debug overlay ----------
const dbg = document.getElementById('debug');
let overlayLocal = null;   // D key: local override of the setting
function updateDebug() {
  const on = overlayLocal != null ? overlayLocal : diagActive();
  dbg.style.display = on ? 'block' : 'none';
  if (!on || !state.fx) return;
  const fx = state.fx, n = (v, d = 2) => (+v).toFixed(d);
  const gpu = timerExt ? `GPU flame ${n(diag.gpu.flame)} · classic ${n(diag.gpu.classic)} · journey ${n(diag.gpu.journey)} · post ${n(diag.gpu.post)} ms`
                       : 'GPU pass timers not available';
  const h = diag.host;
  const lines = [
    `${paused ? 'PAUSED' : n(fpsShown, 1) + ' fps'} (cap ${settings.fps}) · frame ${n(diag.frameMs, 1)} ms · JS ${n(diag.cpuMs)} ms · ${gpu}`,
    `render ${targets.w}×${targets.h} (${Math.round(settings.renderScale * 100)} %)${halfFloat ? ' f16' : ''} · ${settings.mode} · ${settings.style} · screen ${instance.screen}`,
    `engine ${state.engine}${state.wFlame > 0 && state.wFlame < 1 ? ' (crossfade ' + n(state.wFlame) + ')' : ''} · genome ${state.idx} · morph ${n(state.morph)}` +
      (state.points ? ` · ${n(state.points / 1e6)} M points` : '') +
      (state.engine === 'classic' ? ` · ${state.family}${state.score != null ? ' (interest ' + n(state.score) + ')' : ''}` : ''),
    (state.level ? `journey: level ${state.level.li} · ${state.level.depthName} · ${state.level.name} · ${n(state.levelU, 0)} / ${state.levelLen} s` +
      (state.cam ? ` · scale ${state.cam.d.toExponential(2)}` : '') + ` · render ${targets.jw}×${targets.jh}\n` : '') +
    (video.src ? `video ${video.ready ? video.w + '×' + video.h + ' at ' + n(video.el.currentTime, 1) + ' s' : 'loading…'} · mix ${n(state.vMix || 0)} · ` : '') +
    `story ${state.story}${fx.phase ? ` · phase "${fx.phase}" · t ${n(fx.storyT % (state.storyLen || 1), 0)} / ${n(state.storyLen, 0)} s` : ''}`,
    ['intensity', 'saturation', 'breathing', 'drift', 'melt', 'tunnel', 'spiral', 'lattice', 'flash', 'fade', 'noise', 'chroma'].map((k) => `${k} ${n(fx[k])}`).join('  '),
    `fly ${n(fx.flyAmt || 0)} speed ${n(fx.flySpeed, 3)} steer ${n(fx.steer)} surge ${n(fx.surge)}  ` +
    `sym ${fx.sym}/${n(fx.symMix)}  trail ${n(fx.trail >= 0 ? fx.trail : settings.trail)}  flames ${fx.flames >= 0 ? n(fx.flames) : 'setting'}  ` +
      `zoom ${n(fx.zoomSpeed, 3)}  rot ${n(fx.rotSpeed, 3)}  hue ${n(fx.hueSpeed, 3)}  morphRate ${n(fx.morphRate)}`,
    h ? `app CPU ${n(h.cpu, 1)} % · ` + (h.gpu != null ? `app GPU 3D ${n(h.gpu, 1)} % (system ${n(h.gpuTotal, 1)} %) · VRAM ${h.vramMB} MB · ` : 'GPU n/a · ') +
        `RAM ${h.ramMB} MB · ${h.processes} processes`
      : (HostBridge.present ? 'host stats: waiting…' : 'host stats: only in the app'),
    `${glInfo.renderer || ''}`,
  ];
  dbg.textContent = lines.join('\n');
}
window.addEventListener('keydown', (e) => {
  if (e.code === 'Space') { skip++; e.preventDefault(); }
  if (e.code === 'KeyD') { overlayLocal = !(overlayLocal != null ? overlayLocal : diagActive()); updateDebug(); }
});

if (gl) {
  init();
  applySettings({});
  requestAnimationFrame(loop);
}
