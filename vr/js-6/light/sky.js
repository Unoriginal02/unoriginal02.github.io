// Cielo físico: dispersión de Rayleigh y Mie en una atmósfera real, según la altura del sol.
// Con él se pinta el fondo, se ilumina el modelo y se generan los reflejos, así que las tres
// cosas siempre cuadran entre sí.

import * as THREE from '../lib.js';

const LAT = 41.4 * Math.PI / 180, DECL = 17 * Math.PI / 180;     // Barcelona, mediados de mayo

/** Dirección hacia el sol. hour: 0–24 (solar) · north: giro del modelo respecto al norte, en grados. */
export function sunDirection(hour, north, out = new THREE.Vector3()) {
  const h = (hour - 12) * Math.PI / 12;
  const alt = Math.asin(Math.sin(LAT) * Math.sin(DECL) + Math.cos(LAT) * Math.cos(DECL) * Math.cos(h));
  const az = Math.atan2(Math.sin(h), Math.cos(h) * Math.sin(LAT) - Math.tan(DECL) * Math.cos(LAT));   // desde el sur
  const a = az + north * Math.PI / 180;
  return out.set(-Math.sin(a) * Math.cos(alt), Math.sin(alt), Math.cos(a) * Math.cos(alt)).normalize();
}

const ATMOSPHERE = /* glsl */`
  const float RE = 6360.0, RA = 6460.0;
  const vec3 BR = vec3(5.8, 13.5, 33.1) * 1e-3;
  const float BM = 3.2e-3;
  const vec3 BO = vec3(0.65, 1.88, 0.085) * 1e-3;
  float shell(vec3 o, vec3 d, float r) { float b = dot(o, d), c = dot(o, o) - r * r, q = b * b - c; return q < 0.0 ? -1.0 : -b + sqrt(q); }
  float ground(vec3 o, vec3 d) { float b = dot(o, d), c = dot(o, o) - RE * RE, q = b * b - c; return q < 0.0 ? -1.0 : -b - sqrt(q); }
  vec3 density(float h) { return vec3(exp(-h / 8.0), exp(-h / 1.2), max(0.0, 1.0 - abs(h - 25.0) / 15.0)); }
  vec3 extinction(vec3 od) { return exp(-(BR * od.x + BM * 1.11 * od.y + BO * od.z)); }
  vec3 depthTo(vec3 p, vec3 s) {
    float L = shell(p, s, RA), dt = L / 10.0; vec3 od = vec3(0.0);
    for (int j = 0; j < 10; j++) od += density(length(p + s * dt * (float(j) + 0.5)) - RE) * dt;
    return od;
  }
  vec3 atmosphere(vec3 d, vec3 s) {
    d.y = max(d.y, 0.004); d = normalize(d);
    vec3 o = vec3(0.0, RE + 0.05, 0.0);
    float L = shell(o, d, RA), mu = dot(d, s);
    float pr = 0.0596831 * (1.0 + mu * mu), g = 0.78, g2 = g * g;
    float pm = 0.1193662 * ((1.0 - g2) * (1.0 + mu * mu)) / ((2.0 + g2) * pow(1.0 + g2 - 2.0 * g * mu, 1.5));
    vec3 od = vec3(0.0), sum = vec3(0.0); float prev = 0.0;
    for (int i = 0; i < 32; i++) {
      float f = (float(i) + 1.0) / 32.0, t = L * f * f, dt = t - prev; vec3 p = o + d * (prev + dt * 0.5); prev = t;
      vec3 k = density(length(p) - RE); od += k * dt;
      float lit = smoothstep(-0.02, 0.02, ground(p, s) < 0.0 ? 1.0 : -1.0);
      vec3 T = extinction(od);
      vec3 direct = extinction(od + depthTo(p, s)) * lit;
      // Dispersión múltiple aproximada: sin ella el cielo sale demasiado oscuro lejos del sol.
      vec3 multi = T * extinction(depthTo(p, normalize(s + vec3(0.0, 0.25, 0.0)))) * smoothstep(-0.2, 0.15, s.y) * 0.13;
      sum += (BR * k.x * (direct * pr + multi) + BM * k.y * (direct * pm + multi)) * dt;
    }
    // Con el sol alto el horizonte es bruma blanca; la dispersión simple lo daría amarillento.
    float l = dot(sum, vec3(0.2126, 0.7152, 0.0722));
    return mix(sum, l * vec3(0.90, 0.99, 1.13), 0.8 * smoothstep(0.08, 0.45, s.y) * exp(-d.y * 5.0));
  }`;

const quadVS = `out vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

const skyFS = /* glsl */`
  precision highp float;
  in vec2 vUv; out vec4 color;
  uniform vec3 uSun, uGround, uTint; uniform float uSolar, uStudio, uNight;
  ${ATMOSPHERE}
  vec3 studio(vec3 d) {
    float up = max(d.y, 0.0);
    float side = 0.5 + 0.5 * dot(normalize(vec3(d.x, 0.0001, d.z)), normalize(vec3(uSun.x, 0.0, uSun.z) + 1e-5));
    return vec3(0.92, 0.95, 1.0) * mix(0.78, 1.25, smoothstep(0.0, 0.9, up)) * mix(0.86, 1.12, side * (1.0 - up));
  }
  vec3 dome(vec3 d) {
    if (uStudio > 0.5) return studio(d);
    return atmosphere(d, uSun) * uSolar + vec3(0.010, 0.016, 0.034) * uNight * (0.6 + 0.4 * max(d.y, 0.0));
  }
  void main() {
    float phi = (vUv.x - 0.5) * 6.2831853, th = (vUv.y - 0.5) * 3.14159265;
    vec3 d = vec3(cos(th) * cos(phi), sin(th), cos(th) * sin(phi));
    if (d.y >= 0.0) color = vec4(dome(d), 1.0);
    else {
      vec3 h = dome(normalize(vec3(d.x, 0.004, d.z)));
      color = vec4(mix(h, uGround, smoothstep(0.0, uStudio > 0.5 ? 0.35 : 0.42, -d.y)), 1.0);
    }
  }`;

const backdropFS = /* glsl */`
  precision highp float;
  varying vec3 vDir;
  uniform sampler2D tSky; uniform vec3 uSun, uDisc; uniform float uCos;
  float noise(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
  void main() {
    vec3 d = normalize(vDir);
    vec2 uv = vec2(atan(d.z, d.x) * 0.15915494 + 0.5, asin(clamp(d.y, -1.0, 1.0)) * 0.31830989 + 0.5);
    vec3 c = textureLod(tSky, uv, 0.0).rgb;
    c += uDisc * smoothstep(uCos, uCos + 0.000012, dot(d, uSun)) * step(0.0, d.y);
    gl_FragColor = vec4(c, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
    gl_FragColor.rgb += (noise(gl_FragCoord.xy) - 0.5) / 255.0;
  }`;

export class Sky {
  constructor(renderer) {
    this.renderer = renderer;
    this.dir = new THREE.Vector3(0.4, 0.8, 0.4).normalize();
    this.sunE = new THREE.Color();                       // irradiancia del sol / π
    this.ground = new THREE.Color();
    this.albedo = 0.42;
    this.sh = Array.from({ length: 9 }, () => new THREE.Vector3());
    this.radius = 0.0047;                                // radio angular del sol
    const make = (w, h, type) => {
      const rt = new THREE.WebGLRenderTarget(w, h, { type, depthBuffer: false, wrapS: THREE.RepeatWrapping,
        minFilter: type === THREE.FloatType ? THREE.NearestFilter : THREE.LinearFilter, magFilter: type === THREE.FloatType ? THREE.NearestFilter : THREE.LinearFilter });
      rt.texture.mapping = THREE.EquirectangularReflectionMapping;
      return rt;
    };
    this.map = make(1024, 512, THREE.HalfFloatType);
    this.small = make(64, 32, THREE.FloatType);
    this.mat = new THREE.ShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: quadVS, fragmentShader: skyFS, depthTest: false, depthWrite: false,
      uniforms: { uSun: { value: this.dir }, uGround: { value: this.ground }, uTint: { value: new THREE.Color(1, 1, 1) }, uSolar: { value: 20 }, uStudio: { value: 0 }, uNight: { value: 0 } } });
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.mat); this.quad.frustumCulled = false;
    this.cam = new THREE.Camera();
    this.pmrem = new THREE.PMREMGenerator(renderer);
    this.env = null;

    this.backdrop = new THREE.Mesh(new THREE.SphereGeometry(1, 48, 24), new THREE.ShaderMaterial({
      side: THREE.BackSide, depthTest: false, depthWrite: false,
      vertexShader: `varying vec3 vDir; void main() { vDir = position; vec4 p = projectionMatrix * vec4(mat3(viewMatrix) * position, 1.0); gl_Position = vec4(p.xy, 0.0, p.w); }`,
      fragmentShader: backdropFS,
      uniforms: { tSky: { value: this.map.texture }, uSun: { value: this.dir }, uDisc: { value: new THREE.Color() }, uCos: { value: Math.cos(0.0047) } },
    }));
    this.backdrop.frustumCulled = false; this.backdrop.renderOrder = -1000;
    this.pixels = new Float32Array(64 * 32 * 4);
  }

  draw(target) {
    const r = this.renderer, prev = r.getRenderTarget(), xr = r.xr.enabled; r.xr.enabled = false;
    r.setRenderTarget(target); r.render(this.quad, this.cam); r.setRenderTarget(prev); r.xr.enabled = xr;
  }

  /** Transmitancia de la atmósfera hacia el sol: lo que lo vuelve naranja al atardecer. */
  static transmittance(sinAlt) {
    const RE = 6360, RA = 6460, y0 = RE + 0.05, cos = Math.sqrt(Math.max(0, 1 - sinAlt * sinAlt));
    const L = -y0 * sinAlt + Math.sqrt(y0 * y0 * sinAlt * sinAlt - y0 * y0 + RA * RA), n = 40;
    let r = 0, m = 0, o = 0;
    for (let i = 0; i < n; i++) {
      const f0 = (i / n) ** 2 * L, f1 = ((i + 1) / n) ** 2 * L, t = (f0 + f1) / 2, dt = f1 - f0;
      const h = Math.max(0, Math.hypot(cos * t, y0 + sinAlt * t) - RE);
      r += Math.exp(-h / 8) * dt; m += Math.exp(-h / 1.2) * dt; o += Math.max(0, 1 - Math.abs(h - 25) / 15) * dt;
    }
    const k = [[5.8e-3, 0.65e-3], [13.5e-3, 1.88e-3], [33.1e-3, 0.085e-3]];
    return k.map(([br, bo]) => Math.exp(-(br * r + 3.55e-3 * m + bo * o)));
  }

  /** @param {{mode:'sky'|'studio', hour:number, north:number, sun:number, sky:number}} s */
  update(s) {
    // Mover una lámpara no cambia el cielo: no hay que volver a pintarlo.
    const key = JSON.stringify(s); if (key === this.key) return; this.key = key;
    const studio = s.mode === 'studio', u = this.mat.uniforms;
    if (studio) {
      const a = (s.north + 38) * Math.PI / 180, el = 48 * Math.PI / 180;
      this.dir.set(-Math.sin(a) * Math.cos(el), Math.sin(el), Math.cos(a) * Math.cos(el));
      this.sunE.setRGB(1.0, 0.97, 0.93).multiplyScalar(0.62 * s.sun); this.radius = 0.07; this.albedo = 0.72;
    } else {
      sunDirection(s.hour, s.north, this.dir);
      const T = Sky.transmittance(this.dir.y), up = THREE.MathUtils.smoothstep(this.dir.y, -0.012, 0.03);
      const tl = T[0] * 0.2126 + T[1] * 0.7152 + T[2] * 0.0722, warm = 0.65;
      this.sunE.setRGB(...T.map(t => t * warm + tl * (1 - warm))).multiplyScalar(20 / Math.PI * 0.55 * up * s.sun); this.radius = 0.0065; this.albedo = 0.50;
    }
    u.uSolar.value = 24 * s.sky; u.uStudio.value = studio ? 1 : 0;
    u.uNight.value = 1 - THREE.MathUtils.smoothstep(this.dir.y, -0.25, 0.05);
    this.ground.setRGB(0, 0, 0);
    this.draw(this.small);
    this.renderer.readRenderTargetPixels(this.small, 0, 0, 64, 32, this.pixels);
    // Luz que recibe un suelo despejado: la que tiñe la mitad de abajo del cielo.
    const E = [0, 0, 0], px = this.pixels, dw = (2 * Math.PI / 64) * (Math.PI / 32);
    for (let j = 16; j < 32; j++) { const th = ((j + 0.5) / 32 - 0.5) * Math.PI, w = Math.sin(th) * Math.cos(th) * dw / Math.PI; for (let i = 0; i < 64; i++) for (let c = 0; c < 3; c++) E[c] += px[(j * 64 + i) * 4 + c] * w; }
    const lum = E[0] * 0.2126 + E[1] * 0.7152 + E[2] * 0.0722; for (let c = 0; c < 3; c++) E[c] = (E[c] + lum) / 2;
    const sy = Math.max(0, this.dir.y);
    this.open = E.slice();                               // cielo despejado sobre un plano, sin sol (/π)
    const col = [1.0, 0.985, 0.955];
    this.ground.setRGB(...E.map((e, c) => this.albedo * col[c] * (e + [this.sunE.r, this.sunE.g, this.sunE.b][c] * sy)));
    this.draw(this.map); this.draw(this.small);
    this.renderer.readRenderTargetPixels(this.small, 0, 0, 64, 32, this.pixels);
    this.project();
    const disc = this.backdrop.material.uniforms;
    disc.uDisc.value.copy(this.sunE).multiplyScalar(studio ? 0 : 60); disc.uCos.value = Math.cos(0.0075);
    const old = this.env; this.env = this.pmrem.fromEquirectangular(this.map.texture); old?.dispose();
  }

  /** Armónicos esféricos de la irradiancia (/π): comparar con ellos dice cuánto cielo ve un punto. */
  project() {
    const sh = this.sh, px = this.pixels, dw = (2 * Math.PI / 64) * (Math.PI / 32);
    for (const v of sh) v.set(0, 0, 0);
    const A = [1, 2 / 3, 2 / 3, 2 / 3, 0.25, 0.25, 0.25, 0.25, 0.25];
    for (let j = 0; j < 32; j++) for (let i = 0; i < 64; i++) {
      const th = ((j + 0.5) / 32 - 0.5) * Math.PI, ph = ((i + 0.5) / 64 - 0.5) * 2 * Math.PI, w = Math.cos(th) * dw;
      const x = Math.cos(th) * Math.cos(ph), y = Math.sin(th), z = Math.cos(th) * Math.sin(ph), o = (j * 64 + i) * 4;
      const lm = px[o] * 0.2126 + px[o + 1] * 0.7152 + px[o + 2] * 0.0722, b = [0.282095, 0.488603 * y, 0.488603 * z, 0.488603 * x, 1.092548 * x * y, 1.092548 * y * z, 0.315392 * (3 * z * z - 1), 1.092548 * x * z, 0.546274 * (x * x - y * y)];
      for (let k = 0; k < 9; k++) { const f = b[k] * w * A[k]; sh[k].x += (px[o] + lm) * 0.5 * f; sh[k].y += (px[o + 1] + lm) * 0.5 * f; sh[k].z += (px[o + 2] + lm) * 0.5 * f; }
    }
    const k = [0.282095, 0.488603, 0.488603, 0.488603, 1.092548, 1.092548, 0.315392, 1.092548, 0.546274];
    sh.forEach((v, i) => v.multiplyScalar(k[i]));
  }
}
export { quadVS };
