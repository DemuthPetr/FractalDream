// GLSL ES 3.00 shaders (WebGL2). Port of shaders/fractal.frag and shaders/trail.frag.
'use strict';

const SHADERS = {};

// Shared colour finishing (synced with Plasma): hue-preserving exposure instead of a per-channel
// tone map (which bleached bright peaks to pastel white), then vibrance when a story asks for
// saturation > 1. Saturation <= 1 behaves as before.
const COLOR_GLSL = `
vec3 expose(vec3 x) {
  float m = max(max(x.r, x.g), x.b);
  vec3 c = x * ((1.0 - exp(-m)) / max(m, 1e-4));
  return mix(c, vec3(1.0 - exp(-m)), smoothstep(4.0, 12.0, m) * 0.6);   // only extreme cores go white
}
vec3 finishColor(vec3 col, float sat) {
  col = expose(col);
  col = pow(col, vec3(0.85));
  col = max(col - 0.03, 0.0) / 0.97;                                     // small black point
  float luma = dot(col, vec3(0.299, 0.587, 0.114));
  float chroma = max(max(col.r, col.g), col.b) - min(min(col.r, col.g), col.b);
  float vib = 1.0 + max(sat - 1.0, 0.0) * 1.5 * (1.0 - smoothstep(0.05, 0.45, chroma));
  return clamp(mix(vec3(luma), col, sat * vib), 0.0, 1.0);
}`;

SHADERS.vert = `#version 300 es
in vec2 aPos;
out vec2 vUv;
void main() { vUv = aPos * 0.5 + 0.5; gl_Position = vec4(aPos, 0.0, 1.0); }`;

// Genome = 4 x vec4:
//   g0 = [c.x, c.y, trapRadius, scale]
//   g1 = [w_kali, w_julia, w_sin, w_swirl]
//   g2 = [sym, rotation, iterations(0..1), trapShape(0..1)]
//   g3 = [paletteHue, paletteSpread, paletteContrast, glowWidth]
//   g4 = [w_bubbles, inversionRadius, -, -]
// Story fx:
//   fxA = intensity, saturation, breathing, drift
//   fxB = tunnel, spiral, lattice, symMix
//   fxC = zoomPhase, rotPhase, huePhase, flash
//   fxD = fade, noise, forcedSym, vignette
SHADERS.fractal = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 fragColor;

uniform vec4 uViewRect;   // this screen's part of the whole field (0..1)
uniform float uAspect;    // whole field width / height
uniform float uTime;
uniform float uMorph;
uniform vec4 uGA[5];
uniform vec4 uGB[5];
uniform vec4 uFxA, uFxB, uFxC, uFxD;
uniform float uBright;

const float PI = 3.14159265359;

mat2 rot(float a) { float c = cos(a), s = sin(a); return mat2(c, -s, s, c); }

vec3 palette(float t, vec4 p) {
  vec3 d = vec3(0.0, 0.33, 0.67) * p.y + p.x;
  return clamp(0.5 + 0.5 * p.z * cos(2.0 * PI * (t + d)), 0.0, 1.0);
}

vec2 kaleido(vec2 p, float n) {
  if (n < 1.5) return p;
  float s = 2.0 * PI / n;
  float a = mod(atan(p.y, p.x), s);
  a = abs(a - 0.5 * s);
  return length(p) * vec2(cos(a), sin(a));
}

float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
${COLOR_GLSL}

void main() {
  vec2 uv = uViewRect.xy + vUv * uViewRect.zw;            // position in the whole field
  vec2 p = (uv - 0.5) * vec2(uAspect, 1.0) * 2.0;

  vec4 g0 = mix(uGA[0], uGB[0], uMorph);
  vec4 g1 = mix(uGA[1], uGB[1], uMorph);
  vec4 g2 = mix(uGA[2], uGB[2], uMorph);
  vec4 g3 = mix(uGA[3], uGB[3], uMorph);
  vec4 g4 = mix(uGA[4], uGB[4], uMorph);

  // --- coordinate chain: rotate -> breathing -> drift -> spiral -> tunnel -> lattice -> zoom -> kaleidoscope
  p = rot(uFxC.y + g2.y) * p;
  float r = length(p);
  p *= 1.0 + uFxA.z * 0.18 * sin(uTime * 0.9 - r * 2.2);
  p += uFxA.w * 0.22 * vec2(sin(p.y * 2.1 + uTime * 0.31), cos(p.x * 1.7 - uTime * 0.27));
  if (uFxB.y > 0.0) {
    float rr = length(p) + 1e-4;
    p = rot(uFxB.y * 2.2 * log(rr) - uFxB.y * uTime * 0.25) * p;
  }
  if (uFxB.x > 0.0) {
    float rr = length(p) + 1e-4;
    float ring = 0.55 + 0.45 * sin(log(rr) * 3.0 - uTime * 0.9);
    p = mix(p, p / rr * ring * 1.3, uFxB.x);
  }
  if (uFxB.z > 0.0) p = mix(p, sin(p * PI * 1.1) * 0.75, uFxB.z);
  p *= exp(0.55 * sin(uFxC.x)) * g0.w;

  float symA = uGA[2].x, symB = uGB[2].x, symF = uFxD.z;
  vec2 pa = kaleido(p, mix(symA, symF > 0.5 ? symF : symA, uFxB.w));
  vec2 pb = kaleido(p, mix(symB, symF > 0.5 ? symF : symB, uFxB.w));
  p = mix(pa, pb, uMorph);

  // --- iterate: blend of Kali fold, Julia, sinusoidal and swirl variations, with orbit trap
  float wsum = max(dot(g1, vec4(1.0)) + g4.x, 1e-4);
  vec4 w = g1 / wsum;
  float wb = g4.x / wsum;
  vec2 z = p, c = g0.xy;
  float trap = 1e9, acc = 0.0, iters = 0.0;
  float bmix = smoothstep(0.2, 0.5, wb), bs = 1.0, btrap = 1e9;
  float px = length(fwidth(p)) + 1e-6;                     // one pixel in fractal units
  int n = 10 + int(g2.z * 14.0);
  for (int i = 0; i < 24; i++) {
    if (i >= n) break;
    // Weights come from uniforms, so these branches are the same for every pixel (cheap to skip).
    float d2 = max(dot(z, z), 1e-4);
    vec2 zk = w.x > 0.0 ? abs(z) / d2 : vec2(0.0);
    vec2 zj = w.y > 0.0 ? vec2(z.x * z.x - z.y * z.y, 2.0 * z.x * z.y) : vec2(0.0);
    vec2 zs = w.z > 0.0 ? sin(z * 1.4) : vec2(0.0);
    vec2 zw = vec2(0.0);
    if (w.w > 0.0) { float sd = sin(d2), cd = cos(d2); zw = vec2(z.x * sd - z.y * cd, z.x * cd + z.y * sd); }
    // bubbles: Apollonian-style fold into a cell + circle inversion (no +c, so the gasket survives)
    vec2 zo = (w.x * zk + w.y * zj + w.z * zs + w.w * zw) / max(1.0 - wb, 1e-4) + c;
    if (bmix > 0.0) {
      vec2 zb = -1.0 + 2.0 * fract(0.5 * z + 0.5);
      float rb = max(dot(zb, zb), 0.03), kb = g4.y / rb;
      btrap = min(btrap, rb);
      zb *= kb;
      bs *= mix(1.0, kb, bmix);
      z = mix(zo, zb, bmix);
    } else z = zo;
    if (dot(z, z) > 256.0) break;
    float dc = abs(length(z) - g0.z);                     // ring trap
    float dl = min(abs(z.x), abs(z.y));                   // cross trap
    float d = mix(dc, dl, g2.w);
    trap = min(trap, d);
    acc += exp(-d * 6.0);
    iters += 1.0;
  }

  // --- colour chain: glow -> saturation -> grain -> flash -> fade -> vignette
  float glow = exp(-trap * 14.0 / max(g3.w, 0.2)) * 7.5;
  float t = acc * 0.06 + trap * 1.5 + uFxC.z;
  vec3 col = palette(t, g3) * (glow + acc * 0.08);
  col += palette(t + 0.5, g3) * 0.06 * iters / float(n);
  if (bmix > 0.0) {
    // bubbles: circle outlines from the Apollonian distance estimate, fills coloured by depth
    float de = 0.25 * abs(z.y) / bs;
    float edge = exp(-de / px * 0.6);
    float depth = log(bs) * 0.12;
    vec3 fill = palette(depth + 0.15 * log(btrap + 1e-3) + uFxC.z, g3);
    vec3 bc = fill * (0.25 + 0.55 * exp(-btrap * 2.0)) + palette(depth + 0.5, g3) * edge * 2.2;
    col = mix(col, bc, bmix);
  }
  col = finishColor(col * uFxA.x * uBright, uFxA.y);      // intensity -> exposure -> saturation/vibrance
  col += (hash(vUv * 1000.0 + fract(uTime)) - 0.5) * uFxD.y * 0.25;
  col += vec3(uFxC.w);
  col *= 1.0 - uFxD.x;
  vec2 v = (uv - 0.5) * vec2(uAspect, 1.0);
  col *= 1.0 - uFxD.w * smoothstep(0.35, 1.2, length(v) / max(uAspect, 1.0) * 1.6);
  fragColor = vec4(col, 1.0);
}`;

// Feedback / trails + chroma fringing. Zoom is centred on the whole field (span-aware).
SHADERS.trail = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 fragColor;
uniform sampler2D uNew;
uniform sampler2D uPrev;
uniform vec4 uViewRect;
uniform float uTrail;
uniform float uChroma;
uniform sampler2D uFlame;
uniform float uMix;       // 0 = classic fractal, 1 = flame
uniform sampler2D uNewB;  // the next classic family while two different ones crossfade
uniform float uFam;       // 0 = uNew, 1 = uNewB
uniform float uSplit;     // story 'chroma': RGB split of the new frame (Plasma: off = (uv-0.5)*chroma*0.02)
uniform float uAspect;    // whole field width / height
uniform float uFly;       // layered flight amount (0 = off)
uniform float uFlyD;      // flight distance in log-scale units (integrated speed + surges)
uniform vec2 uFlyFoe;     // focus of expansion, field uv (GL y-up)
uniform float uMelt;      // story 'melt': flowing warp of the new image, dripping trails
uniform float uTime;
uniform sampler2D uVideo;
uniform float uVideoMix;  // 0 = fractals, 0.5 = screen blend of both, 1 = video
uniform vec2 uVideoFit;   // field uv -> video uv around the centre (cover fit, y flipped)
uniform float uVideoGain; // brightness setting
uniform sampler2D uJourney;
uniform sampler2D uJourneyB;
uniform float uJMix;      // 0 = the 2D engines, 1 = the journey (3D)
uniform float uIris;      // > 0: the next level (uJourneyB) opens from the middle of the field

vec3 classicAt(vec2 uv) {
  return uFam <= 0.0 ? texture(uNew, uv).rgb : uFam >= 1.0 ? texture(uNewB, uv).rgb
       : mix(texture(uNew, uv).rgb, texture(uNewB, uv).rgb, uFam);
}
vec3 flatAt(vec2 uv) {
  return uMix <= 0.0 ? classicAt(uv) : uMix >= 1.0 ? texture(uFlame, uv).rgb
       : mix(classicAt(uv), texture(uFlame, uv).rgb, uMix);
}
// The journey, with the iris into the next level: a growing disc from the field centre, a bright rim.
vec3 journeyAt(vec2 uv) {
  vec3 a = texture(uJourney, uv).rgb;
  if (uIris <= 0.0) return a;
  vec2 f = (uViewRect.xy + uv * uViewRect.zw - 0.5) * vec2(uAspect, 1.0);
  float r = length(f) / (0.5 * length(vec2(uAspect, 1.0)));   // 0 at the centre, 1 at the field's corners
  float R = uIris * 1.15;
  vec3 c = mix(a, texture(uJourneyB, uv).rgb, 1.0 - smoothstep(R - 0.1, R, r));
  return c + (0.25 + c) * exp(-abs(r - R + 0.05) * 30.0) * 0.8 * sin(uIris * 3.14159);
}
vec3 fractalAt(vec2 uv) {
  return uJMix <= 0.0 ? flatAt(uv) : uJMix >= 1.0 ? journeyAt(uv) : mix(flatAt(uv), journeyAt(uv), uJMix);
}

// The image the trail pass works on: fractals, the video in field coordinates (span-safe, mirrored outside),
// or both screen-blended, so neither darkens the other.
vec3 imageAt(vec2 uv) {
  if (uVideoMix <= 0.0) return fractalAt(uv);
  vec2 f = uViewRect.xy + uv * uViewRect.zw;
  vec3 v = texture(uVideo, (f - 0.5) * uVideoFit + 0.5).rgb * uVideoGain;
  if (uVideoMix >= 1.0) return v;
  vec3 c = fractalAt(uv);
  vec3 scr = 1.0 - (1.0 - clamp(c, 0.0, 1.0)) * (1.0 - clamp(v, 0.0, 1.0));
  return uVideoMix < 0.5 ? mix(c, scr, uVideoMix * 2.0) : mix(scr, v, uVideoMix * 2.0 - 1.0);
}

float hash1(float n) { return fract(sin(n * 127.1 + 311.7) * 43758.5453); }

// Layered flight: three copies of the image at different depths. Each grows from 0.5x to 2x around the
// focus of expansion (so nearer layers sweep outward faster: parallax), fades in far and out near, and is
// recycled at the back with a new twist and offset, so new structure keeps coming instead of one picture
// zooming. Layers are composited far to near: bright structure of a nearer layer covers what is behind it,
// its dark parts stay see-through, so structures float at different depths. Textures repeat mirrored, so
// shrunken far layers tile without seams.
vec3 layerAt(vec2 f, float ph, float cyc, out float w) {
  const float LR = 1.3862944;                 // ln 4: a layer grows 4x over its life
  float s = exp((ph - 0.5) * LR);
  w = smoothstep(0.0, 0.25, ph) * (1.0 - smoothstep(0.75, 1.0, ph));
  float a = (hash1(cyc) - 0.5) * 1.6;
  vec2 off = (vec2(hash1(cyc + 7.0), hash1(cyc + 13.0)) - 0.5) * 0.5;
  vec2 q = mat2(cos(a), sin(a), -sin(a), cos(a)) * (f / s) + off;
  vec2 luv = (q / vec2(uAspect, 1.0) + uFlyFoe - uViewRect.xy) / uViewRect.zw;
  return imageAt(luv) * (0.55 + 0.45 * ph);   // far layers dimmer: depth haze
}

vec3 newAt(vec2 uv) {
  if (uFly <= 0.0) return imageAt(uv);
  vec2 f = (uViewRect.xy + uv * uViewRect.zw - uFlyFoe) * vec2(uAspect, 1.0);
  // phases of the three layers, sorted far (small) to near (large)
  float x0 = uFlyD / 1.3862944;
  vec3 ph = fract(vec3(x0, x0 + 1.0 / 3.0, x0 + 2.0 / 3.0));
  vec3 cy = floor(vec3(x0, x0 + 1.0 / 3.0, x0 + 2.0 / 3.0)) * 3.0 + vec3(0.0, 1.0, 2.0);
  if (ph.x > ph.y) { ph.xy = ph.yx; cy.xy = cy.yx; }
  if (ph.y > ph.z) { ph.yz = ph.zy; cy.yz = cy.zy; }
  if (ph.x > ph.y) { ph.xy = ph.yx; cy.xy = cy.yx; }
  vec3 acc = vec3(0.0);
  for (int k = 0; k < 3; k++) {
    float w;
    vec3 c = layerAt(f, ph[k], cy[k], w);
    float a = w * smoothstep(0.06, 0.4, dot(c, vec3(0.299, 0.587, 0.114)));
    acc = mix(acc, c, a);
  }
  return mix(imageAt(uv), acc, uFly);
}

vec2 zoomed(vec2 local, float k) {
  vec2 f = uViewRect.xy + local * uViewRect.zw;
  f = 0.5 + (f - 0.5) * k;
  return (f - uViewRect.xy) / uViewRect.zw;
}

// Melting: slow interfering waves in field coordinates (span-safe), as a uv offset of this screen.
vec2 meltAt(vec2 uv) {
  vec2 f = (uViewRect.xy + uv * uViewRect.zw) * vec2(uAspect, 1.0);
  float t = uTime;
  vec2 w = vec2(sin(f.y * 6.0 + t * 0.7) + 0.6 * sin(f.y * 13.0 - t * 1.1 + f.x * 3.0) + 0.4 * sin((f.x + f.y) * 21.0 + t * 1.7),
                cos(f.x * 5.0 - t * 0.6) + 0.6 * cos(f.x * 11.0 + t * 0.9 - f.y * 4.0) + 0.4 * cos((f.x - f.y) * 19.0 - t * 1.3));
  return w * uMelt * 0.012 / uViewRect.zw;
}

void main() {
  vec2 uv = uMelt > 0.0 ? vUv + meltAt(vUv) : vUv;
  vec3 n;
  if (uSplit > 0.0) {
    // offset is measured from the centre of the whole field (span-aware), converted to this screen
    vec2 f = uViewRect.xy + uv * uViewRect.zw;
    vec2 off = (f - 0.5) * uSplit * 0.02 / uViewRect.zw;
    n = vec3(newAt(uv + off).r, newAt(uv).g, newAt(uv - off).b);
  } else n = newAt(uv);
  float k = 0.993;
  float ch = uChroma * 0.004;
  // melting trails run down a little and keep flowing (GL y-up: + y samples from above)
  vec2 pv = uMelt > 0.0 ? vUv + vec2(0.0, uMelt * 0.0025 / uViewRect.w) + meltAt(vUv) * 0.15 : vUv;
  vec3 o = vec3(texture(uPrev, zoomed(pv, k - ch)).r,
                texture(uPrev, zoomed(pv, k)).g,
                texture(uPrev, zoomed(pv, k + ch)).b) * 0.985;
  // keep a whole colour, chosen by luma (a per-channel max mixed R and B from different frames -> grey)
  vec3 h = n * 0.5;
  vec3 kept = mix(h, o, smoothstep(-0.02, 0.02, dot(o - h, vec3(0.299, 0.587, 0.114))));
  fragColor = vec4(mix(n, kept, uTrail), 1.0);
}`;

// ---------- fractal flames ----------
// Chaos game step (transform feedback): aState = (x, y, colour, age) -> vState. Also plots the point.
// Only the active variations of each transform are passed (uVI/uVW), so a step costs 1-4 variation calls.
SHADERS.flameVert = `#version 300 es
precision highp float;
precision highp int;
in vec4 aState;
out vec4 vState;
out vec3 vColor;

uniform vec4 uA[10];      // per transform (5 = 4 + final): [a b d e] [c f prob colour]
uniform ivec4 uVI[5];     // per transform: up to 4 active variation indices
uniform vec4 uVW[5];      // ... and their weights (0 = unused)
uniform vec4 uCum;        // cumulative probabilities of transforms 0..3 (w = total)
uniform vec4 uSym;        // sym order, mirror, symShare, finalOn
uniform vec4 uPal;        // hue, spread, contrast, huePhase
uniform vec4 uCam;        // scale, rotation, centre x, centre y
uniform vec4 uWarp;       // breathing, drift, spiral, time
uniform vec4 uCopies;     // tunnel share, lattice share, forced sym, forced share
uniform vec4 uViewRect;
uniform float uAspect;
uniform uint uFrame;
uniform int uSteps;

const float PI = 3.14159265359;

uint seed;
uint pcg() { seed = seed * 747796405u + 2891336453u; uint w = ((seed >> ((seed >> 28u) + 4u)) ^ seed) * 277803737u; return (w >> 22u) ^ w; }
float rnd() { return float(pcg()) * (1.0 / 4294967296.0); }
mat2 rot(float a) { float c = cos(a), s = sin(a); return mat2(c, s, -s, c); }

vec2 variation(int k, vec2 p) {
  float x = p.x, y = p.y;
  float r2 = dot(p, p) + 1e-9, r = sqrt(r2);
  switch (k) {
    case 0: return p;
    case 1: return sin(p);
    case 2: return p / r2;
    case 3: { float s = sin(r2), c = cos(r2); return vec2(x * s - y * c, x * c + y * s); }
    case 4: return vec2((x - y) * (x + y), 2.0 * x * y) / r;
    case 5: return vec2(atan(x, y) / PI, r - 1.0);
    case 6: { float th = atan(x, y); return r * vec2(sin(th + r), cos(th - r)); }
    case 7: { float th = atan(x, y); return r * vec2(sin(th * r), -cos(th * r)); }
    case 8: return atan(x, y) / PI * vec2(sin(PI * r), cos(PI * r));
    case 9: { float th = atan(x, y); return vec2(cos(th) + sin(r), sin(th) - cos(r)) / r; }
    case 10: { float th = atan(x, y); return vec2(sin(th) / r, r * cos(th)); }
    case 11: { float th = atan(x, y); return vec2(sin(th) * cos(r), cos(th) * sin(r)); }
    case 12: { float a = atan(y, x) * 0.5 + (rnd() < 0.5 ? 0.0 : PI); return sqrt(r) * vec2(cos(a), sin(a)); }
    case 13: return p * (4.0 / (r2 + 4.0));
    case 14: return p * (2.0 / (r + 1.0));
    case 15: return vec2(sin(x), y);
    case 16: { float cy = cos(y); return vec2(sin(x) / (abs(cy) < 1e-3 ? 1e-3 : cy), tan(y)); }
    case 17: return p / (abs(x * x - y * y) + 1e-3);
    case 18: return vec2(y, x) * (2.0 / (r + 1.0));
    case 19: return exp(x - 1.0) * vec2(cos(PI * y), sin(PI * y));
  }
  return p;
}

vec2 xform(int t, vec2 p) {
  vec4 A = uA[t * 2], B = uA[t * 2 + 1];
  vec2 q = vec2(A.x * p.x + A.y * p.y + B.x, A.z * p.x + A.w * p.y + B.y);
  ivec4 vi = uVI[t];
  vec4 vw = uVW[t];
  vec2 acc = vw.x * variation(vi.x, q);
  if (vw.y != 0.0) acc += vw.y * variation(vi.y, q);
  if (vw.z != 0.0) acc += vw.z * variation(vi.z, q);
  if (vw.w != 0.0) acc += vw.w * variation(vi.w, q);
  return acc;
}

void main() {
  seed = uint(gl_VertexID) * 1664525u ^ (uFrame * 2654435761u + 1013904223u);
  pcg();
  vec2 p = aState.xy;
  float col = aState.z, age = aState.w;
  bool fresh = age < 1.0 || rnd() < 0.002 || !(abs(p.x) < 1e4 && abs(p.y) < 1e4);
  if (fresh) { p = vec2(rnd(), rnd()) * 2.0 - 1.0; col = rnd(); age = 0.0; }
  int steps = fresh ? 16 : uSteps;
  for (int i = 0; i < 24; i++) {
    if (i >= steps) break;
    float u = rnd();
    if (u < uSym.z) {                                   // rotational symmetry copy
      float k = uSym.x;
      p = rot(2.0 * PI * floor(1.0 + rnd() * (k - 1.0)) / k) * p;
      if (uSym.y > 0.5 && rnd() < 0.5) p.x = -p.x;
    } else if (u < uSym.z + uCopies.w) {                // story: forced symmetry
      float k = max(uCopies.z, 2.0);
      p = rot(2.0 * PI * floor(1.0 + rnd() * (k - 1.0)) / k) * p;
    } else if (u < uSym.z + uCopies.w + uCopies.x) {    // story: tunnel = nested shrinking copies
      p = rot(0.35) * p * 0.62;
    } else if (u < uSym.z + uCopies.w + uCopies.x + uCopies.y) { // story: lattice = shifted copies
      p += (floor(vec2(rnd(), rnd()) * 3.0) - 1.0) * 1.7;
    } else {
      float pick = rnd() * uCum.w;
      int t = pick < uCum.x ? 0 : pick < uCum.y ? 1 : pick < uCum.z ? 2 : 3;
      p = xform(t, p);
      col = (col + uA[t * 2 + 1].w) * 0.5;
    }
    if (!(abs(p.x) < 1e4 && abs(p.y) < 1e4)) { p = vec2(rnd(), rnd()) * 2.0 - 1.0; age = 0.0; }
  }
  age += float(steps);
  vState = vec4(p, col, age);

  vec2 q = uSym.w > 0.5 ? xform(4, p) : p;
  // camera -> story warps -> field -> this screen
  q = rot(uCam.y) * ((q - uCam.zw) * uCam.x);
  float r = length(q);
  q *= 1.0 - uWarp.x * 0.15 * sin(uWarp.w * 0.9 - r * 2.2);
  q -= uWarp.y * 0.18 * vec2(sin(q.y * 2.1 + uWarp.w * 0.31), cos(q.x * 1.7 - uWarp.w * 0.27));
  if (uWarp.z > 0.0) q = rot(-uWarp.z * 1.6 * log(length(q) + 1e-4) + uWarp.z * uWarp.w * 0.25) * q;
  vec2 field = q / (2.0 * vec2(uAspect, 1.0)) + 0.5;
  vec2 local = (field - uViewRect.xy) / uViewRect.zw;
  bool ok = age > 8.0 && abs(q.x) < 1e3 && abs(q.y) < 1e3;
  gl_Position = ok ? vec4(local * 2.0 - 1.0, 0.0, 1.0) : vec4(9.0, 9.0, 0.0, 1.0);
  gl_PointSize = 1.0;
  vec3 d = vec3(0.0, 0.33, 0.67) * uPal.y + uPal.x;
  vColor = clamp(0.5 + 0.5 * uPal.z * cos(2.0 * PI * (col * 0.9 + uPal.w + d)), 0.0, 1.0);
}`;

SHADERS.flameFrag = `#version 300 es
precision highp float;
in vec3 vColor;
out vec4 fragColor;
void main() { fragColor = vec4(vColor, 1.0); }`;

// Used with blendFunc(ZERO, CONSTANT_COLOR) to decay the accumulation buffer in place.
SHADERS.zero = `#version 300 es
precision highp float;
out vec4 fragColor;
void main() { fragColor = vec4(0.0); }`;

// Log-density tone map + the same colour chain as the fractal pass.
SHADERS.flameTone = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 fragColor;
uniform sampler2D uAcc;
uniform float uMean;      // average hits per pixel if spread over the whole field
uniform vec4 uViewRect;
uniform float uAspect, uTime, uBright;
uniform vec4 uFxA, uFxC, uFxD;
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
${COLOR_GLSL}
void main() {
  vec4 a = texture(uAcc, vUv);
  vec3 col = vec3(0.0);
  if (a.a > 1e-3) {
    float dens = a.a / max(uMean, 1e-4);
    float v = clamp(log(1.0 + dens * 3.0) / log(1.0 + 3.0 * 40.0), 0.0, 1.0);
    float vg = pow(v, 0.55);
    col = a.rgb / a.a * vg * 1.7 + vec3(pow(vg, 5.0) * 0.5);
  }
  col = finishColor(col * uFxA.x * uBright, uFxA.y);
  col += (hash(vUv * 1000.0 + fract(uTime)) - 0.5) * uFxD.y * 0.25;
  col += vec3(uFxC.w);
  col *= 1.0 - uFxD.x;
  vec2 uv = uViewRect.xy + vUv * uViewRect.zw;
  vec2 vv = (uv - 0.5) * vec2(uAspect, 1.0);
  col *= 1.0 - uFxD.w * smoothstep(0.35, 1.2, length(vv) / max(uAspect, 1.0) * 1.6);
  fragColor = vec4(col, 1.0);
}`;

SHADERS.copy = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 fragColor;
uniform sampler2D uTex;
void main() { fragColor = vec4(texture(uTex, vUv).rgb, 1.0); }`;

// 'lace' style: the Plasma renderer's escape-orbit shader (dense, lace-like filaments that fill the
// screen), same uniforms as `fractal` so the frame code only swaps the program and the genome function.
// Genome (see laceGenome in fractal.js):
//   g0 = [c.x, c.y, rotation, scale]   g1 = [w_kali, w_julia, w_sin, w_swirl]
//   g2 = [sym, sinFreq, trapRadius, zoom]   g3 = [palette phase rgb, palette freq]   g4 = [w_bubbles, invR, -, -]
// uFxC.x (zoomPhase) is passed modulo 2 for this style: the tunnel scroll repeats with period 2.
SHADERS.lace = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 fragColor;

uniform vec4 uViewRect;
uniform float uAspect;
uniform float uTime;
uniform float uMorph;
uniform vec4 uGA[5];
uniform vec4 uGB[5];
uniform vec4 uFxA, uFxB, uFxC, uFxD;
uniform float uBright;

const float TAU = 6.28318530718;
${COLOR_GLSL}
vec2 rot2(vec2 v, float a) { float s = sin(a), c = cos(a); return vec2(c * v.x - s * v.y, s * v.x + c * v.y); }
// mirrored repetition with period 2: continuous, so seams never show
float tri(float x) { return abs(fract(x * 0.5) - 0.5) * 2.0; }
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
vec3 pal(float t, vec3 phase) { return 0.5 + 0.5 * cos(TAU * (t + phase)); }

void main() {
  float time = uTime;
  vec4 g0 = mix(uGA[0], uGB[0], uMorph);
  vec4 g1 = mix(uGA[1], uGB[1], uMorph);
  vec4 g2 = mix(uGA[2], uGB[2], uMorph);
  vec4 g3 = mix(uGA[3], uGB[3], uMorph);
  vec4 g4 = mix(uGA[4], uGB[4], uMorph);

  // slow continuous drift so a genome is never static
  vec2 c = g0.xy + 0.06 * vec2(sin(time * 0.071), cos(time * 0.053));
  float rotA = g0.z + 0.15 * sin(time * 0.037);
  float scale = g0.w;
  vec4 w = max(g1, vec4(0.0));
  float wsum = max(w.x + w.y + w.z + w.w, 1e-3);
  w /= wsum;
  float wb = max(g4.x, 0.0) / (wsum + max(g4.x, 0.0));
  float bmix = smoothstep(0.2, 0.5, wb);
  float invR = g4.y;
  float symG = g2.x, symF = uFxD.z > 0.5 ? uFxD.z : g2.x;
  float sym = max(mix(symG, symF, uFxB.w), 1.0);
  float freq = g2.y, trapR = g2.z;
  float zoom = g2.w * (1.0 + 0.15 * sin(time * 0.029));

  vec2 uv = uViewRect.xy + vUv * uViewRect.zw;       // whole field, GL y-up
  vec2 p = (vec2(uv.x, 1.0 - uv.y) - 0.5) * vec2(uAspect, 1.0);   // Plasma orientation (y down)
  p = rot2(p, time * 0.011 + uFxC.y);
  float r0 = length(p);
  p *= 1.0 + uFxA.z * 0.09 * sin(time * 1.1 - r0 * 1.5);                       // breathing
  p += uFxA.w * 0.22 * vec2(sin(p.y * 2.3 + time * 0.6), sin(p.x * 2.1 - time * 0.5));   // drift
  float pr = max(length(p), 1e-4);
  p = rot2(p, uFxB.y * 1.6 * log(pr));                                         // spiral
  float pa = atan(p.y, p.x);                                                   // tunnel (log-polar)
  vec2 tun = vec2(tri(log(pr) * 1.2 - uFxC.x) - 0.5, tri(pa / 3.14159265 * 3.0) - 0.5) * 1.6;
  p = mix(p, tun, uFxB.x);
  vec2 lat = (vec2(tri(p.x * 1.6), tri(p.y * 1.6)) - 0.5) * 1.4;              // lattice
  p = mix(p, lat, uFxB.z);
  p *= zoom;
  float r = length(p), seg = TAU / sym, ang = atan(p.y, p.x);                  // kaleidoscope
  ang = abs(mod(ang + 0.5 * seg, seg) - 0.5 * seg);
  p = r * vec2(cos(ang), sin(ang));

  // bubbles: their own short orbit (fold + inversion, no rotation, no +c) so the gasket stays crisp
  float px = length(fwidth(p)) + 1e-6;
  vec2 zb = p;
  float bs = 1.0, btrap = 1e9;
  if (bmix > 0.0) {
    for (int i = 0; i < 14; ++i) {
      zb = -1.0 + 2.0 * fract(0.5 * zb + 0.5);
      float rb = max(dot(zb, zb), 0.03), kb = invR / rb;
      btrap = min(btrap, rb);
      zb *= kb;
      bs *= kb;
    }
  }

  vec2 z = p;
  vec3 acc = vec3(0.0);
  float wsumGlow = 0.0;
  for (int i = 0; i < 40; ++i) {
    float fi = float(i);
    z = rot2(z, rotA + 0.05 * sin(time * 0.13 + fi * 0.3));
    float d2 = max(dot(z, z), 1e-3);
    vec2 vKali = abs(z) / d2 + c;
    vec2 vJul = vec2(z.x * z.x - z.y * z.y, 2.0 * z.x * z.y) + c;
    vec2 vSin = 1.3 * sin(z * freq) + 0.5 * c;
    vec2 vSw = vec2(z.x * sin(d2) - z.y * cos(d2), z.x * cos(d2) + z.y * sin(d2)) + c;
    z = (w.x * vKali + w.y * vJul + w.z * vSin + w.w * vSw) * scale;
    z *= min(1.0, 8.0 / max(length(z), 1e-4));                                 // soft bound
    float d = min(abs(length(z) - trapR), min(abs(z.x), abs(z.y)) * 1.5);      // ring + cross traps
    float fade = exp(-fi * 0.05);
    acc += exp(-d * 14.0) * fade * pal(fi * g3.w + 0.15 * length(z) + time * 0.01 + uFxC.z, g3.xyz);
    wsumGlow += fade;
  }
  acc /= wsumGlow;
  vec3 col = expose(acc * uBright * uFxA.x * 7.5);
  if (bmix > 0.0) {
    float de = 0.25 * abs(zb.y) / bs;
    float edge = exp(-de / px * 0.6);
    float depth = log(bs) * 0.12;
    vec3 fill = pal(depth + 0.15 * log(btrap + 1e-3) + uFxC.z + time * 0.01, g3.xyz);
    vec3 bc = fill * (0.25 + 0.55 * exp(-btrap * 2.0)) + pal(depth + 0.5, g3.xyz) * edge * 2.2;
    col = mix(col, expose(bc * uBright * uFxA.x * 1.5), bmix);
  }
  col = pow(col, vec3(0.85));
  col = max(col - 0.03, 0.0) / 0.97;
  float luma = dot(col, vec3(0.299, 0.587, 0.114));
  float chroma = max(max(col.r, col.g), col.b) - min(min(col.r, col.g), col.b);
  float vib = 1.0 + max(uFxA.y - 1.0, 0.0) * 1.5 * (1.0 - smoothstep(0.05, 0.45, chroma));
  col = clamp(mix(vec3(luma), col, uFxA.y * vib), 0.0, 1.0);
  col += uFxD.y * 0.18 * (hash(vUv * 913.0 + fract(time * 7.13)) - 0.5);       // visual snow
  col = mix(col, vec3(1.0, 0.97, 0.92), clamp(uFxC.w, 0.0, 1.0));             // white-out
  col *= 1.0 - clamp(uFxD.x, 0.0, 1.0);                                        // darkness
  vec2 q = uv - 0.5;
  col *= 1.0 - uFxD.w * 1.2 * dot(q, q);                                       // vignette (0.5 = Plasma's)
  fragColor = vec4(col, 1.0);
}`;
