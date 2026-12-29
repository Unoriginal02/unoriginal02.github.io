// Luz directa de las lámparas, exacta en cada píxel.
//
// La luz guardada en texturas tiene un punto cada centímetro o más: de sobra para la luz que rebota,
// pero la sombra de un mueble no puede empezar justo donde toca el suelo. Por eso la luz directa va
// aparte: desde cada lámpara se dibuja una vez lo que tiene alrededor (seis caras de un cubo) y al
// pintar se pregunta si el píxel se ve desde ella. Solo se redibuja cuando la lámpara se mueve.
import * as THREE from '../lib.js';

export const MAX_LAMPS = 12;
const PAD = 1.06;                                    // cada cara abarca algo más de 90°, para difuminar sin salirse

export const LAMPS = /* glsl */`
  uniform int uLamps; uniform vec4 uLampP[${MAX_LAMPS}]; uniform vec3 uLampC[${MAX_LAMPS}]; uniform vec2 uLampZ[${MAX_LAMPS}]; uniform vec3 uLampGrid;
  uniform highp sampler2DShadow tLampDepth;
  /** Cara del cubo, y el vector visto desde ella: z es la distancia de frente. */
  vec3 lampFace(vec3 d, vec3 v, out float f) {
    vec3 a = abs(d);
    if (a.x >= a.y && a.x >= a.z) { f = d.x > 0.0 ? 0.0 : 1.0; return vec3(v.z, v.y, d.x > 0.0 ? v.x : -v.x); }
    if (a.y >= a.z) { f = d.y > 0.0 ? 2.0 : 3.0; return vec3(v.x, v.z, d.y > 0.0 ? v.y : -v.y); }
    f = d.z > 0.0 ? 4.0 : 5.0; return vec3(v.x, v.y, d.z > 0.0 ? v.z : -v.z);
  }
  vec2 lampUV(int i, float f, vec2 t) {
    float k = float(i) * 6.0 + f, row = floor((k + 0.5) / uLampGrid.x), e = 0.75 / uLampGrid.y;
    return (vec2(k - row * uLampGrid.x, row) + clamp(t * ${(0.5 / PAD).toFixed(6)} + 0.5, e, 1.0 - e)) * uLampGrid.y * uLampGrid.z;
  }
  float lampTexel() { return ${(2 * PAD).toFixed(4)} / uLampGrid.y; }
  float lampTap(int i, float f, vec2 t, float z) { return textureLod(tLampDepth, vec3(lampUV(i, f, t), clamp((uLampZ[i].x + uLampZ[i].y / (z * (1.0 - lampTexel() * lampTexel() * 450.0))) * 0.5 + 0.5, 0.0, 1.0)), 0.0); }`;

/** Para la luz que rebota basta con una pregunta por lámpara. */
export const LAMPS_AT = /* glsl */`
  vec3 lampsAt(vec3 p, vec3 g) {
    vec3 sum = vec3(0.0);
    for (int i = 0; i < uLamps; i++) {
      vec3 v = uLampP[i].xyz - p; float l2 = dot(v, v), c = dot(v, g) / sqrt(l2); if (c <= 0.0) continue;
      float f; vec3 a = abs(v), d = p + g * lampTexel() * max(a.x, max(a.y, a.z)) - uLampP[i].xyz, q = lampFace(d, d, f);
      sum += uLampC[i] * (c / max(l2, uLampP[i].w * uLampP[i].w) * lampTap(i, f, q.xy / q.z, q.z));
    }
    return sum;
  }`;

/** Sombra en pantalla: nítida donde el objeto toca y más suave cuanto más lejos cae. */
export const LAMPS_SOFT = /* glsl */`
  #ifdef LAMP_FINE
    uniform highp sampler2D tLampRaw; uniform int uLampTaps;
  #endif
  float lampShadow(int i, vec3 p, vec3 g) {
    vec3 v = p - uLampP[i].xyz, a = abs(v); float f, R = uLampP[i].w, px = lampTexel();
    v += g * px * max(a.x, max(a.y, a.z)); vec3 c = lampFace(v, v, f), n = lampFace(v, g, f); vec2 t = c.xy / c.z;
    // Cada muestra se compara con el plano de la propia superficie: así no se tapa a sí misma ni se cuela luz en la junta.
    float plane = dot(c, n), lit = 0.0; if (plane >= 0.0) return 0.0;
    #ifdef LAMP_FINE
      float most = min(4.0 * R / c.z, 0.15), near = 0.0, w = 0.0;
      for (int k = 0; k < 12; k++) {
        float m = sqrt((float(k) + 0.5) / 12.0) * max(most, px), h = float(k) * 2.3999632; vec2 s = t + m * vec2(cos(h), sin(h)); float e = dot(n, vec3(s, 1.0)), z = e < -1e-5 ? min(plane / e, c.z * 2.0) : c.z * 2.0, b = textureLod(tLampRaw, lampUV(i, f, s), 0.0).r;
        if (b < z * 0.996) { near += b; w += 1.0; }
      }
      float wide = px; if (w > 0.0) { near /= w; wide = clamp(R * (1.0 / near - 1.0 / c.z), px, max(most, px)); }
      int taps = uLampTaps; const float reach = 2.0;
    #else
      float wide = max(px * 1.2, 0.3 * R / c.z); const int taps = 4; const float reach = 1.0;   // en una esquina, la pared de al lado no cuenta como sombra
    #endif
    for (int k = 0; k < taps; k++) {
      float m = sqrt((float(k) + 0.5) / float(taps)) * wide, h = float(k) * 2.3999632; vec2 s = t + m * vec2(cos(h), sin(h)); float e = dot(n, vec3(s, 1.0));
      lit += lampTap(i, f, s, e < -1e-5 ? min(plane / e, c.z * reach) : c.z * reach);
    }
    return lit / float(taps);
  }`;

const VS = /* glsl */`precision highp float; precision highp int; in vec3 position; in vec2 uv; uniform vec3 uL; uniform vec2 uZ; uniform int uFace; out float vZ; out vec2 vUv;
  void main() { vec3 d = position - uL, c = uFace < 2 ? d.zyx : uFace < 4 ? d.xzy : d; if ((uFace & 1) == 1) c.z = -c.z; vZ = c.z; vUv = uv; gl_Position = vec4(c.xy / ${PAD}, uZ.x * c.z + uZ.y, c.z); }`;
const FS = `precision highp float; in float vZ; in vec2 vUv; uniform sampler2D tMap; uniform float uCut; out vec4 color; void main() { if (uCut > 0.0 && texture(tMap, vUv).a < uCut) discard; color = vec4(vZ, 0.0, 0.0, 1.0); }`;
const U = (value) => ({ value });

/** Todo lo que tapa la luz, en una sola malla y una sola llamada; solo lo recortado por textura va aparte. */
export function casters(prep, parts, make) {
  const g = new THREE.BufferGeometry(), scene = new THREE.Scene(), mats = [make(null, 0)]; g.setAttribute('position', new THREE.BufferAttribute(prep.bvh?.position || new Float32Array(9), 3)); g.setIndex(new THREE.BufferAttribute(prep.casters, 1));
  const add = (geometry, m) => { const o = new THREE.Mesh(geometry, m); o.frustumCulled = false; scene.add(o); };
  if (prep.casters.length) add(g, mats[0]);
  for (const p of parts) if (p.cutout) { const m = make(p.material.map, p.material.map ? p.material.alphaTest || 0.35 : 0); mats.push(m); add(p.geometry, m); }
  return { scene, dispose() { g.dispose(); for (const m of mats) m.dispose(); } };
}

export class Spots {
  constructor(renderer, fine) {
    this.renderer = renderer; this.fine = fine; this.size = Math.min(renderer.capabilities.maxTextureSize, fine ? 4096 : 2560); this.cam = new THREE.Camera(); this.list = []; this.queue = []; this.cols = 0;
    const many = (make) => U(Array.from({ length: MAX_LAMPS }, make));
    this.uniforms = { uLamps: U(0), uLampP: many(() => new THREE.Vector4()), uLampC: many(() => new THREE.Vector3()), uLampZ: many(() => new THREE.Vector2(1, -1)), uLampGrid: U(new THREE.Vector3(4, 1, 1)), tLampDepth: U(null), ...(fine ? { tLampRaw: U(null), uLampTaps: U(24) } : {}) };
    this.pass = { uL: U(new THREE.Vector3()), uZ: U(new THREE.Vector2()), uFace: U(0) };
  }
  setScene(prep, parts) {
    this.dispose(); this.prep = prep; this.world = casters(prep, parts, (map, cut) => new THREE.RawShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: VS, fragmentShader: FS, uniforms: { ...this.pass, tMap: U(map), uCut: U(cut) }, side: THREE.DoubleSide }));
  }
  dispose() { this.world?.dispose(); this.target?.depthTexture.dispose(); this.target?.dispose(); this.world = this.target = null; this.list = []; this.queue = []; this.cols = 0; const u = this.uniforms; u.uLamps.value = 0; u.tLampDepth.value = null; if (this.fine) u.tLampRaw.value = null; }
  alloc() {
    const n = this.size, t = this.target = new THREE.WebGLRenderTarget(n, n, { depthBuffer: true, generateMipmaps: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, format: THREE.RedFormat, type: this.fine ? THREE.HalfFloatType : THREE.UnsignedByteType });
    const d = t.depthTexture = new THREE.DepthTexture(n, n, THREE.UnsignedIntType); d.compareFunction = THREE.LessEqualCompare; d.minFilter = d.magFilter = THREE.LinearFilter; t.scissorTest = true;
    this.uniforms.tLampDepth.value = d; if (this.fine) this.uniforms.tLampRaw.value = t.texture;
  }

  /** Apunta los cambios; dibujar, dibuja `flush`. El color y la potencia no obligan a redibujar nada. */
  set(lamps) {
    if (!this.world) return; const all = lamps.slice(0, MAX_LAMPS), u = this.uniforms, cols = all.length <= 2 ? 4 : all.length <= 4 ? 5 : 9;
    if (all.length && !this.target) this.alloc();
    if (all.length && cols !== this.cols) { this.cols = cols; this.list = []; this.queue = []; u.uLampGrid.value.set(cols, Math.floor(this.size / cols), 1 / this.size); }
    all.forEach((l, i) => {
      u.uLampC.value[i].set(l.color.r, l.color.g, l.color.b).multiplyScalar(l.power); const old = this.list[i];
      if (old && old.p.equals(l.position) && old.radius === l.radius) return;
      this.list[i] = { p: l.position.clone(), radius: l.radius, fresh: !old || old.fresh }; if (!this.queue.includes(i)) this.queue.push(i);
    });
    this.list.length = all.length; this.queue = this.queue.filter(i => i < all.length); u.uLamps.value = all.length; if (this.fine) u.uLampTaps.value = all.length <= 3 ? 24 : 12;
  }

  /** Redibuja lo pendiente, como mucho `faces` caras. Se llama con el renderizador protegido (guarded). */
  flush(faces = Infinity) {
    const r = this.renderer, P = this.pass, face = this.uniforms.uLampGrid.value.y;
    while (faces > 0 && (this.queue.length || this.now)) {
      if (!this.now) {
        const i = this.queue.shift(), l = this.list[i], far = { v: 0 }, { min, max } = this.prep, near = Math.max(l.radius * 0.5, this.prep.diag * 1e-4);
        for (let k = 0; k < 8; k++) far.v = Math.max(far.v, Math.hypot((k & 1 ? max : min)[0] - l.p.x, (k & 2 ? max : min)[1] - l.p.y, (k & 4 ? max : min)[2] - l.p.z)); const f = Math.max(far.v * 1.02, near * 4);
        this.now = { i, l, face: 0, z: [(f + near) / (f - near), -2 * f * near / (f - near)] };
      }
      const w = this.now, k = w.i * 6 + w.face, x = (k % this.cols) * face, y = Math.floor(k / this.cols) * face, t = this.target;
      if (w.i >= this.list.length || w.cols && w.cols !== this.cols) { this.now = null; continue; } w.cols = this.cols;
      P.uL.value.copy(w.l.p); P.uZ.value.fromArray(w.z); P.uFace.value = w.face; t.viewport.set(x, y, face, face); t.scissor.set(x, y, face, face); r.setClearColor(0xffffff, 1); r.setRenderTarget(t); r.clear(); r.render(this.world.scene, this.cam); r.setClearColor(0, 0); faces--;
      if (++w.face === 6) { this.uniforms.uLampP.value[w.i].set(w.l.p.x, w.l.p.y, w.l.p.z, w.l.radius); this.uniforms.uLampZ.value[w.i].fromArray(w.z); w.l.fresh = false; this.now = null; }
    }
    return this.queue.length > 0 || !!this.now;
  }
}
