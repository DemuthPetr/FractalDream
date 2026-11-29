// 'varied' style: more fractal families besides bold and lace. One GLSL source, compiled once per family
// (FAMILY define), so each program only contains its own formula. All share the story coordinate chain and
// colour chain of the bold shader, a camera (centre, zoom, rotation: the genome looks at a chosen spot, not
// always the centre) and a palette model with several types.
'use strict';

// Palette model shared with the journey worlds (journey.js).
const PAL_GLSL = `
// Palette types: 0 cosine (per-channel phases), 1 three-colour gradient, 2 duotone (dark -> colour, accent
// peaks), 3 complementary bands, 4 one hue in value bands with white highlights.
vec3 pal(float t, vec4 g3, vec3 c1, vec3 c2, vec3 c3) {
  t = t * g3.y + g3.z;
  float u = 0.5 + 0.5 * sin(2.0 * PI * t);
  if (g3.x < 0.5) return 0.5 + 0.5 * cos(2.0 * PI * (t + c1));
  if (g3.x < 1.5) {
    float k = fract(t) * 3.0;
    vec3 a = k < 1.0 ? c1 : k < 2.0 ? c2 : c3;
    vec3 b = k < 1.0 ? c2 : k < 2.0 ? c3 : c1;
    return mix(a, b, smoothstep(0.0, 1.0, fract(k)));
  }
  if (g3.x < 2.5) return mix(c1 * 0.08, c1, smoothstep(0.0, 0.7, u)) + c2 * smoothstep(0.8, 1.0, u);
  if (g3.x < 3.5) return mix(c1, c2, smoothstep(0.3, 0.7, u));
  return c1 * (0.2 + 0.8 * u) + vec3(0.6) * pow(u, 12.0);
}`;

// Index = FAMILY in the shader. Bold and lace are the other two families of the varied style.
const FAMILIES = ['julia', 'box', 'kleinian', 'newton', 'liquid'];

// Genome = 8 x vec4:
//   g0 = camera [centre.x, centre.y, log zoom, rotation]
//   g1, g2 = family parameters (see each family)
//   g3 = palette [type 0..4, frequency, phase, -]
//   g4, g5, g6 = palette colours (rgb); g4.w = edge glow, g5.w = detail (iterations 0..1)
//   g7 = [sym (1 = none), -, variant, family]
SHADERS.family = (fam) => `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 fragColor;
#define FAMILY ${fam}

uniform vec4 uViewRect;
uniform float uAspect;
uniform float uTime;
uniform float uMorph;
uniform vec4 uGA[8];
uniform vec4 uGB[8];
uniform vec4 uFxA, uFxB, uFxC, uFxD;
uniform float uBright;

const float PI = 3.14159265359;

mat2 rot(float a) { float c = cos(a), s = sin(a); return mat2(c, -s, s, c); }
vec2 cmul(vec2 a, vec2 b) { return vec2(a.x * b.x - a.y * b.y, a.x * b.y + a.y * b.x); }
vec2 cdiv(vec2 a, vec2 b) { return vec2(a.x * b.x + a.y * b.y, a.y * b.x - a.x * b.y) / max(dot(b, b), 1e-12); }

vec2 kaleido(vec2 p, float n) {
  if (n < 1.5) return p;
  float s = 2.0 * PI / n;
  float a = mod(atan(p.y, p.x), s);
  a = abs(a - 0.5 * s);
  return length(p) * vec2(cos(a), sin(a));
}

float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
${COLOR_GLSL}

${PAL_GLSL}

// Each family returns (colour index, brightness, edge glow) for a point of its plane.

// Julia sets of z^d + c (variant 0), burning ship (1), tricorn (2). Smooth escape count outside, distance
// estimate for glowing filaments along the set, orbit trap inside.
// a = [c.x, c.y, power, -], b = [trap radius, interior glow, -, -]
vec3 famJulia(vec2 z, vec4 a, vec4 b, float variant, float px, float detail) {
  vec2 c = a.xy;
  float d = a.z, dz = 1.0, trap = 1e9, it = 0.0;
  int pw = int(d + 0.5);   // whole powers 2..5: complex products, no trigonometry
  int n = 40 + int(detail * 90.0);
  float r2 = dot(z, z);
  for (int i = 0; i < 130; i++) {
    if (i >= n || r2 > 4096.0) break;
    float rp = 1.0;
    vec2 zp = z;
    if (variant > 1.5) zp.y = -zp.y;
    else if (variant > 0.5) zp = abs(zp);
    vec2 w = zp;
    for (int k = 1; k < 5; k++) { if (k >= pw) break; rp *= r2; w = cmul(w, zp); }
    dz *= d * sqrt(rp);   // |d z^(d-1)| = d |z|^(d-1)
    z = w + c;
    r2 = dot(z, z);
    trap = min(trap, abs(sqrt(r2) - b.x));
    it += 1.0;
  }
  if (r2 <= 4096.0) return vec3(trap * 2.0 + 0.3, 0.06 + 0.9 * exp(-trap * b.y * 8.0), 0.0);
  float sm = it + 1.0 - log(log(r2) * 0.5) / log(d);
  float de = 0.5 * sqrt(r2) * log(r2) / max(dz, 1e-9);
  return vec3(sm * 0.035, 0.08 + 0.92 * pow(clamp(sm / 45.0, 0.0, 1.0), 0.7), exp(-de / (px * 2.0)));
}

// 2D Mandelbox: box fold, ball fold, scale. Mandelbrot-like (c = point) or Julia-like (fixed c).
// variant 1 twists every step. a = [scale, min radius, fixed radius, fold limit], b = [c.x, c.y, julia 0/1, -]
vec3 famBox(vec2 p, vec4 a, vec4 b, float variant, float px, float detail) {
  vec2 z = p, c = mix(p, b.xy, b.z);
  float dr = 1.0, trap = 1e9, it = 0.0;
  float minR2 = a.y * a.y, fixR2 = a.z * a.z;
  int n = 8 + int(detail * 14.0);
  for (int i = 0; i < 22; i++) {
    if (i >= n) break;
    z = clamp(z, -a.w, a.w) * 2.0 - z;
    float r2 = dot(z, z);
    float k = r2 < minR2 ? fixR2 / minR2 : r2 < fixR2 ? fixR2 / r2 : 1.0;
    z *= k; dr *= k;
    if (variant > 0.5) z = rot(0.4) * z;
    z = z * a.x + c;
    dr = dr * abs(a.x) + 1.0;
    trap = min(trap, min(abs(z.x), abs(z.y)) + 0.3 * abs(length(z) - 1.0));
    it += 1.0;
    if (dot(z, z) > 1e5) break;
  }
  float out_ = dot(z, z) > 1e5 ? 1.0 : 0.0;
  float de = length(z) / abs(dr);
  float shade = mix(0.1, 1.0, exp(-trap * 1.2)) * (1.0 - 0.55 * out_);
  return vec3(log(trap + 1e-3) * 0.18 + it * 0.04, shade, exp(-de / (px * 1.5)) * out_);
}

// Pseudo-Kleinian: fold into a repeating cell, invert inside a circle, shift. Nested circles and chains of
// spheres; variant 1 mirrors (abs) every step. a = [cell size, inversion radius, twist, -], b = [offset.xy, -, -]
vec3 famKleinian(vec2 z, vec4 a, vec4 b, float variant, float px, float detail) {
  float s = 1.0, inv = 0.0, btrap = 1e9;
  float R2 = a.y * a.y;
  int n = 8 + int(detail * 16.0);
  for (int i = 0; i < 24; i++) {
    if (i >= n) break;
    z = (-1.0 + 2.0 * fract(0.5 * z / a.x + 0.5)) * a.x;
    if (variant > 0.5) z = abs(z) - b.xy * 0.5;
    z = rot(a.z) * z;
    float r2 = dot(z, z);
    btrap = min(btrap, r2);
    if (r2 < R2) { float k = R2 / max(r2, 1e-5); z *= k; s *= k; inv += 1.0; }
    z += b.xy;
  }
  float de = 0.25 * abs(z.y) / s;
  return vec3(inv * 0.11 + log(btrap + 1e-3) * 0.08, 0.15 + 0.75 * exp(-btrap * 1.5), exp(-de / px * 0.6));
}

// Newton (and Nova) fractal of z^n - 1 with complex relaxation: basins of the roots, coloured by root and
// how fast they converge; dark seams where basins meet. a = [degree, relax.re, relax.im, -], b = [c.xy (nova), -, -]
vec3 famNewton(vec2 z, vec4 a, vec4 b, float variant, float px, float detail) {
  int deg = int(a.x + 0.5);
  vec2 R = a.yz, c = b.xy;
  float it = 0.0;
  int n = 20 + int(detail * 50.0);
  for (int i = 0; i < 70; i++) {
    if (i >= n) break;
    vec2 zn1 = vec2(1.0, 0.0);
    for (int k = 0; k < 8; k++) { if (k >= deg - 1) break; zn1 = cmul(zn1, z); }
    vec2 zn = cmul(zn1, z);
    vec2 nz = z - cmul(R, cdiv(zn - vec2(1.0, 0.0), float(deg) * zn1)) + c;
    float moved = dot(nz - z, nz - z);
    z = nz;
    it += 1.0;
    if (moved < 1e-8) break;
  }
  float root = atan(z.y, z.x) / (2.0 * PI);
  float speed = exp(-it * (variant > 0.5 ? 0.03 : 0.07));
  return vec3(root + it * 0.012, 0.1 + 0.9 * speed, smoothstep(0.55, 1.0, it / float(n)) * 0.6);
}

// Domain-warped fractal noise (fbm of fbm of fbm): smoke, marble, flowing liquid; variant 1 is ridged
// (veins). Flows slowly over time. a = [frequency, warp 1, warp 2, flow speed], b = [octaves, -, -, -]
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p), u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);
}
float fbm(vec2 p, int oct) {
  float s = 0.0, amp = 0.5;
  for (int i = 0; i < 7; i++) {
    if (i >= oct) break;
    s += amp * vnoise(p);
    p = rot(0.6) * p * 2.03 + 1.7;
    amp *= 0.5;
  }
  return s;
}
vec3 famLiquid(vec2 p, vec4 a, vec4 b, float variant, float px, float detail) {
  int oct = int(b.x);
  float t = uTime * a.w;
  p *= a.x;
  vec2 q = vec2(fbm(p + vec2(0.0, t), oct), fbm(p + vec2(5.2, 1.3 - t), oct));
  vec2 r = vec2(fbm(p + a.y * q + vec2(1.7, 9.2) + 0.15 * t, oct), fbm(p + a.y * q + vec2(8.3, 2.8) - 0.126 * t, oct));
  float f = fbm(p + a.z * r, oct);
  if (variant > 0.5) f = 1.0 - abs(2.0 * f - 1.0);
  return vec3(f * 1.4 + length(q) * 0.6, 0.15 + 1.6 * f * f, variant > 0.5 ? pow(f, 8.0) * 1.5 : 0.0);
}

void main() {
  vec2 uv = uViewRect.xy + vUv * uViewRect.zw;
  vec2 p = (uv - 0.5) * vec2(uAspect, 1.0) * 2.0;

  // story coordinate chain (as in the bold shader)
  p = rot(uFxC.y) * p;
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
  p *= exp(0.55 * sin(uFxC.x));

  float symA = uGA[7].x, symB = uGB[7].x, symF = uFxD.z;
  vec2 pa = kaleido(p, mix(symA, symF > 0.5 ? symF : symA, uFxB.w));
  vec2 pb = kaleido(p, mix(symB, symF > 0.5 ? symF : symB, uFxB.w));
  p = mix(pa, pb, uMorph);

  // camera: the genome's chosen spot and zoom
  vec4 cam = mix(uGA[0], uGB[0], uMorph);
  float zoom = exp(cam.z);
  float px = (length(fwidth(p)) + 1e-6) / zoom;
  p = rot(cam.w) * p / zoom + cam.xy;

  vec4 a = mix(uGA[1], uGB[1], uMorph), b = mix(uGA[2], uGB[2], uMorph);
  float variant = uGA[7].z, detail = mix(uGA[5].w, uGB[5].w, uMorph);
#if FAMILY == 0
  vec3 f = famJulia(p, a, b, variant, px, detail);
#elif FAMILY == 1
  vec3 f = famBox(p, a, b, variant, px, detail);
#elif FAMILY == 2
  vec3 f = famKleinian(p, a, b, variant, px, detail);
#elif FAMILY == 3
  vec3 f = famNewton(p, a, b, variant, px, detail);
#else
  vec3 f = famLiquid(p, a, b, variant, px, detail);
#endif

  float t = f.x + uFxC.z;
  vec3 colA = pal(t, uGA[3], uGA[4].rgb, uGA[5].rgb, uGA[6].rgb) * f.y
            + pal(t + 0.5, uGA[3], uGA[4].rgb, uGA[5].rgb, uGA[6].rgb) * f.z * uGA[4].w;
  vec3 colB = pal(t, uGB[3], uGB[4].rgb, uGB[5].rgb, uGB[6].rgb) * f.y
            + pal(t + 0.5, uGB[3], uGB[4].rgb, uGB[5].rgb, uGB[6].rgb) * f.z * uGB[4].w;
  vec3 col = mix(colA, colB, uMorph) * 1.6;

  // colour chain (as in the bold shader)
  col = finishColor(col * uFxA.x * uBright, uFxA.y);
  col += (hash(vUv * 1000.0 + fract(uTime)) - 0.5) * uFxD.y * 0.25;
  col += vec3(uFxC.w);
  col *= 1.0 - uFxD.x;
  vec2 v = (uv - 0.5) * vec2(uAspect, 1.0);
  col *= 1.0 - uFxD.w * smoothstep(0.35, 1.2, length(v) / max(uAspect, 1.0) * 1.6);
  fragColor = vec4(col, 1.0);
}`;
