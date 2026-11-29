// Trip simulator: generates a story for a substance, dose and length, with a new random arc for every
// start (seeded by storyStart, so every screen generates the same trip). Story id:
//   trip:<substance>:<dose 1-4>:<minutes>
// Profiles are written from the Effect Index vocabulary and trip reports (which effects dominate for
// each substance, how fast it comes on, how it ends); they are visual impressions, not pharmacology.
'use strict';

const Trip = (() => {
  // Effect weights at a full peak (0..1): geometry (form constants, symmetry, lattice), drift (breathing,
  // melting surfaces), colour (saturation, hue cycling, RGB split), tracers (trails), motion (zoom, spin,
  // flight), events (flashes), dark (chance of a dark turn). Timing shares of the whole length:
  // onset, come-up, peak, comedown (the rest is afterglow). Real durations in minutes.
  const SUBSTANCES = {
    lsd: {
      name: 'LSD', real: 600, minutes: 60,
      fx: { geometry: 0.8, drift: 0.7, melt: 0.45, colour: 0.85, tracers: 0.85, motion: 0.45, fly: 0.35, events: 0.15, dark: 0.15 },
      timing: [0.1, 0.14, 0.4, 0.26],
      syms: [4, 6, 6, 8], themes: ['textures', 'geometry', 'tracers', 'colour', 'breathing', 'lattice', 'flight'],
      about: 'Long and clear: breathing, drifting surfaces, symmetrical textures, strong tracers and bright colour, in waves.',
    },
    mushrooms: {
      name: 'Psilocybin mushrooms', real: 330, minutes: 60,
      fx: { geometry: 0.5, drift: 0.9, melt: 0.85, colour: 0.7, tracers: 0.6, motion: 0.3, fly: 0.25, events: 0.1, dark: 0.3 },
      timing: [0.09, 0.15, 0.36, 0.3],
      syms: [3, 5, 6], themes: ['melting', 'breathing', 'organic', 'tunnel', 'colour', 'dark'],
      about: 'Organic and earthy: melting, breathing surfaces, swirling tunnels, deep waves and introspective dips.',
    },
    dmt: {
      name: 'DMT', real: 15, minutes: 15,
      fx: { geometry: 1.0, drift: 0.3, melt: 0.2, colour: 1.0, tracers: 0.9, motion: 0.9, fly: 0.9, events: 0.45, dark: 0.1 },
      timing: [0.03, 0.07, 0.42, 0.28],
      syms: [8, 12, 12], themes: ['chrysanthemum', 'hyperspace', 'tunnel', 'flight', 'geometry', 'lattice'],
      about: 'Seconds to come on: a chrysanthemum, then hyperspace, dense geometry, tunnels and rushes, a quick return.',
    },
    mescaline: {
      name: 'Mescaline', real: 720, minutes: 90,
      fx: { geometry: 0.75, drift: 0.5, melt: 0.3, colour: 1.0, tracers: 0.5, motion: 0.25, fly: 0.2, events: 0.1, dark: 0.1 },
      timing: [0.16, 0.14, 0.42, 0.2],
      syms: [4, 6, 8], themes: ['colour', 'lattice', 'geometry', 'textures', 'breathing'],
      about: 'Slow and very colourful: vivid saturated colour, lattices and form constants, a long gentle plateau.',
    },
  };
  const DOSES = [null, { name: 'light', k: 0.45 }, { name: 'common', k: 0.7 }, { name: 'strong', k: 0.9 }, { name: 'heroic', k: 1.1 }];

  function mulberry32(a) {
    return () => {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function parse(id) {
    const m = /^trip:([a-z]+):(\d):(\d+)$/.exec(id || '');
    if (!m || !SUBSTANCES[m[1]]) return null;
    return { substance: m[1], dose: Math.min(4, Math.max(1, +m[2])), minutes: Math.min(1440, Math.max(3, +m[3])) };
  }

  function label(id) {
    const p = parse(id);
    return p ? `${SUBSTANCES[p.substance].name}, ${DOSES[p.dose].name}, ${p.minutes} min` : '';
  }

  // Effects for a level L (0 = sober .. ~1.1) of a substance, with one theme emphasised.
  function effects(S, L, theme, r, sym, extra = {}) {
    const w = S.fx, is = (t) => (theme === t ? 1 : 0);
    const geom = w.geometry * (0.55 + 0.45 * (is('geometry') + is('lattice') + is('chrysanthemum') + is('hyperspace') + is('textures')));
    const drift = w.drift * (0.6 + 0.4 * (is('breathing') + is('melting') + is('organic')));
    const melt = w.melt * (0.5 + 0.5 * (is('melting') + is('organic') + is('breathing')));
    const col = w.colour * (0.7 + 0.3 * is('colour'));
    const motion = w.motion * (0.6 + 0.4 * (is('flight') + is('tunnel') + is('hyperspace')));
    const fly = w.fly * (is('flight') + is('hyperspace') + 0.6 * is('tunnel'));
    const g = Math.min(1.2, L * geom);
    const crisp = is('chrysanthemum') + is('geometry') + is('lattice') + is('textures') > 0;   // let the geometry stand still
    const fx = {
      intensity: 0.85 + 0.35 * L * col,
      saturation: 1 + 0.75 * L * col,
      hueSpeed: 0.01 + (0.03 + 0.06 * is('colour')) * L * col,
      chroma: 0.7 * L * col * (0.4 + 0.6 * is('colour')),
      drift: 0.12 + 0.6 * L * drift,
      breathing: 0.55 * L * drift,
      melt: Math.min(1, L * melt),
      tunnel: L * w.geometry * (0.15 * r() + 0.6 * (is('tunnel') + is('chrysanthemum') + 0.5 * is('hyperspace'))),
      spiral: L * w.geometry * (0.15 * r() + 0.5 * (is('tunnel') + is('chrysanthemum') + 0.4 * is('organic'))),
      lattice: L * w.geometry * 0.75 * (is('lattice') + is('hyperspace') + 0.6 * is('textures')),
      sym: g > 0.35 ? sym : 0,
      symMix: g > 0.35 ? Math.min(1, (g - 0.35) * 1.6) : 0,
      // tracers, but less when things move fast (spin + long trails smear geometry into haze)
      trail: Math.min(0.92, 0.45 + 0.45 * L * w.tracers * (0.8 + 0.2 * is('tracers')) * (1 - 0.45 * L * motion)),
      zoomSpeed: (0.04 + 0.3 * L * motion) * (r() < 0.25 ? -1 : 1),
      rotSpeed: (0.02 + 0.1 * L * motion * (crisp ? 0.35 : 1)) * (r() < 0.5 ? -1 : 1),
      morphRate: 0.6 + 1.2 * L * motion * (crisp ? 0.6 : 1),
      fly: Math.min(1, L * fly),
      flySpeed: 0.18 + 0.45 * L * motion,
      steer: 0.25 + 0.5 * L * motion,
      surge: S === SUBSTANCES.dmt ? 0.8 * L : 0.15 * L * fly,
      flash: 0,
      noise: 0.04 + 0.12 * L * w.events,
      fade: 0,
      // flight themes travel through the 3D worlds (journey engine); the others use the engine setting
      journey: is('flight') + is('hyperspace') + is('tunnel') > 0 && L > 0.3 ? 1 : -1,
    };
    return Object.assign(fx, extra);
  }

  /** The story for a trip id, seeded (a new random arc for every seed). */
  function generate(id, seed) {
    const p = parse(id);
    if (!p) return null;
    const S = SUBSTANCES[p.substance], D = DOSES[p.dose];
    const r = mulberry32((seed | 0) ^ 0x51ED27);
    const total = p.minutes * 60;
    const [tOn, tUp, tPeak, tDown] = S.timing;
    const sym = S.syms[Math.floor(r() * S.syms.length)];
    const pickTheme = () => S.themes[Math.floor(r() * S.themes.length)];
    const phases = [];
    const add = (name, share, L, theme, ramp, extra) => {
      const duration = Math.max(4, share * total);
      phases.push({ name, duration, ramp: Math.min(duration, ramp != null ? ramp * duration : duration * 0.5),
                    fx: effects(S, L, theme, r, sym, extra) });
    };
    const peak = D.k;

    add('Sober', 0.02, 0, '', 0.5);
    add('Onset', tOn, peak * 0.18, 'breathing', 0.8, { noise: 0.12 });
    // come-up in waves: up, a step back, up again
    const ups = 2 + Math.floor(r() * 2);
    for (let i = 0; i < ups; i++) {
      const L = peak * (0.3 + 0.4 * (i + 1) / ups) * (i % 2 ? 0.85 : 1);
      add(i === ups - 1 ? 'Coming up' : 'Wave ' + (i + 1), tUp / ups, L, pickTheme(), 0.6);
    }
    if (p.substance === 'dmt') add('Chrysanthemum', 0.06, peak, 'chrysanthemum', 0.25, { flash: 0.06 });
    // peak: themed waves with random events
    const waves = 3 + Math.floor(r() * 3);
    let used = 0, broke = false;
    for (let i = 0; i < waves; i++) {
      const share = (tPeak - (p.substance === 'dmt' ? 0.06 : 0)) / waves * (0.7 + 0.6 * r());
      used += share;
      let theme = pickTheme(), name = theme[0].toUpperCase() + theme.slice(1), extra = {};
      const L = peak * (0.82 + 0.25 * r());
      if (theme === 'dark' || r() < S.fx.dark * 0.5) {
        theme = 'dark'; name = 'Dark turn';
        extra = { fade: 0.3 + 0.2 * r(), saturation: 0.8, hueSpeed: 0.005, intensity: 0.75 };
      } else if (p.dose >= 3 && !broke && r() < S.fx.events + (p.dose - 3) * 0.3) {
        broke = true;   // once per trip
        // breakthrough: everything at once, a white flash on the way in
        name = p.substance === 'dmt' ? 'Breakthrough' : 'Peak';
        theme = p.substance === 'dmt' ? 'hyperspace' : 'geometry';
        extra = { flash: 0.06 + 0.06 * r() };   // a constant lift over the phase, not a pulse: keep it small
      }
      add(name, share, theme === 'dark' ? L * 0.8 : L, theme, 0.35 + 0.3 * r(), extra);
      if (p.dose === 4 && i === Math.floor(waves / 2) && p.substance !== 'dmt')
        add('Ego dissolution', 0.03, peak * 1.1, 'geometry', 0.4, { flash: 0.3, saturation: 0.6, intensity: 1.3 });
    }
    // comedown in fading waves, then afterglow
    const downs = 2 + Math.floor(r() * 2);
    for (let i = 0; i < downs; i++) {
      add(i === 0 ? 'Comedown' : 'Fading', tDown / downs, peak * (0.62 - 0.45 * i / downs), pickTheme(), 0.7);
    }
    add('Afterglow', Math.max(0.02, 1 - 0.02 - tOn - tUp - used - tDown - (p.substance === 'dmt' ? 0.06 : 0)),
        0.12, 'colour', 0.8, { saturation: 1.15 });
    return {
      name: 'Trip: ' + label(id),
      description: S.about + (p.minutes < S.real ? ` Compressed from about ${Math.round(S.real / 60 * 10) / 10} h.` : ''),
      phases,
    };
  }

  return { SUBSTANCES, DOSES, parse, label, generate };
})();
