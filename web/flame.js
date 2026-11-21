// Fractal flame engine: an IFS chaos game on the GPU, in the style of Apophysis / Electric Sheep.
// Points live in a transform-feedback buffer and are iterated a few steps per frame; every frame
// they are splatted additively into a float buffer that decays, and a tone-map pass turns the
// log density into colour. Genomes are a pure function of their index, so screens stay in sync
// (the chaos game itself is random, but its density converges to the same image).
'use strict';

const Flame = (() => {
  const VARS = ['linear', 'sinusoidal', 'spherical', 'swirl', 'horseshoe', 'polar', 'handkerchief', 'heart',
    'disc', 'spiral', 'hyperbolic', 'diamond', 'julia', 'bubble', 'eyefish', 'cylinder', 'tangent', 'cross',
    'fisheye', 'exponential'];
  const NV = VARS.length;          // 20 -> 5 vec4
  const NT = 5;                    // 4 transforms + final
  const TV = 7;                    // vec4 per transform: [a b d e] [c f prob colour] [5 x var weights]
  const GLEN = NT * TV * 4 + 12;   // + 3 vec4 meta: [sym mirror finalOn _] [hue spread contrast _] [scale rot cx cy]
  const META = NT * TV * 4;

  // Variations that look good as the main one, with relative odds.
  const MAIN = { sinusoidal: 3, spherical: 4, swirl: 4, horseshoe: 2, polar: 2, handkerchief: 2, heart: 1, disc: 3,
    spiral: 3, hyperbolic: 2, diamond: 1, julia: 5, bubble: 3, eyefish: 2, cylinder: 1, fisheye: 1, exponential: 2, linear: 2 };
  const FINAL = ['spherical', 'julia', 'eyefish', 'bubble', 'swirl', 'polar', 'disc', 'fisheye'];
  const SYMS = [1, 1, 1, 2, 2, 3, 4, 5, 6, 8];

  // ---------- CPU copy of the variations (for framing and sanity checks) ----------
  function variation(k, x, y, rnd) {
    const r2 = x * x + y * y + 1e-9, r = Math.sqrt(r2), th = Math.atan2(x, y), ph = Math.atan2(y, x);
    switch (k) {
      case 0: return [x, y];
      case 1: return [Math.sin(x), Math.sin(y)];
      case 2: return [x / r2, y / r2];
      case 3: { const s = Math.sin(r2), c = Math.cos(r2); return [x * s - y * c, x * c + y * s]; }
      case 4: return [(x - y) * (x + y) / r, 2 * x * y / r];
      case 5: return [th / Math.PI, r - 1];
      case 6: return [r * Math.sin(th + r), r * Math.cos(th - r)];
      case 7: return [r * Math.sin(th * r), -r * Math.cos(th * r)];
      case 8: { const a = th / Math.PI; return [a * Math.sin(Math.PI * r), a * Math.cos(Math.PI * r)]; }
      case 9: return [(Math.cos(th) + Math.sin(r)) / r, (Math.sin(th) - Math.cos(r)) / r];
      case 10: return [Math.sin(th) / r, r * Math.cos(th)];
      case 11: return [Math.sin(th) * Math.cos(r), Math.cos(th) * Math.sin(r)];
      case 12: { const a = ph / 2 + (rnd() < 0.5 ? 0 : Math.PI), s = Math.sqrt(r); return [s * Math.cos(a), s * Math.sin(a)]; }
      case 13: { const f = 4 / (r2 + 4); return [x * f, y * f]; }
      case 14: { const f = 2 / (r + 1); return [x * f, y * f]; }
      case 15: return [Math.sin(x), y];
      case 16: { const cy = Math.cos(y); return [Math.sin(x) / (Math.abs(cy) < 1e-3 ? 1e-3 : cy), Math.tan(y)]; }
      case 17: { const d = Math.abs(x * x - y * y) + 1e-3; return [x / d, y / d]; }
      case 18: { const f = 2 / (r + 1); return [y * f, x * f]; }
      case 19: { const e = Math.exp(x - 1); return [e * Math.cos(Math.PI * y), e * Math.sin(Math.PI * y)]; }
    }
    return [x, y];
  }

  function applyXform(g, t, x, y, rnd) {
    const o = t * TV * 4;
    const ax = g[o] * x + g[o + 1] * y + g[o + 4], ay = g[o + 2] * x + g[o + 3] * y + g[o + 5];
    let ox = 0, oy = 0;
    for (let k = 0; k < NV; k++) {
      const w = g[o + 8 + k];
      if (w) { const v = variation(k, ax, ay, rnd); ox += w * v[0]; oy += w * v[1]; }
    }
    return [ox, oy];
  }

  // Runs the chaos game on the CPU. Returns sorted x/y samples of plotted points (after the final xform).
  function sample(g, n, rnd) {
    const cum = [];
    let tot = 0;
    for (let t = 0; t < NT - 1; t++) { tot += g[t * TV * 4 + 6]; cum.push(tot); }
    const sym = g[META], mirror = g[META + 1] > 0.5, finalOn = g[META + 2] > 0.5;
    const symShare = sym > 1 ? (sym - 1) / (sym - 1 + 2) : 0;
    let x = rnd() * 2 - 1, y = rnd() * 2 - 1;
    const xs = [], ys = [];
    for (let i = 0; i < n + 20; i++) {
      if (rnd() < symShare) {
        const a = 2 * Math.PI * Math.floor(1 + rnd() * (sym - 1)) / sym, c = Math.cos(a), s = Math.sin(a);
        [x, y] = [c * x - s * y, s * x + c * y];
        if (mirror && rnd() < 0.5) x = -x;
      } else {
        const p = rnd() * tot;
        let t = 0;
        while (t < NT - 2 && p > cum[t]) t++;
        [x, y] = applyXform(g, t, x, y, rnd);
      }
      if (!(Math.abs(x) < 1e4 && Math.abs(y) < 1e4)) { x = rnd() * 2 - 1; y = rnd() * 2 - 1; continue; }
      if (i < 20) continue;
      let px = x, py = y;
      if (finalOn) [px, py] = applyXform(g, NT - 1, x, y, rnd);
      if (Math.abs(px) < 1e4 && Math.abs(py) < 1e4) { xs.push(px); ys.push(py); }
    }
    xs.sort((a, b) => a - b); ys.sort((a, b) => a - b);
    return { xs, ys };
  }

  // A genome without a final transform still carries an identity one, so morphing to/from a
  // genome that has one interpolates from "no change" instead of from a zero matrix.
  function setIdentityFinal(g) {
    const o = (NT - 1) * TV * 4;
    g[o] = 1; g[o + 3] = 1; g[o + 8] = 1;
  }

  function pickMain(r) {
    const names = Object.keys(MAIN), tot = names.reduce((s, k) => s + MAIN[k], 0);
    let p = r() * tot;
    for (const k of names) { p -= MAIN[k]; if (p <= 0) return VARS.indexOf(k); }
    return 0;
  }

  function randomGenome(r) {
    const g = new Float32Array(GLEN);
    setIdentityFinal(g);
    const nt = 2 + Math.floor(r() * 3);
    for (let t = 0; t < nt; t++) {
      const o = t * TV * 4;
      const ang = r() * Math.PI * 2, sc = 0.35 + r() * 0.6, sx = sc * (0.75 + r() * 0.5), sh = (r() - 0.5) * 0.5;
      g[o] = sx * Math.cos(ang); g[o + 1] = -sc * Math.sin(ang) + sh;
      g[o + 2] = sx * Math.sin(ang); g[o + 3] = sc * Math.cos(ang);
      g[o + 4] = (r() - 0.5) * 2; g[o + 5] = (r() - 0.5) * 2;
      g[o + 6] = 0.25 + r(); g[o + 7] = r();
      const main = pickMain(r);
      g[o + 8 + main] = 1;
      if (r() < 0.55) {
        const second = pickMain(r);
        const w = 0.15 + r() * 0.5;
        g[o + 8 + main] = 1 - w; g[o + 8 + second] += w;
      }
    }
    // final transform
    if (r() < 0.4) {
      const o = (NT - 1) * TV * 4, sc = 0.8 + r() * 0.5, ang = r() * Math.PI * 2;
      g[o] = sc * Math.cos(ang); g[o + 1] = -sc * Math.sin(ang); g[o + 2] = sc * Math.sin(ang); g[o + 3] = sc * Math.cos(ang);
      g[o + 4] = (r() - 0.5) * 0.4; g[o + 5] = (r() - 0.5) * 0.4;
      const v = VARS.indexOf(FINAL[Math.floor(r() * FINAL.length)]), w = 0.5 + r() * 0.5;
      g[o + 8] = 0;
      g[o + 8 + v] = w; g[o + 8] += 1 - w;
      g[META + 2] = 1;
    }
    g[META] = SYMS[Math.floor(r() * SYMS.length)];
    g[META + 1] = r() < 0.3 ? 1 : 0;
    g[META + 4] = r(); g[META + 5] = 0.2 + r() * 0.7; g[META + 6] = 0.85 + r() * 0.3;
    return g;
  }

  // Frame the attractor: centre on the median, fit the 4..96 % range into the view. Rejects
  // degenerate genomes (collapsed to a point/line, or exploding).
  function frameGenome(g, r) {
    const { xs, ys } = sample(g, 3000, r);
    if (xs.length < 2000) return false;
    const q = (a, f) => a[Math.min(a.length - 1, Math.floor(a.length * f))];
    const w = q(xs, 0.96) - q(xs, 0.04), h = q(ys, 0.96) - q(ys, 0.04);
    if (!(w > 0.05 && h > 0.05) || w / h > 12 || h / w > 12) return false;
    g[META + 8] = 2.6 / Math.max(w / 1.6, h);                 // fill the view; filaments may run off the edges
    g[META + 9] = 0;
    g[META + 10] = q(xs, 0.5); g[META + 11] = q(ys, 0.5);
    return true;
  }

  function genome(seed) {
    const r = mulberry32(seed >>> 0);
    r(); r();
    let g;
    for (let tries = 0; tries < 12; tries++) {
      g = randomGenome(r);
      if (frameGenome(g, r)) return g;
    }
    // Fallback: a plain, always-fine sierpinski-like swirl.
    g = new Float32Array(GLEN);
    setIdentityFinal(g);
    for (let t = 0; t < 3; t++) {
      const o = t * TV * 4, a = t * 2.094;
      g[o] = 0.5; g[o + 3] = 0.5; g[o + 4] = Math.cos(a) * 0.5; g[o + 5] = Math.sin(a) * 0.5;
      g[o + 6] = 1; g[o + 7] = t / 3; g[o + 8 + 3] = 0.3; g[o + 8] = 0.7;
    }
    g[META] = 1; g[META + 4] = r(); g[META + 5] = 0.5; g[META + 6] = 1; g[META + 8] = 1.6;
    return g;
  }

  return { VARS, NT, TV, GLEN, META, genome, sample, variation };
})();
