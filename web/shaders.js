// GLSL ES 3.00 shaders (WebGL2). Port of shaders/fractal.frag and shaders/trail.frag.
'use strict';

const SHADERS = {};

SHADERS.vert = `#version 300 es
in vec2 aPos;
out vec2 vUv;
void main() { vUv = aPos * 0.5 + 0.5; gl_Position = vec4(aPos, 0.0, 1.0); }`;

// Genome = 4 x vec4:
//   g0 = [c.x, c.y, trapRadius, scale]
//   g1 = [w_kali, w_julia, w_sin, w_swirl]
//   g2 = [sym, rotation, iterations(0..1), trapShape(0..1)]
//   g3 = [paletteHue, paletteSpread, paletteContrast, glowWidth]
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
uniform vec4 uGA[4];
uniform vec4 uGB[4];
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

void main() {
  vec2 uv = uViewRect.xy + vUv * uViewRect.zw;            // position in the whole field
  vec2 p = (uv - 0.5) * vec2(uAspect, 1.0) * 2.0;

  vec4 g0 = mix(uGA[0], uGB[0], uMorph);
  vec4 g1 = mix(uGA[1], uGB[1], uMorph);
  vec4 g2 = mix(uGA[2], uGB[2], uMorph);
  vec4 g3 = mix(uGA[3], uGB[3], uMorph);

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
  vec4 w = g1 / max(dot(g1, vec4(1.0)), 1e-4);
  vec2 z = p, c = g0.xy;
  float trap = 1e9, acc = 0.0, iters = 0.0;
  int n = 10 + int(g2.z * 14.0);
  for (int i = 0; i < 24; i++) {
    if (i >= n) break;
    float d2 = max(dot(z, z), 1e-4);
    vec2 zk = abs(z) / d2;
    vec2 zj = vec2(z.x * z.x - z.y * z.y, 2.0 * z.x * z.y);
    vec2 zs = sin(z * 1.4);
    vec2 zw = vec2(z.x * sin(d2) - z.y * cos(d2), z.x * cos(d2) + z.y * sin(d2));
    z = w.x * zk + w.y * zj + w.z * zs + w.w * zw + c;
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
  col = col / (1.0 + col * 0.6);                          // soft tone-map
  col *= uFxA.x * uBright;
  float lum = dot(col, vec3(0.299, 0.587, 0.114));
  col = max(mix(vec3(lum), col, uFxA.y), 0.0);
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

vec2 zoomed(vec2 local, float k) {
  vec2 f = uViewRect.xy + local * uViewRect.zw;
  f = 0.5 + (f - 0.5) * k;
  return (f - uViewRect.xy) / uViewRect.zw;
}

void main() {
  vec3 n = texture(uNew, vUv).rgb;
  float k = 0.993;
  float ch = uChroma * 0.004;
  vec3 o = vec3(texture(uPrev, zoomed(vUv, k - ch)).r,
                texture(uPrev, zoomed(vUv, k)).g,
                texture(uPrev, zoomed(vUv, k + ch)).b) * 0.985;
  fragColor = vec4(mix(n, max(o, n * 0.5), uTrail), 1.0);
}`;

SHADERS.copy = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 fragColor;
uniform sampler2D uTex;
void main() { fragColor = vec4(texture(uTex, vUv).rgb, 1.0); }`;
