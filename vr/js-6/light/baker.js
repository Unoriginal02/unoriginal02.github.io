// Iluminación global trazada con rayos en la propia GPU y guardada en texturas.
//
// Para cada punto de la superficie se mide de verdad cuánto cielo ve, si le da el sol, cuánta
// luz le llega de las lámparas y cuánta rebota en lo que tiene alrededor. Va por pasadas: la
// primera imagen sale en una fracción de segundo y se va afinando sola sin parar el visor.
// Como el resultado son texturas, dentro de las gafas cuesta lo mismo que no tener luz.

import * as THREE from '../lib.js';
import { quadVS } from './sky.js';
import { Spots, LAMPS, LAMPS_AT } from './spots.js';

export const TRACE = /* glsl */`
  precision highp float; precision highp int; precision highp sampler2D; precision highp usampler2D;
  uniform usampler2D tNodes; uniform sampler2D tTris, tLm, tAlbedo;
  uniform float uEps; uniform vec3 uLo, uStep3;
  vec4 at(sampler2D s, int i) { return texelFetch(s, ivec2(i & 2047, i >> 11), 0); }
  struct Hit { float t; int tri; vec3 bc; float side; vec3 g; };

  /** Coordenadas en el atlas del punto tocado. x > 2 = cara sin luz propia. */
  vec2 hitLm(Hit h) {
    vec4 a = at(tLm, h.tri * 3), b = at(tLm, h.tri * 3 + 1), c = at(tLm, h.tri * 3 + 2);
    vec2 p = h.side > 0.0 ? a.xy : a.zw, q = h.side > 0.0 ? b.xy : b.zw, r = h.side > 0.0 ? c.xy : c.zw;
    if (p.x < 0.0) return -(h.bc.x > h.bc.y && h.bc.x > h.bc.z ? p : h.bc.y > h.bc.z ? q : r);
    return p * h.bc.x + q * h.bc.y + r * h.bc.z;
  }

  /** Por dónde entra y sale el rayo de una caja. */
  vec2 slab(uvec4 b, vec3 k, vec3 c) {
    vec3 t0 = vec3(b.x & 65535u, b.x >> 16u, b.y & 65535u) * k + c, t1 = vec3(b.y >> 16u, b.z & 65535u, b.z >> 16u) * k + c, lo = min(t0, t1), hi = max(t0, t1);
    return vec2(max(max(lo.x, lo.y), max(lo.z, 0.0)), min(min(hi.x, hi.y), hi.z) * 1.0000005);
  }
  bool trace(vec3 o, vec3 d, float tmax, bool any, out Hit h) {
    d += vec3(lessThan(abs(d), vec3(1e-7))) * 1e-7;
    vec3 inv = 1.0 / d, k = uStep3 * inv, c = (uLo - o) * inv;
    uint stack[40]; int sp = 0; uint node = 0u; h.t = tmax; h.tri = -1;
    for (int guard = 0; guard < 4096; guard++) {
      if ((node >> 31u) == 0u) {
        int at2 = int(node) * 2; ivec2 p = ivec2(at2 & 2047, at2 >> 11);
        uvec4 a = texelFetch(tNodes, p, 0), b = texelFetch(tNodes, p + ivec2(1, 0), 0);
        vec2 ta = slab(a, k, c), tb = slab(b, k, c);
        bool ha = ta.x <= min(ta.y, h.t), hb = tb.x <= min(tb.y, h.t);
        if (ha && hb) { bool first = ta.x <= tb.x; stack[sp++] = first ? b.w : a.w; node = first ? a.w : b.w; continue; }
        if (ha) { node = a.w; continue; }
        if (hb) { node = b.w; continue; }
      } else {
        for (int i = int(node & 0x7fffffffu); ; i++) {
          vec4 v0 = at(tTris, i * 3), e1 = at(tTris, i * 3 + 1); vec3 e2 = at(tTris, i * 3 + 2).xyz;
          vec3 g = cross(e1.xyz, e2); float det = -dot(d, g);
          if (det != 0.0) {
            float q = 1.0 / det; vec3 s = o - v0.xyz, m = cross(s, d);
            float u = dot(e2, m) * q, v = -dot(e1.xyz, m) * q, t = dot(s, g) * q;
            if (t > 0.0 && t < h.t && u >= -1e-6 && v >= -1e-6 && u + v <= 1.000001) {
              Hit n = Hit(t, i, vec3(1.0 - u - v, u, v), sign(det), g); bool solid = true;
              if (v0.w > 0.5) { vec2 lm = hitLm(n); solid = lm.x >= 2.0 || textureLod(tAlbedo, lm, 0.0).a >= 0.5; }
              if (solid) { h = n; if (any) return true; }
            }
          }
          if (e1.w > 0.5) break;
        }
      }
      if (sp == 0) break;
      node = stack[--sp];
    }
    return h.tri >= 0;
  }

  vec3 unoct(vec2 e) { vec3 v = vec3(e, 1.0 - abs(e.x) - abs(e.y)); float t = max(-v.z, 0.0); v.x += v.x >= 0.0 ? -t : t; v.y += v.y >= 0.0 ? -t : t; return normalize(v); }
  uvec2 pcg(uvec2 v) { v = v * 1664525u + 1013904223u; v.x += v.y * 1664525u; v.y += v.x * 1664525u; v ^= v >> 16u; v.x += v.y * 1664525u; v.y += v.x * 1664525u; v ^= v >> 16u; return v; }
  vec2 jitter(ivec2 p, int k) { return vec2(pcg(uvec2(p) + uvec2(k * 7919, k * 104729)) >> 8u) / 16777216.0; }
  // Los texels vecinos se reparten las direcciones en vez de sortearlas: al filtrar, cada uno
  // aprovecha los rayos de los de al lado y bastan muchos menos para la misma limpieza.
  int hilbert(ivec2 p) { int d = 0; p &= 63; for (int s = 32; s > 0; s >>= 1) { int x = (p.x & s) > 0 ? 1 : 0, y = (p.y & s) > 0 ? 1 : 0; d += s * s * ((3 * x) ^ y); if (y == 0) { if (x == 1) p = 63 - p; p = p.yx; } } return d; }
  vec2 spread(ivec2 p, int k) { return fract(vec2(k) * vec2(0.3819660, 0.7236068) + float(hilbert(p + ivec2(k * 23, k * 41))) * vec2(0.4142135623730951, 0.7320508075688772)); }
  vec2 seq(vec2 s, int n) { return fract(s + float(n) * vec2(0.7548776662466927, 0.5698402909980532)); }
  mat3 basis(vec3 n) { float s = n.z >= 0.0 ? 1.0 : -1.0, a = -1.0 / (s + n.z), b = n.x * n.y * a; return mat3(vec3(1.0 + s * n.x * n.x * a, s * b, -s * n.x), vec3(b, s + n.y * n.y * a, -n.y), n); }
`;

// Posición y normal de cada texel del atlas.
export const surfaceVS = /* glsl */`
  precision highp float;
  in vec3 position, normal; in vec2 lm; in vec2 uv; in vec3 color;
  uniform vec2 uShift, uOrigin; uniform float uSpan, uPoint, uPointSize;
  out vec3 vP, vN; out vec2 vUv; out vec3 vC;
  void main() {
    vP = position; vN = normal; vUv = uv; vC = color;
    bool sample1 = lm.x < 0.0;
    if (sample1 != (uPoint == 1.0)) { gl_Position = vec4(3.0, 3.0, 3.0, 1.0); gl_PointSize = 0.0; return; }
    vec2 p = ((sample1 ? -lm : lm + uShift) - uOrigin) / uSpan;
    gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0); gl_PointSize = uPointSize;
  }`;
const surfaceFS = /* glsl */`
  precision highp float;
  in vec3 vP, vN; uniform float uPoint, uTexel;
  layout(location = 0) out vec4 oP; layout(location = 1) out vec4 oN;
  vec2 oct(vec3 n) { n /= abs(n.x) + abs(n.y) + abs(n.z); return n.z >= 0.0 ? n.xy : (1.0 - abs(n.yx)) * vec2(n.x >= 0.0 ? 1.0 : -1.0, n.y >= 0.0 ? 1.0 : -1.0); }
  void main() {
    vec3 n = normalize(vN), g = n; float w = uTexel;
    if (uPoint < 0.5) { vec3 x = dFdx(vP), y = dFdy(vP), c = cross(x, y); float l = length(c); if (l > 0.0) { g = c / l; if (dot(g, n) < 0.0) g = -g; } w = max(length(x), length(y)); }
    oP = vec4(vP, max(w, 1e-9)); oN = vec4(oct(n), oct(g));
  }`;
const albedoFS = /* glsl */`
  precision highp float;
  in vec2 vUv; in vec3 vC; uniform vec4 uColor; uniform vec3 uEmissive; uniform sampler2D tMap, tEmissive; uniform mat3 uMapM, uEmM;
  uniform float uHasMap, uHasEm, uHasColor; layout(location = 0) out vec4 oA; layout(location = 1) out vec4 oE;
  void main() {
    vec4 a = uColor;
    if (uHasMap > 0.5) a *= texture(tMap, (uMapM * vec3(vUv, 1.0)).xy);
    if (uHasColor > 0.5) a.rgb *= vC;
    vec3 e = uEmissive; if (uHasEm > 0.5) e *= texture(tEmissive, (uEmM * vec3(vUv, 1.0)).xy).rgb;
    oA = vec4(sqrt(clamp(a.rgb, 0.0, 0.92)), a.a); oE = vec4(e, 1.0);
  }`;

const SUN = /* glsl */`
  ${TRACE}
  uniform sampler2D tPos, tNrm, tLo; uniform vec3 uSun; uniform float uRadius; uniform int uCount, uScale; uniform ivec2 uSeed;
  out vec4 color;
  vec3 side(ivec2 p, ivec2 o, ivec2 lim, vec4 P) {
    ivec2 q = p + o; if (any(lessThan(q, ivec2(0))) || any(greaterThan(q, lim))) return vec3(0.0);
    vec4 Q = texelFetch(tPos, q, 0); vec3 d = Q.xyz - P.xyz; float l = length(d); return Q.w > 0.0 && l > P.w * 0.8 && l < P.w * 1.6 ? d : vec3(0.0);
  }
  void main() {
    ivec2 p = ivec2(gl_FragCoord.xy); vec4 P = texelFetch(tPos, p, 0);
    if (P.w == 0.0) { color = vec4(0.0); return; }
    vec4 en = texelFetch(tNrm, p, 0); vec3 N = unoct(en.xy), G = unoct(en.zw);
    if (dot(G, uSun) <= 0.0 || dot(N, uSun) <= 0.0) { color = vec4(0.0); return; }
    // Lejos del borde de una sombra basta con la pasada gruesa: los rayos se gastan en el borde.
    if (uScale > 1) {
      ivec2 c = (p + uSeed) / uScale; float lo = 1.0, hi = 0.0; ivec2 mx = textureSize(tLo, 0) - 1;
      for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) { float v = texelFetch(tLo, clamp(c + ivec2(x, y), ivec2(0), mx), 0).r; lo = min(lo, v); hi = max(hi, v); }
      if (lo == hi) { color = vec4(lo, 0.0, 0.0, 1.0); return; }
    }
    // Se reparten las muestras por toda la superficie del texel: bordes de sombra sin escalones.
    // En el canto de una cara no se sale de ella: si no, se colaría el sol del otro lado.
    ivec2 lim = textureSize(tPos, 0) - 1;
    vec3 xp = side(p, ivec2(1, 0), lim, P), xm = side(p, ivec2(-1, 0), lim, P), yp = side(p, ivec2(0, 1), lim, P), ym = side(p, ivec2(0, -1), lim, P);
    mat3 B = basis(uSun); vec2 r = spread(p + uSeed, 1), q = spread(p + uSeed, 2); float lit = 0.0; Hit h;
    for (int i = 0; i < uCount; i++) {
      vec2 a = seq(r, i), b = seq(q, i) - 0.5; float m = sqrt(a.x) * uRadius, f = a.y * 6.2831853;
      vec3 d = normalize(uSun + B[0] * (m * cos(f)) + B[1] * (m * sin(f)));
      if (dot(G, d) <= 0.0) continue;
      if (!trace(P.xyz + (b.x > 0.0 ? xp : xm) * abs(b.x) + (b.y > 0.0 ? yp : ym) * abs(b.y) + G * uEps, d, 1e9, true, h)) lit += 1.0;
    }
    color = vec4(lit / float(uCount), 0.0, 0.0, 1.0);
  }`;

const GATHER = /* glsl */`
  ${TRACE}
  precision highp sampler2DShadow; ${LAMPS} ${LAMPS_AT}
  uniform sampler2D tPos, tNrm, tAcc, tAcc2, tLight, tSunVis, tSky, tEmit;
  uniform vec3 uSun, uSunE; uniform float uAoR, uSpan, uHasEmit; uniform int uCount, uIndex, uBounce;
  // Además de la luz media se guarda la media de sus cuadrados: de ahí sale cuánto ruido queda en cada punto.
  layout(location = 0) out vec4 color; layout(location = 1) out vec4 square;
  vec3 skyAt(vec3 d) { return textureLod(tSky, vec2(atan(d.z, d.x) * 0.15915494 + 0.5, asin(clamp(d.y, -1.0, 1.0)) * 0.31830989 + 0.5), 0.0).rgb; }
  // El ojo se adapta al azul del cielo: sin esto las sombras salen de color marino.
  vec3 soften(vec3 c) { return mix(c, vec3(dot(c, vec3(0.2126, 0.7152, 0.0722))), 0.5); }
  void main() {
    ivec2 p = ivec2(gl_FragCoord.xy); vec4 P = texelFetch(tPos, p, 0);
    square = vec4(0.0); if (P.w == 0.0) { color = vec4(0.0); return; }
    vec4 en = texelFetch(tNrm, p, 0); vec3 N = unoct(en.xy), G = unoct(en.zw), o = P.xyz + G * uEps;
    mat3 B = basis(N); vec2 r = spread(p, 0), r2 = spread(p, 1); vec4 sum = vec4(0.0); float sq = 0.0; Hit h;
    for (int i = 0; i < uCount; i++) {
      vec3 was = sum.rgb; int n = uIndex + i; vec2 a = seq(r, n); float m = sqrt(a.x), f = a.y * 6.2831853;
      vec3 d = normalize(B[0] * (m * cos(f)) + B[1] * (m * sin(f)) + N * sqrt(1.0 - a.x));
      float below = dot(d, G); if (below < 0.0) d -= 2.0 * below * G;
      if (trace(o, d, uSpan, false, h)) {
        vec2 lm = hitLm(h);
        float k = clamp(h.t / uAoR, 0.0, 1.0); sum.a += k * (2.0 - k);
        if (uBounce == 1) {
          if (lm.x < 2.0) {
            vec3 c = textureLod(tAlbedo, lm, 0.0).rgb, g = normalize(h.g) * h.side;
            vec3 L = textureLod(tLight, lm, 0.0).rgb + uSunE * textureLod(tSunVis, lm, 0.0).r * max(dot(g, uSun), 0.0) + lampsAt(o + d * h.t, g);
            sum.rgb += c * c * L;
            if (uHasEmit > 0.5) sum.rgb += textureLod(tEmit, lm, 0.0).rgb;
          }
        }
      } else { sum.rgb += soften(skyAt(d)); sum.a += 1.0; }
      float l = min(dot(sum.rgb - was, vec3(0.3333)), 200.0); sq += l * l;
    }
    vec4 prev = uIndex > 0 ? texelFetch(tAcc, p, 0) : vec4(0.0);
    square = vec4(((uIndex > 0 ? texelFetch(tAcc2, p, 0).r : 0.0) * float(uIndex) + sq) / float(uIndex + uCount), 0.0, 0.0, 1.0);
    color = (prev * float(uIndex) + sum) / float(uIndex + uCount);
  }`;

// Detecta los texels enterrados: el suelo que sigue por debajo de un muro, la cara de un pilar
// pegada a otra. Dan negro pegando a zonas con luz, y al interpolar ensuciarían la junta.
const BURY = /* glsl */`
  precision highp float; precision highp int; precision highp sampler2D;
  uniform sampler2D tIn, tSq, tPos, tNrm; uniform float uN; layout(location = 0) out vec4 color; layout(location = 1) out vec4 noise;
  void main() {
    ivec2 p = ivec2(gl_FragCoord.xy), lim = textureSize(tIn, 0) - 1; vec4 P = texelFetch(tPos, p, 0), c = texelFetch(tIn, p, 0); noise = vec4(0.0);
    if (P.w > 0.0) {
      vec4 n = texelFetch(tNrm, p, 0); float l = dot(c.rgb, vec3(0.3333)), m = 0.0, s = 0.0, w = 0.0;
      for (int y = -3; y <= 3; y++) for (int x = -3; x <= 3; x++) {
        ivec2 q = p + ivec2(x, y); if (any(lessThan(q, ivec2(0))) || any(greaterThan(q, lim))) continue;
        vec4 Q = texelFetch(tPos, q, 0), o = texelFetch(tNrm, q, 0);
        if (Q.w == 0.0 || distance(Q.xyz, P.xyz) > P.w * 5.0 || abs(o.x - n.x) + abs(o.y - n.y) > 0.12) continue;
        vec4 v = texelFetch(tIn, q, 0); float k = dot(v.rgb, vec3(0.3333)); if (v.a > -0.6) m = max(m, k);
        s += max(0.0, texelFetch(tSq, q, 0).r - k * k); w += 1.0;
      }
      noise.r = sqrt(s / max(w, 1.0) / uN);
      if (l < m * (c.a < 0.7 ? 0.28 : 0.02)) c.a = -1.0;
    }
    color = c;
  }`;

// ¿Hay algo en medio? La pared por encima de una mesa y por debajo son vecinas, pero no comparten luz.
// El modelo no cambia, así que se mira una sola vez y se apunta: un bit por vecino, solo hacia un lado.
const SIDE = 'int side(int x, int y) { return y == 0 ? x - 1 : 4 + (y - 1) * 5 + x; }';
const APART = /* glsl */`
  ${TRACE}
  uniform sampler2D tPos, tNrm; out uvec4 color; ${SIDE}
  void main() {
    ivec2 p = ivec2(gl_FragCoord.xy), lim = textureSize(tPos, 0) - 1; vec4 P = texelFetch(tPos, p, 0); color = uvec4(0u); if (P.w == 0.0) return;
    vec4 n = texelFetch(tNrm, p, 0); vec3 o = P.xyz + unoct(n.zw) * P.w * 0.35; Hit h;
    for (int s = 0; s < 4; s++) for (int y = 0; y <= 2; y++) for (int x = -2; x <= 2; x++) {
      if (y == 0 && x <= 0) continue; ivec2 q = p + ivec2(x, y) * (1 << s); if (any(lessThan(q, ivec2(0))) || any(greaterThan(q, lim))) continue;
      vec4 Q = texelFetch(tPos, q, 0); if (Q.w == 0.0 || distance(Q.xyz, P.xyz) > P.w * float(1 << s) * 3.2) continue;
      vec4 m = texelFetch(tNrm, q, 0); if (abs(m.x - n.x) + abs(m.y - n.y) > 0.12) continue;
      if (trace(o, Q.xyz - P.xyz, 1.0, true, h)) { uint b = 1u << uint(side(x, y) + (s & 1) * 12); if (s < 2) color.x |= b; else color.y |= b; }
    }
  }`;

// Filtro que respeta esquinas: solo mezcla texels del mismo plano y realmente contiguos.
const FILTER = (rays) => /* glsl */`
  precision highp float; precision highp int; precision highp sampler2D; precision highp usampler2D;
  uniform sampler2D tIn, tNoise, tPos, tNrm; uniform int uStep; uniform float uSigma, uFine, uSigmaA; out vec4 color;
  ${rays ? `uniform usampler2D tApart; uniform int uApart;
  ${SIDE}
  bool apart(ivec2 p, ivec2 q, int x, int y) { if (uApart == 0) return false; bool back = y < 0 || (y == 0 && x < 0); uvec2 m = texelFetch(tApart, back ? q : p, 0).rg; return (((uStep < 4 ? m.x : m.y) >> uint(side(back ? -x : x, back ? -y : y) + (uStep == 2 || uStep == 8 ? 12 : 0))) & 1u) == 1u; }` : 'bool apart(ivec2 p, ivec2 q, int x, int y) { return false; }'}
  void main() {
    ivec2 p = ivec2(gl_FragCoord.xy), lim = textureSize(tIn, 0) - 1; vec4 P = texelFetch(tPos, p, 0);
    if (P.w == 0.0) { color = vec4(0.0); return; }
    vec4 c = texelFetch(tIn, p, 0), n = texelFetch(tNrm, p, 0), s = c; float w = 1.0;
    // Un texel enterrado (muros que se tocan) no tiene luz propia: toma la de sus vecinos vistos.
    bool buried = c.a < -0.6; vec4 far = vec4(0.0); float fw = 0.0; if (buried) { s = vec4(0.0); w = 0.0; }
    float lc = dot(c.rgb, vec3(0.3333)), reach = P.w * float(uStep) * 3.2, own = uFine * texelFetch(tNoise, p, 0).r + 1e-5;
    const float K[3] = float[3](1.0, 0.6667, 0.1667);
    for (int y = -2; y <= 2; y++) for (int x = -2; x <= 2; x++) {
      if (x == 0 && y == 0) continue;
      ivec2 q = p + ivec2(x, y) * uStep; if (any(lessThan(q, ivec2(0))) || any(greaterThan(q, lim))) continue;
      vec4 Q = texelFetch(tPos, q, 0); if (Q.w == 0.0 || distance(Q.xyz, P.xyz) > reach) continue;
      vec4 m = texelFetch(tNrm, q, 0); if (abs(m.x - n.x) + abs(m.y - n.y) > 0.12) continue;
      vec4 v = texelFetch(tIn, q, 0); if (v.a < -0.6) continue; float lv = dot(v.rgb, vec3(0.3333));
      float k = K[abs(x)] * K[abs(y)];
      if (buried) { float r2 = float(x * x + y * y); k = pow(r2, -8.0); if (apart(p, q, x, y)) { far += v * k; fw += k; continue; } }
      else k *= uFine > 0.0 ? exp(-abs(lv - lc) / own - abs(v.a - c.a) / uSigmaA) : exp(-abs(lv - lc) / (uSigma * (0.5 * (lv + lc)) + 1e-5) - abs(v.a - c.a) / (uSigma * 0.5 + 1e-5));
      if (!buried && k > 0.01 && abs(lv - lc) > 0.04 * (lv + lc) && apart(p, q, x, y)) continue;
      s += v * k; w += k;
    }
    color = w > 0.0 ? s / w : fw > 0.0 ? far / fw : c;
  }`;

// Pasa el sol a su sitio definitivo rellenando los texels enterrados con los vecinos vistos.
const COPY = /* glsl */`
  precision highp float; precision highp int; uniform sampler2D tIn, tMask; uniform ivec2 uOffset; uniform int uScale, uFlat; out vec4 color;
  bool seen(ivec2 p) { return texelFetch(tMask, (p + uOffset) / uScale, 0).r < 0.5; }
  void main() {
    ivec2 p = ivec2(gl_FragCoord.xy) - (uFlat == 1 ? ivec2(0) : uOffset), lim = textureSize(tIn, 0) - 1; float v = texelFetch(tIn, p, 0).r;
    if (!seen(p)) {
      float s = 0.0, w = 0.0;
      for (int y = -4; y <= 4; y++) for (int x = -4; x <= 4; x++) {
        ivec2 q = p + ivec2(x, y); if (any(lessThan(q, ivec2(0))) || any(greaterThan(q, lim)) || !seen(q)) continue;
        float k = pow(float(x * x + y * y), -6.0); s += texelFetch(tIn, q, 0).r * k; w += k;
      }
      if (w > 0.0) v = s / w;
    } else if (uScale > 1) {
      // Cada texel del borde lleva su propio error y el borde queda mordido: se promedia con los de al lado.
      float a = 1.0, b = 0.0; for (int i = 0; i < 9; i++) { float t = texelFetch(tIn, clamp(p + ivec2(i % 3 - 1, i / 3 - 1) * 2, ivec2(0), lim), 0).r; a = min(a, t); b = max(b, t); }
      if (a != b) {
        const float K[3] = float[3](6.0, 4.0, 1.0); float s = 0.0, w = 0.0;
        for (int y = -2; y <= 2; y++) for (int x = -2; x <= 2; x++) { ivec2 q = p + ivec2(x, y); if (any(lessThan(q, ivec2(0))) || any(greaterThan(q, lim)) || !seen(q)) continue; float k = K[abs(x)] * K[abs(y)]; s += texelFetch(tIn, q, 0).r * k; w += k; }
        v = s / w;
      }
    }
    color = vec4(v, 0.0, 0.0, 1.0);
  }`;
const MASK = `precision highp float; uniform sampler2D tIn, tPos; out vec4 color; void main() { ivec2 p = ivec2(gl_FragCoord.xy); color = vec4(texelFetch(tPos, p, 0).w == 0.0 || texelFetch(tIn, p, 0).a < -0.6 ? 1.0 : 0.0, 0.0, 0.0, 1.0); }`;

// Desplazamientos con los que se pinta el atlas: el primero es el centro, que manda; los demás solo
// rellenan el borde de cada trozo para que el filtrado no lea vacío. La prueba de profundidad
// descarta de entrada los píxeles ya pintados, así que esas otras pasadas salen casi gratis.
const SHIFTS = [[0, 0], [0, .5], [0, -.5], [.5, 0], [-.5, 0], [.5, .5], [-.5, .5], [.5, -.5], [-.5, -.5], [0, 1], [0, -1], [1, 0], [-1, 0], [1, 1], [-1, 1], [1, -1], [-1, -1]];
export const ONCE = { depthTest: true, depthWrite: true, depthFunc: THREE.LessDepth };

export const QUALITY = {
  high: { atlas: 2048, sun: 4, sunRays: 24, final: 32, stages: 5 },
  medium: { atlas: 2048, sun: 2, sunRays: 16, final: 24, stages: 5 },
  low: { atlas: 1024, sun: 2, sunRays: 12, final: 24, stages: 5 },
};

export const raw = (vertexShader, fragmentShader, uniforms, extra) => new THREE.RawShaderMaterial({
  glslVersion: THREE.GLSL3, vertexShader, fragmentShader, uniforms, depthTest: false, depthWrite: false, blending: THREE.NoBlending, side: THREE.DoubleSide, ...extra });
export const rawQuadVS = `precision highp float; in vec3 position; in vec2 uv; ${quadVS}`;
export const U = (value) => ({ value });

/** Contornos de las caras finas o con puntas agudas, donde no cae ningún píxel del mapa de luz: sin ellos saldrían en negro. */
function slivers(geometry, R) {
  const l = geometry.attributes.lm, ix = geometry.index?.array, out = []; if (!ix) return null;
  for (let t = 0; t < ix.length; t += 3) {
    const a = ix[t], b = ix[t + 1], c = ix[t + 2], ax = l.getX(a), ay = l.getY(a); if (ax < 0) continue;
    const ux = (l.getX(b) - ax) * R, uy = (l.getY(b) - ay) * R, vx = (l.getX(c) - ax) * R, vy = (l.getY(c) - ay) * R;
    const long = Math.sqrt(Math.max(ux * ux + uy * uy, vx * vx + vy * vy, (ux - vx) ** 2 + (uy - vy) ** 2));
    if (long < 1.5 || Math.abs(ux * vy - uy * vx) < long * Math.max(2.5, long * 0.5)) out.push(a, b, b, c, c, a);
  }
  return out.length ? new Uint32Array(out) : null;
}

/** Reparte caras, líneas o puntos (k índices cada uno) entre las n × n ventanas del atlas: cada ventana pinta solo lo suyo. */
function bin(source, k, n, R, index = source.index?.array) {
  const l = source.attributes.lm, total = index ? index.length : l.count, pad = 2 / R, start = new Uint32Array(n * n + 1); let out = null;
  for (let pass = 0; pass < 2; pass++) {
    for (let t = 0; t < total; t += k) {
      let x0 = 9, y0 = 9, x1 = -9, y1 = -9; const point = l.getX(index ? index[t] : t) < 0; if (point !== (k === 1 && !index)) continue;
      for (let e = 0; e < k; e++) { const v = index ? index[t + e] : t, x = Math.abs(l.getX(v)), y = Math.abs(l.getY(v)); if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
      const X1 = Math.min(n - 1, Math.floor((x1 + pad) * n)), Y1 = Math.min(n - 1, Math.floor((y1 + pad) * n));
      for (let y = Math.max(0, Math.floor((y0 - pad) * n)); y <= Y1; y++) for (let x = Math.max(0, Math.floor((x0 - pad) * n)); x <= X1; x++) {
        const c = y * n + x; if (!pass) start[c + 1]++; else { let w = start[c]; for (let e = 0; e < k; e++) out[w++] = index ? index[t + e] : t; start[c] = w; }
      }
    }
    if (!pass) { for (let c = 0; c <= n * n; c++) { start[c] *= k; if (c) start[c] += start[c - 1]; } out = new Uint32Array(start[n * n]); }
  }
  start.copyWithin(1, 0, n * n); start[0] = 0;
  if (!out.length) return null;
  const g = new THREE.BufferGeometry(); for (const a in source.attributes) g.setAttribute(a, source.attributes[a]); g.setIndex(new THREE.BufferAttribute(out, 1)); g.userData.start = start; return g;
}

const none = () => { const t = new THREE.DataTexture(new Uint32Array(2), 1, 1, THREE.RGIntegerFormat, THREE.UnsignedIntType); t.internalFormat = 'RG32UI'; t.needsUpdate = true; return t; };

export class Baker {
  constructor(renderer) {
    this.renderer = renderer;
    this.gl = renderer.getContext();
    this.cam = new THREE.Camera();
    this.tri = new THREE.Mesh(new THREE.PlaneGeometry(2, 2)); this.tri.frustumCulled = false;
    this.budget = 1.5e6; this.cap = 6e7; this.fences = []; this.last = 0; this.pace = 17; this.job = null; this.dirty = null; this.quick = false;
    this.progress = 1; this.onUpdate = () => {}; this.textures = { light: null, sun: null };
    const trace = { tNodes: U(null), tTris: U(null), tLm: U(null), tAlbedo: U(null), uEps: U(1e-4), uLo: U(new THREE.Vector3()), uStep3: U(new THREE.Vector3()) };
    this.shared = trace; const rays = new.target === Baker; this.spots = new Spots(renderer, rays);
    this.mSurface = raw(surfaceVS, surfaceFS, { uShift: U(new THREE.Vector2()), uOrigin: U(new THREE.Vector2()), uSpan: U(1), uPoint: U(0), uPointSize: U(1), uTexel: U(0.01) }, ONCE);
    this.mSun = raw(rawQuadVS, SUN, { ...trace, tPos: U(null), tNrm: U(null), uSun: U(new THREE.Vector3()), uRadius: U(0.005), uCount: U(4), uSeed: U(new THREE.Vector2()), tLo: U(null), uScale: U(1) });
    this.mGather = raw(rawQuadVS, GATHER, { ...trace, tPos: U(null), tNrm: U(null), tAcc: U(null), tAcc2: U(null), tLight: U(null), tSunVis: U(null), tSky: U(null), tEmit: U(null),
      uSun: U(new THREE.Vector3()), uSunE: U(new THREE.Color()), uAoR: U(1), uSpan: U(1e6), uHasEmit: U(0), uCount: U(1), uIndex: U(0), uBounce: U(1), ...this.spots.uniforms });
    this.mFilter = raw(rawQuadVS, FILTER(rays), { ...(rays ? { tApart: U(this.none = none()), uApart: U(0) } : {}), tIn: U(null), tNoise: U(null), uFine: U(0), uSigmaA: U(1), tPos: U(null), tNrm: U(null), uStep: U(1), uSigma: U(1) });
    this.mBury = raw(rawQuadVS, BURY, { tIn: U(null), tSq: U(null), uN: U(1), tPos: U(null), tNrm: U(null) });
    if (rays) this.mApart = raw(rawQuadVS, APART, { ...trace, tPos: U(null), tNrm: U(null) });
    this.mCopy = raw(rawQuadVS, COPY, { tIn: U(null), tMask: U(null), uOffset: U(new THREE.Vector2()), uScale: U(1), uFlat: U(0) });
    this.mMask = raw(rawQuadVS, MASK, { tIn: U(null), tPos: U(null) });
    // Los programas se compilan aparte mientras se descarga el modelo, sin congelar la página.
    this.mAlbedo = this.albedoMaterial({}); this.compiled = false; this.shifts = SHIFTS; this.fine = { gain: 4, fade: 0.5, steps: [1, 2, 4, 8] };
    if (new.target === Baker) this.warm([this.mSurface, this.mAlbedo, this.mSun, this.mGather, this.mFilter, this.mBury, this.mCopy, this.mMask, this.mApart]);
  }

  warm(list, draw = false) { const s = new THREE.Scene(); for (const m of list) s.add(new THREE.Mesh(this.tri.geometry, m)); this.renderer.compileAsync(s, this.cam).then(() => {
      // La gráfica termina de preparar cada programa la primera vez que pinta con él: mejor ahora que a mitad de un paseo.
      if (draw) { const t = new THREE.WebGLRenderTarget(1, 1); this.guarded(() => { this.renderer.setRenderTarget(t); for (const o of s.children) { o.frustumCulled = false; this.renderer.render(o, this.cam); } }); t.dispose(); } this.compiled = true;
    }); }

  target(w, type, format, linear, count = 1, depthBuffer = false) {
    const f = linear ? THREE.LinearFilter : THREE.NearestFilter;
    const rt = new THREE.WebGLRenderTarget(w, w, { type, format, minFilter: f, magFilter: f, depthBuffer, stencilBuffer: false, generateMipmaps: false, count });
    return rt;
  }

  dispose() {
    this.job = null; this.dirty = null; this.bins = null; this.spots.dispose();
    for (const t of this.targets || []) t.dispose();
    for (const t of this.data || []) t.dispose();
    for (const g of this.pointGeos || []) g.dispose();
    this.targets = this.data = this.pointGeos = null; this.textures = { light: null, sun: null }; this.ready = false;
  }

  /** @param prep salida de prepare() · @param parts [{ geometry, material }] ya con el atributo lm */
  setScene(prep, parts, quality) {
    this.dispose();
    this.q = quality; this.prep = prep; this.parts = parts;
    const R = this.R = prep.atlas, max = this.renderer.capabilities.maxTextureSize;
    const H = this.H = Math.min(max, 8192, R * quality.sun);
    const W = 2048, tex = (a) => { const t = new THREE.DataTexture(a, W, a.length / 4 / W, THREE.RGBAFormat, THREE.FloatType); t.needsUpdate = true; return t; };
    const nodes = new THREE.DataTexture(prep.gpu.nodes, W, prep.gpu.nodes.length / 4 / W, THREE.RGBAIntegerFormat, THREE.UnsignedIntType); nodes.internalFormat = 'RGBA32UI'; nodes.needsUpdate = true;
    this.data = [nodes, tex(prep.gpu.tris), tex(prep.gpu.lms)];
    const s = this.shared; s.uLo.value.fromArray(prep.gpu.lo); s.uStep3.value.fromArray(prep.gpu.step); prep.gpu = null; [s.tNodes.value, s.tTris.value, s.tLm.value] = this.data; s.uEps.value = prep.diag * 5e-5;
    const F = THREE.FloatType, HF = THREE.HalfFloatType, B = THREE.UnsignedByteType, C = THREE.RGBAFormat;
    this.surf = this.target(R, F, C, false, 2, true); this.surf.textures[1].type = HF;
    this.albedo = this.target(R, B, C, true, 2, true); this.albedo.textures[1].type = HF;
    this.acc = [this.target(R, F, C, false, 2), this.target(R, F, C, false, 2)];
    this.pp = [this.target(R, HF, C, true), this.target(R, HF, C, true), this.target(R, HF, C, true)];
    this.sunLo = this.target(R, B, THREE.RedFormat, true); this.mask = this.target(R, B, THREE.RedFormat, false); this.buried = this.target(R, HF, C, false, 2);
    for (const t of [...this.acc, this.buried]) { t.textures[1].type = HF; t.textures[1].format = THREE.RedFormat; } this.sunHi = this.target(H, B, THREE.RedFormat, true);
    this.tileSize = Math.min(1024, H);
    this.tileSurf = this.target(this.tileSize, F, C, false, 2, true); this.tileSurf.textures[1].type = HF;
    this.targets = [this.surf, this.albedo, ...this.acc, ...this.pp, this.sunLo, this.sunHi, this.tileSurf, this.mask, this.buried];
    this.collect(parts, R);
    this.guarded(() => {
      this.surface(this.surf, 0, 0, 1, R, 1);
      for (const t of this.pp) { this.renderer.setRenderTarget(t); this.renderer.clear(); }
    });
    this.setAlbedo();
    this.apart = null; this.mFilter.uniforms.tApart.value = this.none; this.mFilter.uniforms.uApart.value = 0;
    this.mFilter.uniforms.tPos.value = this.surf.textures[0]; this.mFilter.uniforms.tNrm.value = this.surf.textures[1];
    this.textures = { light: this.pp[0].texture, sun: this.sunLo.texture };
    this.ready = this.fresh = true; this.quick = false;
  }

  /** Las mismas caras tres veces: como superficie, como puntos (muestras por vértice) y como contornos finos. */
  collect(parts, R) {
    this.stage = new THREE.Scene(); this.points = new THREE.Scene(); this.lines = new THREE.Scene(); this.pointGeos = [];
    for (const { geometry } of parts) {
      const m = new THREE.Mesh(geometry, this.mSurface); m.frustumCulled = false; this.stage.add(m);
      const pg = new THREE.BufferGeometry(); for (const k in geometry.attributes) pg.setAttribute(k, geometry.attributes[k]);
      const pt = new THREE.Points(pg, this.mSurface); pt.frustumCulled = false; this.points.add(pt); this.pointGeos.push(pg);
      const thin = slivers(geometry, R); if (!thin) continue;
      const lg = new THREE.BufferGeometry(); for (const k in geometry.attributes) lg.setAttribute(k, geometry.attributes[k]); lg.setIndex(new THREE.BufferAttribute(thin, 1));
      for (const ln of [new THREE.LineSegments(lg, this.mSurface), new THREE.Points(lg, this.mSurface)]) { ln.frustumCulled = false; this.lines.add(ln); } this.pointGeos.push(lg);
    }
  }

  /** Ejecuta pasadas propias sin que se entere el resto (cámara de las gafas incluida). */
  guarded(fn) {
    const r = this.renderer, rt = r.getRenderTarget(), xr = r.xr.enabled, ac = r.autoClear, sh = r.shadowMap.autoUpdate;
    const col = r.getClearColor(new THREE.Color()), al = r.getClearAlpha();
    r.xr.enabled = false; r.autoClear = false; r.shadowMap.autoUpdate = false; r.setClearColor(0, 0);
    try { return fn(); } finally { r.setRenderTarget(rt); r.xr.enabled = xr; r.autoClear = ac; r.shadowMap.autoUpdate = sh; r.setClearColor(col, al); }
  }

  /** Deja a la vista solo lo que cae en la ventana c. Devuelve false si está vacía. */
  window(c, n) {
    if (!this.bins) {
      this.bins = { stage: new THREE.Scene(), lines: new THREE.Scene(), points: new THREE.Scene() }; const { stage, lines, points } = this.bins;
      const add = (scene, Type, g) => { if (!g) return; const m = new Type(g, this.mSurface); m.frustumCulled = false; scene.add(m); this.pointGeos.push(g); };
      for (const { geometry } of this.parts) { add(stage, THREE.Mesh, bin(geometry, 3, n, this.R)); if (this.prep.vertexRows) add(points, THREE.Points, bin(geometry, 1, n, this.R, null)); }
      for (const o of this.lines.children) if (o.isLineSegments) { const g = bin(o.geometry, 2, n, this.R); add(lines, THREE.LineSegments, g); if (g) { const p = new THREE.Points(g, this.mSurface); p.frustumCulled = false; lines.add(p); } }
    }
    let any = false;
    for (const s of Object.values(this.bins)) for (const o of s.children) { const [a, b] = o.geometry.userData.start.subarray(c, c + 2); o.visible = b > a; o.geometry.setDrawRange(a, b - a); any ||= o.visible; }
    return any;
  }

  /** Pinta posiciones y normales de una ventana del atlas. */
  surface(target, ox, oy, span, px, pointSize, { stage, lines, points } = this) {
    const u = this.mSurface.uniforms, r = this.renderer;
    u.uOrigin.value.set(ox, oy); u.uSpan.value = span; u.uTexel.value = this.prep.texel; u.uPointSize.value = pointSize;
    r.setRenderTarget(target); r.clear();
    if (this.prep.vertexRows) { u.uPoint.value = 1; r.render(points, this.cam); }
    u.uPoint.value = 0;
    for (const [x, y] of this.shifts) { u.uShift.value.set(x, y).multiplyScalar(span / px); r.render(stage, this.cam); }
    if (lines.children.length) { u.uPoint.value = 2; u.uShift.value.set(0, 0); r.render(lines, this.cam); }
  }

  albedoMaterial(uniforms) { return raw(surfaceVS, albedoFS, { uShift: U(new THREE.Vector2()), uOrigin: U(new THREE.Vector2()), uSpan: U(1), uPoint: U(0), uPointSize: U(1), ...uniforms }, ONCE); }

  /** Color de cada superficie tal y como rebota la luz. Con arcilla, todo del mismo color. */
  setAlbedo(clay = null) {
    const white = this.white ||= new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1); white.needsUpdate = true;
    this.hasEmit = false;
    const mats = this.parts.map(({ geometry, material: m, ground }) => {
      const over = clay && !ground, map = over ? null : m.map, em = over ? null : m.emissiveMap;
      const c = over ? clay : m.color || white, metal = over ? 0 : (m.metalness || 0) * (m.metalnessMap ? 0.5 : 1);
      const e = over || !m.emissive ? new THREE.Color(0, 0, 0) : m.emissive.clone().multiplyScalar(m.emissiveIntensity ?? 1);
      if (e.r + e.g + e.b > 0) this.hasEmit = true;
      map?.updateMatrix?.(); em?.updateMatrix?.();
      return this.albedoMaterial({
        uColor: U(new THREE.Vector4(c.r, c.g, c.b, 1).multiplyScalar(1 - metal * 0.25).setW(1)), uEmissive: U(e), tMap: U(map || white), tEmissive: U(em || white),
        uMapM: U(map?.matrix || new THREE.Matrix3()), uEmM: U(em?.matrix || new THREE.Matrix3()), uHasMap: U(map ? 1 : 0), uHasEm: U(em ? 1 : 0), uHasColor: U(!over && geometry.attributes.color && m.vertexColors ? 1 : 0) });
    });
    this.guarded(() => {
      const r = this.renderer; r.setRenderTarget(this.albedo); r.clear();
      const list = [[this.points, 1], [this.stage, 0]];
      for (const [scene, point] of list) {
        scene.children.forEach((o, i) => { o.material = mats[i]; mats[i].uniforms.uPoint.value = point; });
        for (const [x, y] of point ? [[0, 0]] : SHIFTS) { for (const m of mats) m.uniforms.uShift.value.set(x / this.R, y / this.R); r.render(scene, this.cam); }
        scene.children.forEach((o) => { o.material = this.mSurface; });
      }
    });
    for (const m of mats) m.dispose();
    this.shared.tAlbedo.value = this.albedo.textures[0]; this.mGather.uniforms.tEmit.value = this.albedo.textures[1]; this.mGather.uniforms.uHasEmit.value = this.hasEmit ? 1 : 0;
  }

  setLight(sky, lamps, aoRadius) {
    for (const m of [this.mSun, this.mGather]) m.uniforms.uSun.value.copy(sky.dir);
    this.mSun.uniforms.uRadius.value = sky.radius;
    const u = this.mGather.uniforms;
    u.uSunE.value.copy(sky.sunE); u.tSky.value = sky.map.texture; u.uAoR.value = aoRadius;
    this.night = sky.sunE.r + sky.sunE.g + sky.sunE.b < 1e-4;
  }

  /** Algo ha cambiado. Si la vista rápida está a medias se deja acabar: así arrastrar va fluido. */
  invalidate(apply = () => {}) {
    if (!this.ready) return;
    if (this.quick) { this.dirty = apply; return; }
    apply(); this.job = this.run(); this.progress = 0;
  }

  draw(material, target, x, y, w, h) {
    this.tri.material = material; target.scissorTest = true; target.scissor.set(x, y, w, h);
    this.renderer.setRenderTarget(target); this.renderer.render(this.tri, this.cam); target.scissorTest = false;
  }

  /** Recorre la textura por trozos; cada trozo dice lo que cuesta en rayos. */
  * tiles(material, target, size, cost, y = 0) {
    while (y < size) {
      const rows = Math.max(8, Math.min(size - y, Math.ceil(this.budget / (size * cost))));
      if (size * 8 * cost > this.budget * 2) {                        // ni ocho filas caben: por columnas
        const cols = Math.max(32, Math.floor(this.budget / (8 * cost)));
        for (let x = 0; x < size; x += cols) { this.draw(material, target, x, y, Math.min(cols, size - x), Math.min(8, size - y)); yield Math.min(cols, size - x) * 8 * cost; }
        y += 8;
      } else { this.draw(material, target, 0, y, size, rows); yield size * rows * cost; y += rows; }
    }
  }

  * resolve(count, wide) {
    const F = this.mFilter.uniforms, [a, b, c] = this.pp;
    // Con pocos rayos se mezcla mucho y por igual. El resultado final se limpia según el ruido que de
    // verdad tiene cada punto: a fondo en un interior oscuro, casi nada donde la luz ya es segura.
    const { gain, fade, steps } = wide ? { gain: 0, fade: 0.8, steps: [1, 2, 4, 8] } : this.fine;
    const B = this.mBury.uniforms; B.tIn.value = this.acc[0].textures[0]; B.tSq.value = this.acc[0].textures[1]; B.uN.value = count; F.tNoise.value = this.buried.textures[1]; B.tPos.value = this.surf.textures[0]; B.tNrm.value = this.surf.textures[1];
    yield* this.tiles(this.mBury, this.buried, this.R, 0.3);
    let src = this.buried.texture, out = b, k = 1;
    for (const s of steps) {
      F.tIn.value = src; F.uStep.value = s; F.uSigma.value = 5 * k; F.uFine.value = gain * k; F.uSigmaA.value = 1.5 / Math.sqrt(count) * k; k *= fade;
      yield* this.tiles(this.mFilter, out, this.R, 0.35);
      src = out.texture; out = out === b ? c : b;
    }
    // La última textura escrita pasa a ser la visible.
    const last = out === b ? c : b; this.pp = [last, ...[a, b, c].filter(t => t !== last)];
    this.textures.light = last.texture; this.mGather.uniforms.tLight.value = last.texture; this.fresh = false; this.onUpdate();
  }

  * gather(index, count, from = 0) {
    const G = this.mGather.uniforms; G.tAcc.value = this.acc[0].textures[0]; G.tAcc2.value = this.acc[0].textures[1]; G.uIndex.value = index; G.uCount.value = count;
    yield* this.tiles(this.mGather, this.acc[1], this.R, count * (1 + 0.1 * G.uLamps.value), from);
    this.acc.reverse();
  }

  * run() {
    const { R, H, q } = this, S = this.mSun.uniforms, G = this.mGather.uniforms;
    this.quick = true;
    G.tPos.value = this.surf.textures[0]; G.tNrm.value = this.surf.textures[1]; G.tLight.value = this.pp[0].texture;
    S.tPos.value = this.surf.textures[0]; S.tNrm.value = this.surf.textures[1]; S.uCount.value = 4; S.uSeed.value.set(0, 0); S.uScale.value = 1; S.tLo.value = null;
    if (this.night) this.guardedClear(this.sunLo); else yield* this.tiles(this.mSun, this.sunLo, R, 4 * 0.5);
    G.tSunVis.value = this.sunLo.texture; this.textures.sun = this.sunLo.texture; this.onUpdate();
    yield* this.gather(0, 2); yield* this.resolve(2, true);
    this.quick = false;
    if (this.dirty) return;
    if (!this.apart) {
      const t = this.target(R, THREE.UnsignedIntType, THREE.RGIntegerFormat, false); t.texture.internalFormat = 'RG32UI'; this.targets.push(t);
      this.mApart.uniforms.tPos.value = this.surf.textures[0]; this.mApart.uniforms.tNrm.value = this.surf.textures[1]; yield* this.tiles(this.mApart, t, R, 6);
      this.apart = t; this.mFilter.uniforms.tApart.value = t.texture; this.mFilter.uniforms.uApart.value = 1;
    }
    // Cada vuelta añade un rebote más de luz sobre el resultado de la anterior.
    const bounce = function* (i) {
      const n = i === 2 || i === q.stages - 1 ? 4 : 2;      // la tercera decide además qué texels quedan enterrados
      yield* this.gather(0, n);
      yield* this.resolve(n, true);
    }.bind(this);
    for (let i = 0; i < 3; i++) { yield* bounce(i); this.progress = 0.04 * (i + 1); }
    // La sombra nítida va cuanto antes: es lo que más se nota.
    this.mMask.uniforms.tIn.value = this.buried.texture; this.mMask.uniforms.tPos.value = this.surf.textures[0];
    this.draw(this.mMask, this.mask, 0, 0, R, R); yield R * R * 0.02;
    if (!this.night) {
      const T = this.tileSize, n = H / T;
      for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
        if (!this.window(y * n + x, n)) continue;
        this.surface(this.tileSurf, x / n, y / n, 1 / n, T, H / R, this.bins); yield 2e5;
        S.tPos.value = this.tileSurf.textures[0]; S.tNrm.value = this.tileSurf.textures[1]; S.uCount.value = q.sunRays; S.uSeed.value.set(x * T, y * T); S.uScale.value = H / R; S.tLo.value = this.sunLo.texture;
        yield* this.sunTile(x * T, y * T, T, q.sunRays * 0.16); this.progress = 0.12 + 0.2 * (y * n + x + 1) / (n * n);
      }
      this.textures.sun = this.sunHi.texture; G.tSunVis.value = this.sunHi.texture; this.onUpdate();
    }
    for (let i = 3; i < q.stages; i++) { yield* bounce(i); this.progress = 0.32 + 0.12 * (i - 2) / (q.stages - 3); }
    for (let k = 0; k < q.final; k += 4) {
      yield* this.gather(k, 4); this.progress = 0.44 + 0.56 * (k + 4) / q.final;
      if (k + 4 === 12) yield* this.resolve(k + 4, false);
    }
    // Las muestras por vértice no tienen vecinos con los que limpiarse, así que llevan más rayos. Van
    // todas en las últimas filas del atlas. Las vueltas son pares para acabar en la misma textura.
    const rows = this.prep.vertexRows, more = rows ? Math.min(160, Math.ceil(q.final * 0.3 * R / rows / 16) * 16) : 0;
    for (let k = 0; k < more; k += 8) yield* this.gather(q.final + k, 8, R - rows);
    yield* this.resolve(q.final, false);
    this.progress = 1;
  }

  guardedClear(t) { this.renderer.setRenderTarget(t); this.renderer.clear(); }

  /** Sol a doble resolución: el shader lee la ventana y se escribe en su sitio del atlas grande. */
  * sunTile(ox, oy, T, cost) {
    const rows = () => Math.max(16, Math.min(T, Math.ceil(this.budget / (T * cost))));
    const out = this.sunTmp ||= this.target(T, THREE.UnsignedByteType, THREE.RedFormat, false);
    if (!this.targets.includes(out)) this.targets.push(out);
    for (let y = 0; y < T;) { const h = Math.min(rows(), T - y); this.draw(this.mSun, out, 0, y, T, h); yield T * h * cost; y += h; }
    const c = this.mCopy.uniforms; c.tIn.value = out.texture; c.tMask.value = this.mask.texture; c.uOffset.value.set(ox, oy); c.uScale.value = this.H / this.R;
    this.draw(this.mCopy, this.sunHi, ox, oy, T, T);
    yield T * T * 0.02;
  }

  /** Avanza un poco. ms: lo que puede tardar la GPU en cada tanda; el tamaño de la tanda se ajusta solo. */
  step(ms = 17) {
    if (this.dirty && !this.quick) { const f = this.dirty; this.dirty = null; f(); this.job = this.run(); this.progress = 0; }
    if (!this.job) return false;
    if (!this.compiled) return true;
    // Con la página en reposo hay siempre una tanda en espera detrás de la que se calcula: la gráfica no para.
    const gl = this.gl, f = this.fences[0];
    if (f) {
      const st = gl.clientWaitSync(f.sync, 0, 0), now = performance.now(), took = now - Math.max(f.sent, this.last);
      if (st === gl.TIMEOUT_EXPIRED && took < 2000) { if (this.fences.length >= (ms >= 60 ? 2 : 1)) return true; return this.send(ms); }
      gl.deleteSync(f.sync); this.fences.shift(); this.last = now;
      this.budget = Math.min(this.cap, Math.max(1e5, this.budget * Math.max(0.25, Math.min(2, took <= ms ? (this.fresh ? 2 : 1.25) : 0.9 * ms / took))));
    }
    if (this.fences.length && ms < 60) return true;
    return this.send(ms);
  }
  send(ms) {
    // Si acaban de empezar a moverse, no se arrastra la tanda grande de cuando estaba quieto.
    if (ms < this.pace) this.budget *= ms / this.pace; this.pace = ms;
    let left = this.budget;
    this.guarded(() => {
      while (left > 0 && this.job) {
        const r = this.job.next();
        if (r.done) { this.job = null; if (this.dirty) break; this.progress = 1; this.onUpdate(); break; }
        left -= r.value;
      }
    });
    const gl = this.gl; this.fences.push({ sync: gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0), sent: performance.now() }); gl.flush();
    return true;
  }
}
