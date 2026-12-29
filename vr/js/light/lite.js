// Luz ligera, para gafas y móviles: ni un solo rayo.
//
// El cielo se reparte en un centenar de direcciones. Desde cada una se saca un mapa de sombras
// corriente y se apunta qué puntos la ven; la suma de todas es luz suave con su oclusión. El sol y
// las lámparas van igual. Son muchos pasos iguales y muy baratos, así que se da uno por fotograma
// sin tirones, y el resultado queda en texturas: después cada fotograma solo tiene que leerlas.
import * as THREE from '../lib.js';
import { Baker, MAX_LAMPS, ONCE, raw, rawQuadVS, surfaceVS, U } from './baker.js';

export const LITE_QUALITY = {
  high: { atlas: 2048, dirs: 192, map: 1024, sunMap: 4096 },
  medium: { atlas: 2048, dirs: 128, map: 1024, sunMap: 2048 },
  low: { atlas: 1024, dirs: 160, map: 1024, sunMap: 2048 },
};
const SUNS = 8, FIRST = 24;
const HEAD = 'precision highp float; precision highp int; precision highp sampler2D; precision highp sampler2DShadow;';
const UNOCT = 'vec3 unoct(vec2 e) { vec3 v = vec3(e, 1.0 - abs(e.x) - abs(e.y)); float t = max(-v.z, 0.0); v.x += v.x >= 0.0 ? -t : t; v.y += v.y >= 0.0 ? -t : t; return normalize(v); }';
// Fuera del mapa no hay nada que tape. Un poco separado de la superficie para que no se tape a sí misma.
const SEEN = /* glsl */`
  uniform sampler2DShadow tDepth; uniform mat4 uVP;
  float seen(vec3 p) { vec4 q = uVP * vec4(p, 1.0); vec3 s = q.xyz / q.w; if (max(abs(s.x), abs(s.y)) >= 1.0) return 1.0; return textureLod(tDepth, vec3(s.xy * 0.5 + 0.5, clamp(s.z * 0.5 + 0.5, 0.0, 0.99999)), 0.0); }`;

const depthVS = `precision highp float; in vec3 position; in vec2 uv; uniform mat4 uVP; out vec2 vUv; void main() { vUv = uv; gl_Position = uVP * vec4(position, 1.0); }`;
const depthFS = `precision mediump float; in vec2 vUv; uniform sampler2D tMap; uniform float uCut; out vec4 color; void main() { if (uCut > 0.0 && texture(tMap, vUv).a < uCut) discard; color = vec4(1.0); }`;

const skyVS = /* glsl */`${HEAD}
  in vec3 position; uniform sampler2D tSky; uniform vec3 uDir; flat out vec3 vRad;
  vec3 at(vec3 d) { return textureLod(tSky, vec2(atan(d.z, d.x) * 0.15915494 + 0.5, asin(clamp(d.y, -1.0, 1.0)) * 0.31830989 + 0.5), 0.0).rgb; }
  void main() {
    vec3 s = vec3(0.0), a = normalize(abs(uDir.y) < 0.9 ? cross(uDir, vec3(0.0, 1.0, 0.0)) : vec3(1.0, 0.0, 0.0)), b = cross(uDir, a);
    for (int y = 0; y < 4; y++) for (int x = 0; x < 4; x++) s += at(normalize(uDir + (a * (float(x) - 1.5) + b * (float(y) - 1.5)) * 0.08));
    s /= 16.0; vRad = mix(s, vec3(dot(s, vec3(0.2126, 0.7152, 0.0722))), 0.5); gl_Position = vec4(position.xy, 0.0, 1.0);
  }`;
const skyFS = /* glsl */`${HEAD}
  uniform sampler2D tPos, tNrm; uniform vec3 uDir; uniform float uBias; flat in vec3 vRad; out vec4 color; ${UNOCT} ${SEEN}
  void main() {
    ivec2 p = ivec2(gl_FragCoord.xy); vec4 P = texelFetch(tPos, p, 0); if (P.w == 0.0) discard;
    vec4 n = texelFetch(tNrm, p, 0); vec3 G = unoct(n.zw); float c = dot(unoct(n.xy), uDir); if (c <= 0.0 || dot(G, uDir) <= 0.0) discard;
    float s = seen(P.xyz + G * uBias + uDir * uBias) * c; color = vec4(vRad * s, s);
  }`;
const lampFS = /* glsl */`${HEAD}
  uniform sampler2D tPos, tNrm; uniform vec3 uColor, uAxis; uniform vec4 uLamp; uniform float uBias; out vec4 color; ${UNOCT} ${SEEN}
  void main() {
    ivec2 p = ivec2(gl_FragCoord.xy); vec4 P = texelFetch(tPos, p, 0); if (P.w == 0.0) discard;
    vec3 v = uLamp.xyz - P.xyz, a = abs(v); if (dot(-v, uAxis) < max(a.x, max(a.y, a.z)) * 0.99999) discard;
    vec4 n = texelFetch(tNrm, p, 0); vec3 G = unoct(n.zw); float l2 = dot(v, v); v /= sqrt(l2); float c = dot(unoct(n.xy), v); if (c <= 0.0 || dot(G, v) <= 0.0) discard;
    color = vec4(uColor * c / max(l2, uLamp.w * uLamp.w) * seen(P.xyz + (G + v) * (uBias + sqrt(l2) * 0.004)), 0.0);
  }`;
// El sol se apunta pintando el modelo directamente sobre su atlas: r = lo que le da, g = si hay superficie.
const sunFS = /* glsl */`${HEAD}
  in vec3 vP, vN; uniform vec3 uDir; uniform float uBias, uPoint, uPart; out vec4 color; ${SEEN}
  void main() {
    vec3 n = normalize(vN), g = n; if (uPoint < 0.5) { vec3 c = cross(dFdx(vP), dFdy(vP)); float l = length(c); if (l > 0.0) { g = c / l; if (dot(g, n) < 0.0) g = -g; } }
    color = vec4(dot(n, uDir) > 0.0 && dot(g, uDir) > 0.0 ? seen(vP + (g + uDir) * uBias) * uPart : 0.0, uPart, 0.0, 1.0);
  }`;
const spreadFS = /* glsl */`${HEAD}
  uniform sampler2D tIn, tMask; uniform int uScale, uMasked; out vec4 color;
  bool ok(ivec2 p, vec2 v) { return v.g > 0.0 && (uMasked == 0 || texelFetch(tMask, p / uScale, 0).r < 0.5); }
  void main() {
    ivec2 p = ivec2(gl_FragCoord.xy), lim = textureSize(tIn, 0) - 1; vec2 v = texelFetch(tIn, p, 0).rg; float s = 0.0;
    if (ok(p, v)) {
      float w = 0.0; for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) { ivec2 q = clamp(p + ivec2(x, y), ivec2(0), lim); vec2 o = texelFetch(tIn, q, 0).rg; if (ok(q, o)) { float k = float((2 - abs(x)) * (2 - abs(y))); s += o.r / o.g * k; w += k; } } s /= w;
    } else { float t = 0.0, w = 0.0; for (int y = -3; y <= 3; y++) for (int x = -3; x <= 3; x++) { ivec2 q = clamp(p + ivec2(x, y), ivec2(0), lim); vec2 o = texelFetch(tIn, q, 0).rg; if (ok(q, o)) { float k = 1.0 / float(x * x + y * y + 1); t += o.r / o.g * k; w += k; } } if (w > 0.0) s = t / w; }
    color = vec4(s, 0.0, 0.0, 1.0);
  }`;
const sumFS = `${HEAD} uniform sampler2D tSky, tLamp; uniform float uK; out vec4 color; void main() { ivec2 p = ivec2(gl_FragCoord.xy); vec4 s = texelFetch(tSky, p, 0) * uK; color = vec4(s.rgb + texelFetch(tLamp, p, 0).rgb, s.a); }`;
// Lo que no ve el cielo no queda en negro: recibe la luz media que rebota a su alrededor.
const endFS = `${HEAD} uniform sampler2D tIn; uniform vec3 uBounce; out vec4 color; void main() { vec4 c = texelFetch(tIn, ivec2(gl_FragCoord.xy), 0); float v = clamp(c.a, 0.0, 1.0); color = c.a < -0.6 ? c : vec4(c.rgb + uBounce * (1.0 - v), 0.55 + 0.45 * v); }`;

const ADD = { transparent: true, blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor };
const AXES = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]].map(a => new THREE.Vector3(...a));

export class LiteBaker extends Baker {
  constructor(renderer) {
    super(renderer);
    const shadow = () => ({ tDepth: U(null), uVP: U(new THREE.Matrix4()), uBias: U(0) });
    this.shifts = [[0, 0], [1, 1], [-1, 1], [1, -1], [-1, -1]];
    this.lDepth = raw(depthVS, depthFS, { uVP: U(new THREE.Matrix4()), tMap: U(null), uCut: U(0) }, ONCE);
    this.lSky = raw(skyVS, skyFS, { ...shadow(), tPos: U(null), tNrm: U(null), tSky: U(null), uDir: U(new THREE.Vector3()) }, ADD);
    this.lLamp = raw(rawQuadVS, lampFS, { ...shadow(), tPos: U(null), tNrm: U(null), uLamp: U(new THREE.Vector4()), uColor: U(new THREE.Vector3()), uAxis: U(new THREE.Vector3()) }, ADD);
    this.lSun = raw(surfaceVS, sunFS, { ...shadow(), uDir: U(new THREE.Vector3()), uPart: U(1 / SUNS), uShift: U(new THREE.Vector2()), uOrigin: U(new THREE.Vector2()), uSpan: U(1), uPoint: U(0), uPointSize: U(1) }, { ...ONCE, ...ADD });
    this.lSpread = raw(rawQuadVS, spreadFS, { tIn: U(null), tMask: U(null), uScale: U(2), uMasked: U(0) });
    this.lSum = raw(rawQuadVS, sumFS, { tSky: U(null), tLamp: U(null), uK: U(1) });
    this.lEnd = raw(rawQuadVS, endFS, { tIn: U(null), uBounce: U(new THREE.Vector3()) });
    this.warm([this.mSurface, this.lDepth, this.lSky, this.lLamp, this.lSun, this.lSpread, this.lSum, this.lEnd, this.mBury, this.mFilter, this.mMask], true);
    this.units = 2; this.seenAt = 0; this.lampList = [];
  }

  dispose() { super.dispose(); this.casters?.geometry.dispose(); for (const m of this.cutMats || []) m.dispose(); this.casters = this.cutMats = null; this.skyKey = this.sunKey = ''; }

  depthMap(size) {
    const t = new THREE.WebGLRenderTarget(size, size, { depthBuffer: true, generateMipmaps: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
    const d = t.depthTexture = new THREE.DepthTexture(size, size, THREE.UnsignedIntType); d.compareFunction = THREE.LessEqualCompare; d.minFilter = d.magFilter = THREE.LinearFilter; return t;
  }

  setScene(prep, parts, quality) {
    this.dispose(); this.q = quality; this.prep = prep; this.parts = parts;
    const R = this.R = prep.atlas, H = this.H = Math.min(this.renderer.capabilities.maxTextureSize, 4096, R * 2), HF = THREE.HalfFloatType, B = THREE.UnsignedByteType, C = THREE.RGBAFormat;
    this.surf = this.target(R, THREE.FloatType, C, false, 2, true); this.surf.textures[1].type = HF;
    this.sky = this.target(R, HF, C, false); this.lamp = this.target(R, HF, C, false); this.pp = [this.target(R, HF, C, true), this.target(R, HF, C, true), this.target(R, HF, C, true)];
    this.buried = this.target(R, HF, C, false, 2); this.buried.textures[1].format = THREE.RedFormat; this.mask = this.target(R, B, THREE.RedFormat, false);
    this.sunSum = this.target(H, B, THREE.RGFormat, false, 1, true); this.sunHi = this.target(H, B, THREE.RedFormat, true);
    this.small = this.depthMap(quality.map); this.big = this.depthMap(quality.sunMap);
    this.targets = [this.surf, this.sky, this.lamp, ...this.pp, this.buried, this.mask, this.sunSum, this.sunHi, this.small, this.big];
    this.collect(parts, R);
    // Todo lo que tapa va en una sola malla y en una sola llamada; solo lo recortado por textura va aparte.
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(prep.bvh?.position || new Float32Array(9), 3)); g.setIndex(new THREE.BufferAttribute(prep.casters, 1));
    this.casters = new THREE.Mesh(g, this.lDepth); this.casters.frustumCulled = false; this.world = new THREE.Scene(); if (prep.casters.length) this.world.add(this.casters); this.cutMats = [];
    parts.forEach((p) => { if (!p.cutout) return; const m = raw(depthVS, depthFS, { uVP: this.lDepth.uniforms.uVP, tMap: U(p.material.map), uCut: U(p.material.map ? p.material.alphaTest || 0.35 : 0) }, ONCE); this.cutMats.push(m); const o = new THREE.Mesh(p.geometry, m); o.frustumCulled = false; this.world.add(o); });
    this.guarded(() => { this.surface(this.surf, 0, 0, 1, R, 1); for (const t of [...this.pp, this.sky, this.lamp, this.sunHi]) this.guardedClear(t); });
    for (const m of [this.lSky, this.lLamp, this.mBury, this.mFilter]) { m.uniforms.tPos.value = this.surf.textures[0]; m.uniforms.tNrm.value = this.surf.textures[1]; }
    this.box = [0, 1, 2, 3, 4, 5, 6, 7].map(i => new THREE.Vector3(i & 1 ? prep.max[0] : prep.min[0], i & 2 ? prep.max[1] : prep.min[1], i & 4 ? prep.max[2] : prep.min[2]));
    this.textures = { light: this.pp[0].texture, sun: this.sunHi.texture }; this.ready = this.fresh = true; this.quick = false; this.skyKey = this.sunKey = '';
  }
  setAlbedo() { /* sin rebotes trazados no hace falta el color de cada superficie */ }

  setLight(sky, lamps) {
    this.dir = sky.dir.clone(); this.radius = sky.radius; this.night = sky.sunE.r + sky.sunE.g + sky.sunE.b < 1e-4; this.lSky.uniforms.tSky.value = sky.map.texture; this.lampList = lamps.slice(0, MAX_LAMPS).map(l => ({ ...l, position: l.position.clone(), color: l.color.clone() }));
    const e = [sky.sunE.r, sky.sunE.g, sky.sunE.b], up = Math.max(0.15, sky.dir.y), D = THREE.MathUtils.clamp(this.prep.diag / 3, 0.02, 3), b = this.lEnd.uniforms.uBounce.value;
    b.set(...sky.open.map((v, i) => v * 0.2 + (this.night ? 0 : e[i] * 0.12 * up))); for (const l of lamps) { const k = 0.25 * l.power / (D * D); b.x += l.color.r * k; b.y += l.color.g * k; b.z += l.color.b * k; }
    this.want = { sky: sky.key, sun: sky.dir.toArray().join() + this.radius };
  }

  /** Cámara plana que encuadra el modelo visto desde `d`. Devuelve cuánto mide un píxel. */
  aim(d, u, size) {
    const x = new THREE.Vector3(), y = new THREE.Vector3(); x.crossVectors(Math.abs(d.y) < 0.95 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0), d).normalize(); y.crossVectors(d, x);
    const lim = [x, y, d].map((a) => { let lo = Infinity, hi = -Infinity; for (const p of this.box) { const v = p.dot(a); if (v < lo) lo = v; if (v > hi) hi = v; } const pad = (hi - lo) * 0.01 + this.prep.diag * 1e-3; return [lo - pad, hi + pad]; });
    const row = (a, [lo, hi], s) => [a.x, a.y, a.z].map(v => v * 2 * s / (hi - lo)).concat(-(hi + lo) / (hi - lo) * s);
    u.uVP.value.set(...row(x, lim[0], 1), ...row(y, lim[1], 1), ...row(d, lim[2], -1), 0, 0, 0, 1);
    return u.uBias.value = Math.max(lim[0][1] - lim[0][0], lim[1][1] - lim[1][0]) / size * 1.2;
  }
  shoot(target, u) { this.lDepth.uniforms.uVP.value.copy(u.uVP.value); this.renderer.setRenderTarget(target); this.renderer.clear(); this.renderer.render(this.world, this.cam); u.tDepth.value = target.depthTexture; }
  * strips(material, target, size, rows) { for (let y = 0; y < size; y += rows) { this.draw(material, target, 0, y, size, Math.min(rows, size - y)); yield 1; } }

  * sunStep() {
    const u = this.lSun.uniforms, r = this.renderer, x = new THREE.Vector3(1, 0, 0).cross(this.dir).normalize(), y = new THREE.Vector3().crossVectors(this.dir, x), d = new THREE.Vector3(); u.uPointSize.value = this.H / this.R;
    r.setRenderTarget(this.sunSum); r.clear();
    for (let i = 0; i < SUNS; i++) {
      const m = Math.sqrt((i + 0.5) / SUNS) * this.radius, f = i * 2.3999632; d.copy(this.dir).addScaledVector(x, m * Math.cos(f)).addScaledVector(y, m * Math.sin(f)).normalize(); u.uDir.value.copy(d); this.aim(d, u, this.q.sunMap); this.shoot(this.big, u);
      yield 1;
      // Cada pasada va corrida una fracción de texel: al sumarlas, el borde de la sombra sale liso y no a
      // escalones. Los contornos finos solo hacen falta una vez, para las caras que ninguna pasada pisa.
      u.uShift.value.set(((i + 0.5) * 0.7548776662466927) % 1 - 0.5, ((i + 0.5) * 0.5698402909980532) % 1 - 0.5).multiplyScalar(1 / this.H);
      let first = true;
      for (const [scene, point] of [[this.points, 1], [this.stage, 0], ...(i ? [] : [[this.lines, 2]])]) {
        if (!scene.children.length || (point === 1 && !this.prep.vertexRows)) continue;
        r.setRenderTarget(this.sunSum); if (first) r.clear(false, true, false); first = false;
        // Una malla muy grande se reparte en varios pasos para que ninguno se note.
        const most = Math.max(...scene.children.map(o => o.geometry.index?.count || 0)), cut = 90000;
        for (let at = 0; at < Math.max(1, most); at += cut) {
          r.setRenderTarget(this.sunSum); u.uPoint.value = point; for (const o of scene.children) { o.material = this.lSun; if (most > cut) o.geometry.setDrawRange(at, cut); }
          r.render(scene, this.cam); for (const o of scene.children) { o.material = this.mSurface; if (most > cut) o.geometry.setDrawRange(0, Infinity); }
          yield 1;
        }
      }
    }
  }
  * spreadSun(masked) { const u = this.lSpread.uniforms; u.tIn.value = this.sunSum.texture; u.tMask.value = this.mask.texture; u.uScale.value = this.H / this.R; u.uMasked.value = masked ? 1 : 0; yield* this.strips(this.lSpread, this.sunHi, this.H, this.H / 8); this.onUpdate(); }

  * show(n, clean) {
    const s = this.lSum.uniforms, F = this.mFilter.uniforms; s.tSky.value = this.sky.texture; s.tLamp.value = this.lamp.texture; s.uK.value = 4 / n; const [, a, b] = this.pp; let src = a;
    yield* this.strips(this.lSum, a, this.R, this.R / 2);
    if (clean) {
      const B = this.mBury.uniforms; B.tIn.value = a.texture; B.tSq.value = a.texture; B.uN.value = 1; yield* this.strips(this.mBury, this.buried, this.R, 64);
      this.mMask.uniforms.tIn.value = this.buried.textures[0]; this.mMask.uniforms.tPos.value = this.surf.textures[0]; yield* this.strips(this.mMask, this.mask, this.R, this.R / 2);
      F.uFine.value = 0; F.uSigma.value = 0.6; F.tIn.value = this.buried.textures[0]; let from = this.buried.textures[0]; for (const [k, to] of [[1, b], [2, a], [4, b], [8, a]]) { F.tIn.value = from; F.uStep.value = k; yield* this.strips(this.mFilter, to, this.R, 128); from = to.texture; }
    }
    this.lEnd.uniforms.tIn.value = src.texture; yield* this.strips(this.lEnd, b, this.R, this.R / 2);
    this.pp = [b, this.pp[0], a]; this.textures.light = b.texture; this.fresh = false; this.onUpdate();
  }

  * run() {
    const N = this.q.dirs, u = this.lSky.uniforms, r = this.renderer, sunNew = this.sunKey !== this.want.sun, skyNew = this.skyKey !== this.want.sky, d = new THREE.Vector3();
    this.quick = true; let done = 0; const lamps = this.lampList, total = (sunNew ? SUNS * 3 : 0) + (skyNew ? N : 0) + lamps.length * 6 + 40, tick = () => { this.progress = Math.min(0.99, ++done / total); };
    if (sunNew) { this.sunKey = ''; if (this.night) { this.guardedClear(this.sunSum); this.guardedClear(this.sunHi); } else { for (const v of this.sunStep()) { tick(); yield v; } yield* this.spreadSun(false); } }
    this.guardedClear(this.lamp);
    for (const l of lamps) {
      const L = this.lLamp.uniforms, near = Math.max(l.radius * 0.5, this.prep.diag * 1e-4), P = new THREE.Matrix4().makePerspective(-near, near, near, -near, near, near + this.prep.diag * 3 + l.position.length() * 2), cam = new THREE.Object3D();
      L.uLamp.value.set(l.position.x, l.position.y, l.position.z, l.radius); L.uColor.value.set(l.color.r, l.color.g, l.color.b).multiplyScalar(l.power); L.uBias.value = this.prep.diag * 2e-4;
      for (const a of AXES) {
        const V = new THREE.Matrix4().lookAt(l.position, cam.position.copy(l.position).add(a), Math.abs(a.y) > 0.5 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(0, 1, 0)).setPosition(l.position).invert();
        L.uAxis.value.copy(a); L.uVP.value.multiplyMatrices(P, V); this.shoot(this.small, L); this.draw(this.lLamp, this.lamp, 0, 0, this.R, this.R); tick(); yield 1;
      }
    }
    if (skyNew) {
      this.skyKey = ''; this.guardedClear(this.sky);
      for (let i = 0; i < N; i++) {
        const z = 1 - 2 * ((0.5 + i * 0.7548776662466927) % 1), t = ((0.5 + i * 0.5698402909980532) % 1) * Math.PI * 2, s = Math.sqrt(1 - z * z); d.set(s * Math.cos(t), z, s * Math.sin(t));
        u.uDir.value.copy(d); this.aim(d, u, this.q.map); this.shoot(this.small, u); this.draw(this.lSky, this.sky, 0, 0, this.R, this.R); tick(); yield 1;
        if (i + 1 === FIRST) { yield* this.show(FIRST, false); this.quick = false; if (this.dirty) return; }
      }
      this.skyKey = this.want.sky;
    }
    yield* this.show(N, true); this.quick = false; if (this.dirty) return;
    if (sunNew) { if (!this.night) yield* this.spreadSun(true); this.sunKey = this.want.sun; }
    r.setRenderTarget(null); this.progress = 1;
  }

  /** ms ≤ 0: dentro de las gafas, un solo paso y nada si el fotograma va justo. */
  step(ms = 17) {
    if (this.dirty && !this.quick) { const f = this.dirty; this.dirty = null; f(); this.job = this.run(); this.progress = 0; }
    if (!this.job || !this.compiled) return !!this.job;
    const now = performance.now(), dt = now - this.seenAt; this.seenAt = now;
    if (ms > 0) this.units = Math.max(1, Math.min(24, dt < 22 ? this.units + 1 : dt > 40 ? this.units >> 1 : this.units)); else this.units = 1;
    this.guarded(() => { for (let i = 0; i < this.units && this.job; i++) if (this.job.next().done) { this.job = null; if (!this.dirty) { this.progress = 1; this.onUpdate(); } } });
    return true;
  }
}
