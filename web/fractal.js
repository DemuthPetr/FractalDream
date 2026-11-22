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
  engine: 'both',        // classic (escape-time) | flames | both
  flameShare: 0.5,       // in 'both': fraction of genomes that are flames (a story's `flames` overrides)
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
    // Genome clock: absolute start + integrated morph rate (deterministic).
    fx.clock = (settings.storyStart || 0) + Story.integral(story, storyT, 'morphRate') * P;
  } else {
    fx = Story.idle();
    fx.zoomPhase = nowSec * fx.zoomSpeed;
    fx.rotPhase = nowSec * fx.rotSpeed;
    fx.huePhase = nowSec * fx.hueSpeed;
    fx.clock = nowSec;
  }
  fx.storyT = storyT;
  return fx;
}

// ---------- WebGL ----------
const canvas = document.getElementById('c');
const gl = canvas.getContext('webgl2', { antialias: false, preserveDrawingBuffer: false, powerPreference: 'low-power' });
if (!gl) document.body.innerHTML = '<p style="color:#fff;font:16px sans-serif;padding:2em">WebGL2 is not available.</p>';
const halfFloat = gl && !!gl.getExtension('EXT_color_buffer_float');
const flamesOk = halfFloat;   // the flame accumulation buffer needs a float render target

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

let progFractal, progTrail, progCopy, progFlame, progZero, progTone;
const targets = { w: 0, h: 0, fractal: null, flame: null, acc: null, fb: [null, null], cur: 0, fresh: true };
const flameState = { n: 0, bufs: [], vaos: [], tf: null, cur: 0, frame: 0, active: false };

function makeTarget(w, h) {
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  if (halfFloat) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
  else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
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
    freeTarget(targets.fractal); freeTarget(targets.fb[0]); freeTarget(targets.fb[1]);
    freeTarget(targets.flame); freeTarget(targets.acc);
    targets.fractal = makeTarget(w, h);
    if (flamesOk) { targets.flame = makeTarget(w, h); targets.acc = makeTarget(w, h); flameState.active = false; }
    targets.fb = [makeTarget(w, h), makeTarget(w, h)];
    targets.w = w; targets.h = h; targets.fresh = true;
  }
}

function init() {
  progFractal = program(SHADERS.fractal);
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
  const gA = genome(idx + skip), gB = genome(idx + skip + 1);
  const { vr, aspect } = fieldGeometry();
  const trail = fx.trail >= 0 ? fx.trail : settings.trail;
  const t = (s % 86400);
  // Engine per genome: same engine -> interpolate genomes; different -> crossfade the two renders.
  const eA = isFlame(idx + skip, fx), eB = isFlame(idx + skip + 1, fx);
  const wFlame = eA + (eB - eA) * m;

  // 1a) flames -> targets.flame
  if (wFlame > 0.001) {
    const fA = flameGenome(idx + skip), fB = flameGenome(idx + skip + 1);
    // Morphing from a classic genome: hold the flame genome that is fading in.
    drawFlame(eA ? fA : fB, eB ? fB : fA, eA && eB ? m : 0, fx, vr, aspect, t);
  } else flameState.active = false;

  // 1b) fractal -> targets.fractal
  gl.viewport(0, 0, targets.w, targets.h);
  gl.bindFramebuffer(gl.FRAMEBUFFER, targets.fractal.fbo);
  gl.useProgram(progFractal.p);
  const u = progFractal.u;
  gl.uniform4f(u.uViewRect, vr[0], 1 - vr[1] - vr[3], vr[2], vr[3]); // GL y-up
  gl.uniform1f(u.uAspect, aspect);
  gl.uniform1f(u.uTime, t);
  gl.uniform1f(u.uMorph, m);
  gl.uniform4fv(u.uGA, gA);
  gl.uniform4fv(u.uGB, gB);
  gl.uniform4f(u.uFxA, fx.intensity, fx.saturation, fx.breathing, fx.drift);
  gl.uniform4f(u.uFxB, fx.tunnel, fx.spiral, fx.lattice, fx.symMix);
  gl.uniform4f(u.uFxC, fx.zoomPhase % (Math.PI * 2), fx.rotPhase % (Math.PI * 2), fx.huePhase % 1, fx.flash);
  gl.uniform4f(u.uFxD, fx.fade, fx.noise, fx.sym, settings.vignette);
  gl.uniform1f(u.uBright, settings.brightness);
  if (wFlame < 0.999) gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

  // 2) blend with previous frame -> fb[cur]
  const prev = targets.fb[1 - targets.cur], out = targets.fb[targets.cur];
  gl.bindFramebuffer(gl.FRAMEBUFFER, out.fbo);
  gl.useProgram(progTrail.p);
  gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, targets.fractal.tex);
  gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, prev.tex);
  gl.uniform1i(progTrail.u.uNew, 0);
  gl.uniform1i(progTrail.u.uPrev, 1);
  gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, (targets.flame || targets.fractal).tex);
  gl.uniform1i(progTrail.u.uFlame, 2);
  gl.uniform1f(progTrail.u.uMix, flamesOk ? wFlame : 0);
  gl.uniform4f(progTrail.u.uViewRect, vr[0], 1 - vr[1] - vr[3], vr[2], vr[3]);
  gl.uniform1f(progTrail.u.uTrail, targets.fresh ? 0 : Math.min(0.97, trail));
  gl.uniform1f(progTrail.u.uChroma, 0.5 + fx.noise);
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  targets.fresh = false;

  // 3) present
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.viewport(0, 0, canvas.width, canvas.height);
  gl.useProgram(progCopy.p);
  gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, out.tex);
  gl.uniform1i(progCopy.u.uTex, 0);
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  targets.cur = 1 - targets.cur;

  state = { idx: idx + skip, morph: m, fx, story: story ? story.name : '(none)', engine: wFlame > 0.5 ? 'flame' : 'classic', points: flameState.n };
}

// ---------- loop with FPS cap ----------
let last = 0, fpsCount = 0, fpsTime = 0, fpsShown = 0;
function loop(ts) {
  if (paused) return;
  requestAnimationFrame(loop);
  const minDt = 1000 / Math.max(1, settings.fps);
  if (ts - last < minDt - 2) return;
  last = ts;
  frame(ts);
  fpsCount++;
  if (ts - fpsTime > 1000) { fpsShown = fpsCount; fpsCount = 0; fpsTime = ts; updateDebug(); }
}

function setPaused(p) {
  if (p === paused) return;
  paused = p;
  if (!paused) { targets.fresh = true; requestAnimationFrame(loop); }
}

// ---------- stories ----------
async function loadStory(id) {
  if (id === storyId) return;
  storyId = id;
  if (!id) { story = null; return; }
  const [kind, name] = id.split(':');
  const url = (kind === 'user' ? 'userstories/' : 'stories/') + encodeURIComponent(name) + '.json';
  try {
    const res = await fetch(url, { cache: 'no-store' });
    if (!res.ok) throw new Error(res.status + ' ' + res.statusText);
    const data = await res.json();
    if (storyId === id) story = Story.compile(data);
  } catch (e) {
    console.warn('fractaldream: could not load story', id, e);
    if (storyId === id) story = null;
  }
}

function applySettings(next) {
  const oldScale = settings.renderScale, oldMode = settings.mode;
  settings = Object.assign({}, settings, next);
  if (settings.renderScale !== oldScale) targets.w = 0;
  if (settings.mode !== oldMode) { genomeCache.clear(); flameCache.clear(); }
  loadStory(settings.story);
}

// Host (WebView2) messages: {type:'settings', settings:{...}} | {type:'pause', value:bool} | {type:'skip'}
if (window.chrome && window.chrome.webview) {
  window.chrome.webview.addEventListener('message', (e) => {
    const msg = e.data || {};
    if (msg.type === 'settings') applySettings(msg.settings || {});
    else if (msg.type === 'pause') setPaused(!!msg.value);
    else if (msg.type === 'skip') skip++;
  });
  window.chrome.webview.postMessage({ type: 'ready' });
}
// Settings preview (settings.html embeds this page in an iframe).
window.addEventListener('message', (e) => {
  if (e.source === window.parent && e.data && e.data.type === 'settings') applySettings(e.data.settings || {});
});

// ---------- debug overlay ----------
const dbg = document.getElementById('debug');
function updateDebug() {
  if (!instance.debug || !state.fx) return;
  dbg.style.display = 'block';
  const fx = state.fx;
  dbg.textContent =
    `${fpsShown} fps  ${targets.w}x${targets.h}${halfFloat ? ' f16' : ''}\n` +
    `genome ${state.idx} (${state.engine}${state.engine === 'flame' ? ', ' + (state.points / 1e6).toFixed(1) + 'M points' : ''})  morph ${state.morph.toFixed(2)}\n` +
    `story ${state.story}${fx.phase ? '  phase "' + fx.phase + '"  t=' + fx.storyT.toFixed(0) + 's' : ''}\n` +
    ['tunnel', 'spiral', 'lattice', 'breathing', 'drift', 'flash', 'fade'].map((k) => `${k} ${(+fx[k]).toFixed(2)}`).join('  ');
}
window.addEventListener('keydown', (e) => {
  if (e.code === 'Space') { skip++; e.preventDefault(); }
  if (e.code === 'KeyD') { instance.debug = !instance.debug; dbg.style.display = instance.debug ? 'block' : 'none'; }
});

if (gl) {
  init();
  applySettings({});
  requestAnimationFrame(loop);
}
