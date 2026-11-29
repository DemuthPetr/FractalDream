// Journey engine: a steady flight through 3D fractal worlds, one level after another.
// Each level is a world (a ray-marched distance estimator: Mandelbox caverns, pseudo-Kleinian caves or a
// kaleidoscopic Menger cathedral) with its own parameters and palette. The camera flies through the open
// space at a speed proportional to the distance to the nearest surface, so the picture flows at a constant
// rate, and it slowly sinks towards the surfaces: the detail it flies through keeps getting finer, a few
// hundred times over a level. At the end of a level it rushes into an opening and the next world opens from
// the middle of the screen (an iris, drawn by the trail pass).
// Levels go through seven depths (Surface .. Source) and start again; deeper levels get more symmetry,
// glow and colour. Everything is a function of the level index and the clock: the camera path is planned
// on the CPU from the level's seed in fixed steps, so every screen flies exactly the same path.
'use strict';

const Journey = (() => {
  const WORLDS = ['box', 'kleinian', 'kifs'];
  const DEPTHS = ['Surface', 'Threshold', 'Caverns', 'Cathedral', 'Lattice', 'Mirror', 'Source'];
  // world weights per depth: box, kleinian, kifs
  const DEPTH_WORLDS = [[0.7, 0.2, 0.1], [0.2, 0.6, 0.2], [0.6, 0.3, 0.1], [0.1, 0.2, 0.7],
                        [0.2, 0.6, 0.2], [0.35, 0.3, 0.35], [0.2, 0.2, 0.6]];
  const PORTAL = 5;        // s: the iris into the next level
  const DT = 0.1;          // s: path planning step
  const SPEED = 0.55;      // forward speed in local scales (distance to the nearest surface) per second

  function mulberry32(a) {
    return () => {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function hsv(h, s, v) {
    const f = (n) => { const k = (n + h * 6) % 6; return v - v * s * Math.max(0, Math.min(k, 4 - k, 1)); };
    return [f(5), f(3), f(1)];
  }
  // rotation Rz * Ry * Rx, column-major (as uniformMatrix3fv expects)
  function rotation(ax, ay, az) {
    const cx = Math.cos(ax), sx = Math.sin(ax), cy = Math.cos(ay), sy = Math.sin(ay), cz = Math.cos(az), sz = Math.sin(az);
    return new Float32Array([
      cz * cy, sz * cy, -sy,
      cz * sy * sx - sz * cx, sz * sy * sx + cz * cx, cy * sx,
      cz * sy * cx + sz * sx, sz * sy * cx - cz * sx, cy * cx,
    ]);
  }

  // ---------- distance estimators (the same formulas as the GLSL below) ----------
  let trap = 0;
  const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);

  // Mandelbox (negative scale: caverns), optionally Julia-like (constant offset), a rotation per iteration.
  // g0 = [scale, minR2, fixedR2, julia], g1 = [c.xyz, fold limit], g2.w = iterations
  function deBox(G, R, x, y, z) {
    const S = G[0], mR2 = G[1], fR2 = G[2], jul = G[3] > 0.5, fl = G[7], n = G[11];
    const ox = jul ? G[4] : x, oy = jul ? G[5] : y, oz = jul ? G[6] : z;
    let dr = 1, t = 1e9;
    for (let i = 0; i < n; i++) {
      x = clamp(x, -fl, fl) * 2 - x; y = clamp(y, -fl, fl) * 2 - y; z = clamp(z, -fl, fl) * 2 - z;
      const r2 = x * x + y * y + z * z;
      const k = r2 < mR2 ? fR2 / mR2 : r2 < fR2 ? fR2 / r2 : 1;
      x *= k; y *= k; z *= k; dr *= k;
      const rx = R[0] * x + R[3] * y + R[6] * z, ry = R[1] * x + R[4] * y + R[7] * z, rz = R[2] * x + R[5] * y + R[8] * z;
      x = rx * S + ox; y = ry * S + oy; z = rz * S + oz;
      dr = dr * Math.abs(S) + 1;
      if (r2 < t) t = r2;
    }
    trap = t;
    return Math.sqrt(x * x + y * y + z * z) / Math.abs(dr);
  }
  // Pseudo-Kleinian (Knighty): an endless cave system. g0 = [box size.xyz, sphere size], g1 = [c.xyz, thickness]
  function deKleinian(G, R, x, y, z) {
    const cx = G[0], cy = G[1], cz = G[2], size = G[3], n = G[11];
    let df = 1, t = 1e9;
    for (let i = 0; i < n; i++) {
      x = 2 * clamp(x, -cx, cx) - x; y = 2 * clamp(y, -cy, cy) - y; z = 2 * clamp(z, -cz, cz) - z;
      const r2 = x * x + y * y + z * z;
      if (r2 < t) t = r2;
      const k = Math.max(size / r2, 1);
      x *= k; y *= k; z *= k; df *= k;
      x += G[4]; y += G[5]; z += G[6];
      const rx = R[0] * x + R[3] * y + R[6] * z, ry = R[1] * x + R[4] * y + R[7] * z, rz = R[2] * x + R[5] * y + R[8] * z;
      x = rx; y = ry; z = rz;
    }
    trap = t;
    const rxy = Math.sqrt(x * x + y * y);
    return Math.max(rxy - G[7], Math.abs(rxy * z) / Math.sqrt(x * x + y * y + z * z)) / df;
  }
  // Kaleidoscopic IFS, Menger-like (folds, sort, rotation, scale). g0 = [scale, offset.xyz]
  function deKifs(G, R, x, y, z) {
    const S = G[0], ox = G[1], oy = G[2], oz = G[3], n = G[11];
    let s = 1, t = 1e9;
    for (let i = 0; i < n; i++) {
      x = Math.abs(x); y = Math.abs(y); z = Math.abs(z);
      let q;
      if (x < y) { q = x; x = y; y = q; }
      if (x < z) { q = x; x = z; z = q; }
      if (y < z) { q = y; y = z; z = q; }
      const rx = R[0] * x + R[3] * y + R[6] * z, ry = R[1] * x + R[4] * y + R[7] * z, rz = R[2] * x + R[5] * y + R[8] * z;
      x = rx * S - ox * (S - 1); y = ry * S - oy * (S - 1); z = rz * S;
      if (z < -0.5 * oz * (S - 1)) z += oz * (S - 1);
      s *= S;
      const r2 = x * x + y * y + z * z;
      if (r2 < t) t = r2;
    }
    trap = t;
    const qx = Math.abs(x) - 1, qy = Math.abs(y) - 1, qz = Math.abs(z) - 1;
    const out = Math.hypot(Math.max(qx, 0), Math.max(qy, 0), Math.max(qz, 0));
    return (Math.min(Math.max(qx, qy, qz), 0) + out) / s;
  }
  const DE = [deBox, deKleinian, deKifs];

  // The roomiest open point inside the world (not the void around it), or null when the world has none worth
  // flying in: no space at all, or only specks of space in solid rock, or specks of rock in empty space.
  function chamber(world, g, R, region, r) {
    const de = DE[world];
    let best = null, solid = 0;
    for (let i = 0; i < 300; i++) {
      const x = (r() * 2 - 1) * region, y = (r() * 2 - 1) * region, z = (r() * 2 - 1) * region;
      const d = de(g, R, x, y, z);
      if (!(d >= 0) || !isFinite(d)) continue;
      if (d < 0.01 * region) solid++;
      if (d > 0.12 * region) continue;
      if (!best || d > best[3]) best = [x, y, z, d];
    }
    if (!best || best[3] < 0.025 * region || solid < 15) return null;
    return best;
  }

  // ---------- levels ----------
  const genomeCache = new Map();
  /** The world of level li (salt: per-screen in independent mode). */
  function genome(li, salt) {
    const key = li + ':' + salt;
    if (genomeCache.has(key)) return genomeCache.get(key);
    const r = mulberry32((Math.imul(li, 0x2545F491) ^ salt ^ 0x3D4A11) >>> 0);
    r(); r();
    const depth = ((li % 7) + 7) % 7, deep = depth / 6;
    const ww = DEPTH_WORLDS[depth];
    let x = r(), world = 0;
    while (world < 2 && (x -= ww[world]) >= 0) world++;
    const g = new Float32Array(32);
    let ang, bound, region, descent, R, start = null;
    // world parameters; rerolled until there is a chamber to fly in (some sets are dust or solid rock)
    for (let attempt = 0; attempt < 6 && !start; attempt++) {
    ang = [0, 0, 0];
    if (world === 0) {
      const julia = r() < 0.3 ? 1 : 0;
      g.set([-(1.45 + r() * 0.8), 0.15 + r() * 0.2, 1.0, julia, (r() - 0.5) * 1.2, (r() - 0.5) * 1.2, (r() - 0.5) * 1.2, 0.9 + r() * 0.2], 0);
      g[11] = 9;
      if (r() < 0.6) ang = [(r() - 0.5) * 0.5, (r() - 0.5) * 0.5, (r() - 0.5) * 0.5];
      bound = 2.2; region = 1.6; descent = 12;   // its detail turns to noise when it gets much finer
    } else if (world === 1) {
      g.set([0.85 + r() * 0.17, 0.85 + r() * 0.17, 0.85 + r() * 0.25, 0.9 + r() * 0.3,
             r() < 0.5 ? 0 : (r() - 0.5) * 0.3, r() < 0.5 ? 0 : (r() - 0.5) * 0.3, 0, 0.88 + r() * 0.08], 0);
      g[11] = 7;
      if (r() < 0.3) ang = [(r() - 0.5) * 0.12, (r() - 0.5) * 0.12, (r() - 0.5) * 0.12];
      bound = 0; region = 0.9; descent = 250;
    } else {
      g.set([2.6 + r() * 0.6, 0.9 + r() * 0.2, 0.9 + r() * 0.2, 0.9 + r() * 0.2], 0);
      g[11] = 7;
      if (r() < 0.75) ang = [(r() - 0.5) * 0.4, (r() - 0.5) * 0.4, (r() - 0.5) * 0.4];
      bound = 1.4; region = 0.9; descent = 300;
    }
    R = rotation(ang[0], ang[1], ang[2]);
    start = chamber(world, g, R, region, mulberry32((r() * 4294967296) >>> 0));
    }
    if (!start) start = [0.1, 0.2, 0.3, 0.05 * region];
    // palette (as the 2D families): type, frequency, phase; three colours
    const type = [0, 0, 1, 1, 3, 4][Math.floor(r() * 6)];   // multicolour types mostly (no dark duotone)
    const h = r(), sp = type === 3 ? 0.5 : (r() < 0.5 ? 1 : -1) * (0.08 + r() * 0.3);
    const c1 = type === 0 ? [r(), r(), r()] : hsv(h, 0.55 + r() * 0.45, 0.8 + r() * 0.2);
    const c2 = hsv((h + sp + 1) % 1, 0.5 + r() * 0.5, 0.7 + r() * 0.3);
    const c3 = hsv((h + 2 * sp + 1.3) % 1, 0.4 + r() * 0.6, 0.6 + r() * 0.4);
    g.set([type, 0.4 + r() * 1.2, r(), 0], 12);
    g.set([...c1, 0.25 + r() * 0.5 + 0.6 * deep], 16);     // w: glow
    g.set([...c2, 25 + r() * 25], 20);                      // w: fog distance in local scales
    g.set([...c3, 0.6 + r() * 0.4], 24);                    // w: light
    const syms = [1, 1, 1, 1, 2, 4, 6];
    const sym = depth >= 5 ? [2, 4, 6, 8][Math.floor(r() * 4)] : r() < 0.15 ? syms[Math.floor(r() * syms.length)] : 1;
    g.set([sym, world, depth, 0], 28);
    const out = { li, g, R, start, world, depth, name: WORLDS[world], depthName: DEPTHS[depth],
                  bound, region, descent, seed: r() * 4294967296 >>> 0, path: null };
    if (genomeCache.size > 8) genomeCache.clear();
    genomeCache.set(key, out);
    return out;
  }

  // ---------- camera path ----------
  // Samples every DT seconds: pos(3) dir(3) up(3) local scale(1). Planned on demand (deterministic).
  const CANDS = (() => {
    const c = [[0, 0, 1]];
    for (const [cone, k] of [[0.3, 8], [0.75, 8]]) {
      for (let i = 0; i < k; i++) {
        const a = (i + (cone > 0.5 ? 0.5 : 0)) / k * Math.PI * 2;
        c.push([Math.sin(cone) * Math.cos(a), Math.sin(cone) * Math.sin(a), Math.cos(cone)]);
      }
    }
    return c;
  })();

  function startPath(L) {
    const r = mulberry32(L.seed), best = L.start;
    const P = { n: 0, cap: 0, s: new Float64Array(0), r,
                p: best.slice(0, 3), dir: [0, 0, 1], up: [0, 1, 0], wph: [r() * 6.3, r() * 6.3, r() * 6.3] };
    // initial direction: the most open of a few random ones
    let bf = -1;
    for (let i = 0; i < 24; i++) {
      const v = norm([r() * 2 - 1, r() * 2 - 1, r() * 2 - 1]);
      const f = free(L, P.p, v, best[3]);
      if (f > bf) { bf = f; P.dir = v; }
    }
    P.up = norm(cross(P.dir, cross([0.3, 1, 0.1], P.dir)));
    return P;
  }
  const norm = (v) => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

  // how far the camera can see along v before getting close to a surface (in world units, capped)
  function free(L, p, v, d) {
    const de = DE[L.world], cap = 30 * d;
    let t = 0;
    for (let i = 0; i < 24; i++) {
      const e = de(L.g, L.R, p[0] + v[0] * t, p[1] + v[1] * t, p[2] + v[2] * t);
      if (e < 0.3 * d) return t;
      t += e * 0.9;
      if (t > cap) return cap;
    }
    return t;
  }

  function step(L, P, levelLen) {
    const de = DE[L.world], G = L.g, R = L.R, p = P.p;
    const time = P.n * DT;
    const d = Math.min(Math.max(1e-7, de(G, R, p[0], p[1], p[2])), L.bound ? 0.1 * L.bound : 1e9);
    // record
    if (P.n >= P.cap) {
      const s = new Float64Array(Math.max(512, P.cap * 2) * 10);
      s.set(P.s); P.s = s; P.cap = s.length / 10;
    }
    P.s.set([p[0], p[1], p[2], P.dir[0], P.dir[1], P.dir[2], P.up[0], P.up[1], P.up[2], d], P.n * 10);
    P.n++;
    // steer: the most open direction near the current one, with a slowly wandering preference
    const right = norm(cross(P.up, P.dir)), up = cross(P.dir, right);
    const w = norm([Math.sin(time * 0.071 + P.wph[0]), Math.sin(time * 0.053 + P.wph[1]), Math.sin(time * 0.062 + P.wph[2])]);
    const pl = Math.hypot(p[0], p[1], p[2]);
    let best = P.dir, bs = -1e9;
    for (const c of CANDS) {
      const v = [right[0] * c[0] + up[0] * c[1] + P.dir[0] * c[2],
                 right[1] * c[0] + up[1] * c[1] + P.dir[1] * c[2],
                 right[2] * c[0] + up[2] * c[1] + P.dir[2] * c[2]];
      const f = free(L, p, v, d);
      let sc = Math.min(1, f / (12 * d)) + 0.5 * dot(v, P.dir) + 0.25 * dot(v, w);
      if (f >= 30 * d - 1e-9) sc -= 0.35;                                  // open void: likely leaving the world
      // bounded worlds: out in the open (a large local scale) the way back in is towards the middle
      if (L.bound) sc -= 1.5 * Math.max(0, Math.min(1, (d - 0.04 * L.bound) / (0.04 * L.bound))) * dot(v, [p[0] / (pl || 1), p[1] / (pl || 1), p[2] / (pl || 1)]);
      if (L.bound && pl > 0.7 * L.bound) sc -= 3 * Math.min(1, (pl - 0.7 * L.bound) / (0.3 * L.bound)) * dot(v, [p[0] / pl, p[1] / pl, p[2] / pl]);
      if (sc > bs) { bs = sc; best = v; }
    }
    // smooth twice (the chosen way, then the heading), so turns ease in and out like a glide
    const a = Math.min(1, 0.8 * DT), b = Math.min(1, 0.6 * DT);
    if (!P.aim) P.aim = P.dir.slice();
    P.aim = norm([P.aim[0] + (best[0] - P.aim[0]) * a, P.aim[1] + (best[1] - P.aim[1]) * a, P.aim[2] + (best[2] - P.aim[2]) * a]);
    P.dir = norm([P.dir[0] + (P.aim[0] - P.dir[0]) * b, P.dir[1] + (P.aim[1] - P.dir[1]) * b, P.dir[2] + (P.aim[2] - P.dir[2]) * b]);
    // parallel transport of up (no flips), then a gentle bank towards the turn
    let u = P.up, k = dot(u, P.dir);
    u = norm([u[0] - P.dir[0] * k, u[1] - P.dir[1] * k, u[2] - P.dir[2] * k]);
    P.up = u;
    // move: steady flow, a rush into the opening at the end of the level
    const rush = 1 + 3 * Math.max(0, Math.min(1, (time - (levelLen - 2)) / (PORTAL + 2)));
    // the scale the camera should be at by now: shrinks `descent` times over the level; sinking towards the
    // nearest surface closes the gap (steering keeps finding open ways at the new scale)
    if (P.d0 == null) P.d0 = d;
    const target = P.d0 * Math.pow(L.descent, -Math.min(time, levelLen) / levelLen);
    const sink = rush > 1 ? 0 : 0.35 * Math.max(-1, Math.min(1, Math.log(d / target)));   // < 0: rise
    let mv = SPEED * d * DT * rush;
    p[0] += P.dir[0] * mv; p[1] += P.dir[1] * mv; p[2] += P.dir[2] * mv;
    // sink towards the nearest surface (gradient of the distance), so the scale keeps shrinking
    const e = d * 0.05;
    const gx = de(G, R, p[0] + e, p[1], p[2]) - de(G, R, p[0] - e, p[1], p[2]);
    const gy = de(G, R, p[0], p[1] + e, p[2]) - de(G, R, p[0], p[1] - e, p[2]);
    const gz = de(G, R, p[0], p[1], p[2] + e) - de(G, R, p[0], p[1], p[2] - e);
    const gl = Math.hypot(gx, gy, gz);
    if (gl > 0 && sink !== 0) {
      mv = sink * DT * d;
      p[0] -= gx / gl * mv; p[1] -= gy / gl * mv; p[2] -= gz / gl * mv;
    }
  }

  const catmull = (a, b, c, d, t) => 0.5 * (2 * b + (c - a) * t + (2 * a - 5 * b + 4 * c - d) * t * t + (3 * b - a - 3 * c + d) * t * t * t);

  /** Camera of level L at level time `time` (s): {pos, dir, up, d}. Plans the path up to there. */
  function camera(L, time, levelLen) {
    if (!L.path || L.path.len !== levelLen) { L.path = startPath(L); L.path.len = levelLen; }
    const P = L.path;
    const want = Math.min(Math.ceil(Math.max(0, time) / DT) + 3, Math.ceil((levelLen + PORTAL) / DT) + 4);
    while (P.n < want) step(L, P, levelLen);
    const x = Math.max(0, time) / DT, i = Math.min(Math.floor(x), P.n - 3), f = x - i;
    const S = P.s, at = (j, k) => S[Math.max(0, Math.min(P.n - 1, j)) * 10 + k];
    const pos = [0, 1, 2].map((k) => catmull(at(i - 1, k), at(i, k), at(i + 1, k), at(i + 2, k), f));
    const dir = norm([0, 1, 2].map((k) => at(i, 3 + k) + (at(i + 1, 3 + k) - at(i, 3 + k)) * f));
    const up = norm([0, 1, 2].map((k) => at(i, 6 + k) + (at(i + 1, 6 + k) - at(i, 6 + k)) * f));
    const d = Math.exp(Math.log(at(i, 9)) + (Math.log(at(i + 1, 9)) - Math.log(at(i, 9))) * f);
    return { pos, dir, up, d };
  }

  // ---------- shader ----------
  // One source, compiled per world (WORLD define). Uniforms: the level genome uG (as above), uRot, the camera,
  // and the same story fx and finishing as the 2D families.
  const shader = (world) => `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 fragColor;
#define WORLD ${world}

uniform vec4 uViewRect;
uniform float uAspect;
uniform float uTime;
uniform vec4 uG[8];
uniform mat3 uRot;
uniform vec3 uCamPos, uCamFwd, uCamUp;
uniform float uCamD;      // distance to the nearest surface at the camera: the local scale
uniform float uPix;       // ray angle of one field pixel (hit threshold)
uniform vec4 uFxA, uFxB, uFxC, uFxD;
uniform float uBright;

const float PI = 3.14159265359;
mat2 rot(float a) { float c = cos(a), s = sin(a); return mat2(c, -s, s, c); }
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
vec2 kaleido(vec2 p, float n) {
  if (n < 1.5) return p;
  if (n < 2.5) return vec2(abs(p.x), p.y);   // a mirror
  float s = 2.0 * PI / n;
  float a = mod(atan(p.y, p.x), s);
  a = abs(a - 0.5 * s);
  return length(p) * vec2(cos(a), sin(a));
}
${COLOR_GLSL}
${PAL_GLSL}

float trap;
vec3 trap3;   // nearest approach to the three coordinate planes (surface patterns)
#if WORLD == 0
float de(vec3 p) {
  vec4 a = uG[0], b = uG[1];
  vec3 z = p, c = a.w > 0.5 ? b.xyz : p;
  float dr = 1.0, t = 1e9;
  vec3 t3 = vec3(1e9);
  int n = int(uG[2].w);
  for (int i = 0; i < 16; i++) {
    if (i >= n) break;
    z = clamp(z, -b.w, b.w) * 2.0 - z;
    float r2 = dot(z, z);
    float k = r2 < a.y ? a.z / a.y : r2 < a.z ? a.z / r2 : 1.0;
    z *= k; dr *= k;
    z = (uRot * z) * a.x + c;
    dr = dr * abs(a.x) + 1.0;
    t = min(t, r2);
    t3 = min(t3, abs(z));
  }
  trap = t; trap3 = t3;
  return length(z) / abs(dr);
}
#elif WORLD == 1
float de(vec3 p) {
  vec3 cs = uG[0].xyz;
  float df = 1.0, t = 1e9;
  vec3 t3 = vec3(1e9);
  int n = int(uG[2].w);
  for (int i = 0; i < 16; i++) {
    if (i >= n) break;
    p = 2.0 * clamp(p, -cs, cs) - p;
    float r2 = dot(p, p);
    t = min(t, r2);
    t3 = min(t3, abs(p));
    float k = max(uG[0].w / r2, 1.0);
    p *= k; df *= k;
    p = uRot * (p + uG[1].xyz);
  }
  trap = t; trap3 = t3;
  float rxy = length(p.xy);
  return max(rxy - uG[1].w, abs(rxy * p.z) / length(p)) / df;
}
#else
float de(vec3 p) {
  float S = uG[0].x, s = 1.0, t = 1e9;
  vec3 t3 = vec3(1e9);
  vec3 off = uG[0].yzw;
  int n = int(uG[2].w);
  for (int i = 0; i < 12; i++) {
    if (i >= n) break;
    p = abs(p);
    if (p.x < p.y) p.xy = p.yx;
    if (p.x < p.z) p.xz = p.zx;
    if (p.y < p.z) p.yz = p.zy;
    p = uRot * p;
    p = vec3(p.x * S - off.x * (S - 1.0), p.y * S - off.y * (S - 1.0), p.z * S);
    if (p.z < -0.5 * off.z * (S - 1.0)) p.z += off.z * (S - 1.0);
    s *= S;
    t = min(t, dot(p, p));
    t3 = min(t3, abs(p));
  }
  trap = t; trap3 = t3;
  vec3 q = abs(p) - 1.0;
  return (min(max(q.x, max(q.y, q.z)), 0.0) + length(max(q, 0.0))) / s;
}
#endif

void main() {
  vec2 uv = uViewRect.xy + vUv * uViewRect.zw;
  vec2 p = (uv - 0.5) * vec2(uAspect, 1.0) * 2.0;

  // story coordinate chain (gentler than in 2D: this is a view, not a pattern)
  p = rot(uFxC.y) * p;
  float r = length(p);
  p *= 1.0 + uFxA.z * 0.08 * sin(uTime * 0.9 - r * 2.2);
  p += uFxA.w * 0.06 * vec2(sin(p.y * 2.1 + uTime * 0.31), cos(p.x * 1.7 - uTime * 0.27));
  if (uFxB.y > 0.0) {
    float rr = length(p) + 1e-4;
    p = rot(uFxB.y * 0.8 * log(rr) - uFxB.y * uTime * 0.15) * p;
  }
  if (uFxB.z > 0.0) p = mix(p, sin(p * PI * 0.6) * 1.2, uFxB.z * 0.3);
  float sym = uFxB.w > 0.5 && uFxD.z > 0.5 ? uFxD.z : uG[7].x;
  p = kaleido(p, sym);

  // camera: cylindrical across the field (wide spans stay undistorted), perspective vertically
  float f = 1.35 * exp(0.1 * sin(uFxC.x));
  vec3 fwd = uCamFwd, right = normalize(cross(uCamUp, fwd)), up = cross(fwd, right);
  float th = p.x / f;
  vec3 rd = normalize(cos(th) * fwd + sin(th) * right + (p.y / f) * up);

  float D = uCamD, fogD = D * uG[5].w;
  float t = 0.0, d = 0.0, steps = 0.0, glow = 0.0;
  bool hit = false, gone = false;
  for (int i = 0; i < 72; i++) {
    d = de(uCamPos + rd * t);
    float eps = max(t * uPix * 1.5, D * 2e-3);
    if (d < eps) { hit = true; break; }
    glow += exp(-d / (eps * 6.0));
    t += d * 0.95;
    steps += 1.0;
    if (t > fogD * 2.6) { gone = true; break; }   // fog has covered 93 % there
  }
  hit = hit || !gone;   // out of steps: grazing a surface, shade it rather than show the sky through it
  float tr = trap;
  vec3 t3 = log(trap3 + 1e-4);
  vec3 pos = uCamPos + rd * t;

  // colour from the orbit traps: the distance trap picks the hue, the plane traps lay bands over it
  float ct = 0.3 * log(tr + 1e-6) + 0.12 * t3.x + 0.08 * log(t / D + 1.0) + uFxC.z;
  vec3 base = pal(ct, uG[3], uG[4].rgb, uG[5].rgb, uG[6].rgb);
  vec3 alt = pal(ct + 0.5, uG[3], uG[4].rgb, uG[5].rgb, uG[6].rgb);
  float band = smoothstep(0.3, 0.7, fract(t3.y * 0.3 + t3.z * 0.15));
  base = mix(base, pal(ct + 0.33 + 0.1 * t3.z, uG[3], uG[4].rgb, uG[5].rgb, uG[6].rgb), band * 0.7);
  vec3 fogCol = pal(uFxC.z + 0.25, uG[3], uG[4].rgb, uG[5].rgb, uG[6].rgb) * 0.06;
  // backdrop for rays that leave the world: a faint nebula and stars
  vec2 sph = vec2(atan(rd.z, rd.x), asin(clamp(rd.y, -1.0, 1.0)));
  float neb = 0.5 + 0.5 * sin(dot(rd, vec3(3.1, 2.3, 1.7)) + 1.5 * sin(dot(rd, vec3(-1.3, 4.1, 2.2)) + uTime * 0.01));
  vec3 col = fogCol * (1.0 + 3.0 * neb * neb) + alt * 0.03 * neb;
  vec2 sc = sph * 90.0, cell = floor(sc);
  float hs = hash(cell);
  col += vec3(smoothstep(0.985, 1.0, hs) * max(0.0, 1.0 - 2.5 * length(fract(sc) - 0.5)) * 1.5);
  vec3 bg = col;
  if (hit) {
    float e = max(t * uPix * 1.5, D * 2e-3);
    vec2 k = vec2(1.0, -1.0);
    vec3 n = normalize(k.xyy * de(pos + k.xyy * e) + k.yyx * de(pos + k.yyx * e) +
                       k.yxy * de(pos + k.yxy * e) + k.xxx * de(pos + k.xxx * e));
    // occlusion: one sample along the normal, and the march's step count (crevices take many steps)
    float h1 = t * 0.05 + D * 0.1;
    float ao = clamp(de(pos + n * h1) / h1, 0.0, 1.0) * (1.0 - 0.6 * steps / 72.0);
    vec3 l = normalize(-rd + up * 0.35 + right * 0.2);   // a lamp just above the camera
    float diff = max(dot(n, l), 0.0);
    float spec = pow(max(dot(reflect(rd, n), l), 0.0), 20.0);
    float rim = pow(1.0 - max(dot(n, -rd), 0.0), 3.0);
    col = base * (0.3 + uG[6].w * diff) * (0.45 + 0.55 * ao) + spec * 0.6 * mix(vec3(1.0), alt, 0.5) + rim * alt * 0.5;
    col *= 2.2;
  }
  // depth fog, then the glow of near misses (edges, filaments)
  col = hit ? mix(fogCol, col, exp(-t / fogD)) : bg;
  col += alt * glow * 0.012 * uG[4].w;

  col = finishColor(col * uFxA.x * uBright, uFxA.y);
  col += (hash(vUv * 1000.0 + fract(uTime)) - 0.5) * uFxD.y * 0.25;
  col += vec3(uFxC.w);
  col *= 1.0 - uFxD.x;
  vec2 v = (uv - 0.5) * vec2(uAspect, 1.0);
  col *= 1.0 - uFxD.w * smoothstep(0.35, 1.2, length(v) / max(uAspect, 1.0) * 1.6);
  fragColor = vec4(col, 1.0);
}`;

  return { WORLDS, DEPTHS, PORTAL, genome, camera, shader, focal: 1.35 };
})();
