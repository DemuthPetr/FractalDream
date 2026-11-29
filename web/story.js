// Story engine: looping "trip arcs" that drive visual effects.
// A story is { name, description, phases: [{ name, duration, ramp?, fx: {...} }] }.
// Every value is a pure function of story time, so all screens stay in sync.
'use strict';

const Story = (() => {
  const DEFAULTS = {
    intensity: 1.0,   // overall brightness multiplier
    saturation: 1.0,
    breathing: 0.0,   // radial pulsing
    drift: 0.15,      // flowing domain warp
    tunnel: 0.0,      // log-polar rings (form constant)
    spiral: 0.0,      // spiral twist (form constant)
    lattice: 0.0,     // periodic grid (form constant)
    symMix: 0.0,      // 0 = genome symmetry, 1 = forced `sym`
    sym: 0,           // forced kaleidoscope order (0 = genome's own)
    flash: 0.0,
    fade: 0.0,        // 1 = black
    noise: 0.0,       // film grain
    chroma: 0.0,      // RGB split of the new frame around the field centre
    trail: -1,        // -1 = use the setting
    flames: -1,       // share of genomes drawn as fractal flames (-1 = use the setting)
    zoomSpeed: 0.05,  // rate keys: integrated over time
    rotSpeed: 0.02,
    hueSpeed: 0.01,
    morphRate: 1.0,   // multiplies genome progression speed
    fly: -1,          // layered flight: 0..1 (-1 = use the setting)
    flySpeed: 0.25,   // rate key: flight speed in log-scale units/s (0.25 = size doubles every ~2.8 s)
    steer: 0.3,       // how far the flight's vanishing point wanders (banking)
    surge: 0.0,       // quick rushes forward and recoils
    video: -1,        // video mix 0..1 when a video is set (-1 = use the setting)
    melt: 0.0,        // flowing, dripping warp of the whole image (fractals and video)
    journey: -1,      // 3D journey 0..1 (-1 = the engine setting); crossfades with the 2D engines
  };
  const RATE_KEYS = ['zoomSpeed', 'rotSpeed', 'hueSpeed', 'morphRate', 'flySpeed'];
  const KEYS = Object.keys(DEFAULTS);

  const smooth = (x) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));

  function compile(story) {
    const phases = (story.phases || []).filter((p) => p.duration > 0).map((p) => ({
      name: p.name || '',
      duration: +p.duration,
      ramp: p.ramp != null ? +p.ramp : Math.min(p.duration / 2, 30),
      fx: Object.assign({}, DEFAULTS, p.fx || {}),
    }));
    if (!phases.length) phases.push({ name: 'default', duration: 60, ramp: 0, fx: Object.assign({}, DEFAULTS) });
    let t = 0;
    for (const p of phases) { p.start = t; t += p.duration; }
    const c = { name: story.name || '', description: story.description || '', phases, length: t, tables: {} };

    // 1-second lookup tables of the integral of each rate key over one loop.
    const n = Math.ceil(t);
    for (const k of RATE_KEYS) {
      const tab = new Float64Array(n + 1);
      for (let i = 0; i < n; i++) {
        const mid = Math.min(i + 0.5, t - 1e-6);
        tab[i + 1] = tab[i] + rawValue(c, mid, k) * Math.min(1, t - i);
      }
      c.tables[k] = tab;
    }
    return c;
  }

  function phaseAt(c, t) {
    const ps = c.phases;
    for (let i = ps.length - 1; i >= 0; i--) if (t >= ps[i].start) return i;
    return 0;
  }

  // Value of key at loop time t (0 <= t < length): ramp from the previous phase (cyclic).
  function rawValue(c, t, key) {
    const i = phaseAt(c, t);
    const cur = c.phases[i], prev = c.phases[(i - 1 + c.phases.length) % c.phases.length];
    const k = cur.ramp > 0 ? smooth((t - cur.start) / cur.ramp) : 1;
    return prev.fx[key] + (cur.fx[key] - prev.fx[key]) * k;
  }

  function wrap(c, t) { return ((t % c.length) + c.length) % c.length; }

  /** All fx values at story time t (seconds, any value; the story loops). */
  function evaluate(c, t) {
    const lt = wrap(c, t), out = {};
    for (const k of KEYS) out[k] = rawValue(c, lt, k);
    // Discrete key: snap the forced symmetry to whichever phase dominates.
    out.sym = Math.round(out.sym);
    const i = phaseAt(c, lt);
    out.phase = c.phases[i].name;
    out.phaseIndex = i;
    return out;
  }

  /** Integral of a rate key from story time 0 to t. */
  function integral(c, t, key) {
    const tab = c.tables[key], L = c.length;
    const loops = Math.floor(t / L), lt = t - loops * L;
    const total = tab[tab.length - 1];
    const i = Math.min(Math.floor(lt), tab.length - 2);
    const f = lt - i;
    return loops * total + tab[i] + (tab[i + 1] - tab[i]) * Math.min(1, f / Math.min(1, L - i));
  }

  /** Effects when no story is selected: defaults, rates integrated from absolute time. */
  function idle(nowSec) {
    const out = Object.assign({}, DEFAULTS, { phase: '', phaseIndex: -1 });
    return out;
  }

  return { DEFAULTS, RATE_KEYS, compile, evaluate, integral, idle };
})();
