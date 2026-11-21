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
  const w = [r() * 0.35, r() * 0.35, r() * 0.3, r() * 0.3];
  const dom = r() < 0.5 ? 0 : Math.floor(r() * 4);
  w[dom] += 1.0;
  const sum = w[0] + w[1] + w[2] + w[3];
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
  ]);
  if (genomeCache.size > 64) genomeCache.clear();
  genomeCache.set(key, g);
  return g;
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

function compile(type, src) {
  const s = gl.createShader(type);
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
  return s;
}
function program(fsrc) {
  const p = gl.createProgram();
  gl.attachShader(p, compile(gl.VERTEX_SHADER, SHADERS.vert));
  gl.attachShader(p, compile(gl.FRAGMENT_SHADER, fsrc));
  gl.bindAttribLocation(p, 0, 'aPos');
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

let progFractal, progTrail, progCopy;
const targets = { w: 0, h: 0, fractal: null, fb: [null, null], cur: 0, fresh: true };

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
    targets.fractal = makeTarget(w, h);
    targets.fb = [makeTarget(w, h), makeTarget(w, h)];
    targets.w = w; targets.h = h; targets.fresh = true;
  }
}

function init() {
  progFractal = program(SHADERS.fractal);
  progTrail = program(SHADERS.trail);
  progCopy = program(SHADERS.copy);
  const vbo = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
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

  // 1) fractal -> targets.fractal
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
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

  // 2) blend with previous frame -> fb[cur]
  const prev = targets.fb[1 - targets.cur], out = targets.fb[targets.cur];
  gl.bindFramebuffer(gl.FRAMEBUFFER, out.fbo);
  gl.useProgram(progTrail.p);
  gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, targets.fractal.tex);
  gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, prev.tex);
  gl.uniform1i(progTrail.u.uNew, 0);
  gl.uniform1i(progTrail.u.uPrev, 1);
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

  state = { idx: idx + skip, morph: m, fx, story: story ? story.name : '(none)' };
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
  const url = (kind === 'user' ? 'https://userstories.fractaldream/' : 'stories/') + encodeURIComponent(name) + '.json';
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
  if (settings.mode !== oldMode) genomeCache.clear();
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
    `genome ${state.idx}  morph ${state.morph.toFixed(2)}\n` +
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
