// Imagen quieta: cuando la cámara se para y la luz ya está calculada, se repite la misma vista
// moviéndola menos de un píxel cada vez y se promedia. Desaparecen los escalones de los bordes, y
// el borde de cada sombra del sol se calcula en el propio píxel en vez de leerse de la textura.
// Dura medio segundo y luego no gasta nada; al moverse o en las gafas no interviene.
import * as THREE from '../lib.js';
import { renderer, scene, camera, hooks, idle } from './viewer.js';
import { TRACE } from '../light/baker.js';
import { lit } from '../light/lit.js';
import * as W from './world.js';

const SHOTS = 32;
const U = (value) => ({ value });
const sunMat = new THREE.RawShaderMaterial({
  glslVersion: THREE.GLSL3, blending: THREE.NoBlending,
  uniforms: { ...W.baker.shared, uSun: W.baker.mSun.uniforms.uSun, uRadius: W.baker.mSun.uniforms.uRadius, tSunVis: lit.tSunVis, uFade: lit.uFade, uGround: U(0), uShot: U(0) },
  vertexShader: /* glsl */`
    precision highp float; precision highp sampler2D;
    in vec3 position, normal; in vec2 lm; uniform mat4 modelMatrix, viewMatrix, projectionMatrix; uniform sampler2D tSunVis; uniform float uGround;
    out vec3 vW, vN; out vec2 vLm; out float vZ, vSun; flat out float vS;
    void main() {
      vec4 w = modelMatrix * vec4(position, 1.0), v = viewMatrix * w; vW = w.xyz; vN = mat3(modelMatrix) * normal; vZ = v.z; gl_Position = projectionMatrix * v; gl_PointSize = 1.0;
      vS = uGround > 0.5 ? 0.0 : step(lm.x, 0.0); vLm = uGround > 0.5 ? lm : abs(lm); vSun = vS > 0.5 ? textureLod(tSunVis, vLm, 0.0).r : 0.0;
    }`,
  fragmentShader: /* glsl */`
    ${TRACE}
    in vec3 vW, vN; in vec2 vLm; in float vZ, vSun; flat in float vS;
    uniform sampler2D tSunVis; uniform vec3 uSun; uniform vec4 uFade; uniform float uRadius, uGround; uniform int uShot; out vec4 color;
    void main() {
      // Del modelo, no comparando con los píxeles vecinos: en el borde de la zona afinada algunas gráficas la sacan mal y dibujan un contorno.
      vec3 G = normalize(gl_FrontFacing ? vN : -vN);
      float lo = vSun, hi = vSun;
      if (vS < 0.5) {
        vec2 e = 1.0 / vec2(textureSize(tSunVis, 0)); lo = 1.0; hi = 0.0;
        for (int y = -2; y <= 2; y++) for (int x = -2; x <= 2; x++) { float v = textureLod(tSunVis, vLm + vec2(x, y) * e * 1.5, 0.0).r; lo = min(lo, v); hi = max(hi, v); }
        if (uGround > 0.5 && max(abs(vW.x - uFade.x), abs(vW.z - uFade.y)) > uFade.w) lo = hi = 1.0;
      } else if (lo > 0.002 && hi < 0.998) { lo = 0.0; hi = 1.0; }
      float lit = lo;
      if (hi - lo > 0.01) {                                  // solo aquí pasa el borde de una sombra
        lit = 0.0; ivec2 p = ivec2(gl_FragCoord.xy); vec2 r = jitter(p, 1); mat3 B = basis(uSun); int n = uRadius > 0.02 ? 4 : 2; Hit h;
        vec3 o = vW + G * max(uEps, 1e-4 * -vZ);
        for (int i = 0; i < n; i++) {
          vec2 a = seq(r, uShot * n + i); float m = sqrt(a.x) * uRadius, f = a.y * 6.2831853; vec3 d = normalize(uSun + B[0] * (m * cos(f)) + B[1] * (m * sin(f)));
          if (dot(G, d) > 0.0 && !trace(o, d, 1e9, true, h)) lit += 1.0 / float(n);
        }
      }
      color = vec4(lit, vZ, 0.0, 1.0);
    }`,
});
const quadVS = 'out vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }';
const flat = (fragmentShader, uniforms, extra) => new THREE.ShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: quadVS, fragmentShader, uniforms, depthTest: false, depthWrite: false, toneMapped: false, blending: THREE.NoBlending, ...extra });
const addMat = flat('in vec2 vUv; uniform sampler2D tNew; uniform float uK; out vec4 color; void main() { color = vec4(texture(tNew, vUv).rgb, uK); }', { tNew: U(null), uK: U(1) }, { transparent: true, blending: THREE.CustomBlending, blendSrc: THREE.SrcAlphaFactor, blendDst: THREE.OneMinusSrcAlphaFactor });
const showMat = flat('in vec2 vUv; uniform sampler2D tBase, tSum; uniform float uK; out vec4 color; void main() { color = vec4(mix(texture(tBase, vUv).rgb, texture(tSum, vUv).rgb, uK), 1.0); }', { tBase: U(null), tSum: U(null), uK: U(0) });
const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2)), flatCam = new THREE.Camera(); quad.frustumCulled = false;

let compiled = false;
{ const warm = new THREE.Scene(); for (const m of [sunMat, addMat, showMat]) warm.add(new THREE.Mesh(quad.geometry, m)); renderer.compileAsync(warm, flatCam).then(() => { compiled = true; }); }

const size = new THREE.Vector2(); let base = null, shot = null, sum = null, sun = null;
function fit() {
  renderer.getDrawingBufferSize(size); const w = size.x, h = size.y; if (base?.image.width === w && base.image.height === h) return;
  for (const t of [base, shot, sum, sun]) t?.dispose();
  base = new THREE.FramebufferTexture(w, h); shot = new THREE.FramebufferTexture(w, h);
  const o = { minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, type: THREE.HalfFloatType, generateMipmaps: false };
  sum = new THREE.WebGLRenderTarget(w, h, { ...o, depthBuffer: false }); sun = new THREE.WebGLRenderTarget(w, h, { ...o, format: THREE.RGFormat });
}
function paint(material, target) { quad.material = material; renderer.setRenderTarget(target); const c = renderer.autoClear; renderer.autoClear = false; renderer.render(quad, flatCam); renderer.autoClear = c; }

/** Sol visto desde cada píxel. El suelo va aparte porque su luz se lee de otra forma. */
function sunPass(m, n) {
  const g = m.ground, shown = g?.visible, sky = W.sky.backdrop.visible, c = renderer.autoClear, col = renderer.getClearColor(new THREE.Color()), al = renderer.getClearAlpha();
  // Cada pared son dos caras en el mismo sitio, con su luz cada una: solo cuenta la que mira hacia aquí.
  sunMat.side = m.prep.stats.dense ? THREE.DoubleSide : THREE.FrontSide;
  hooks.before(); W.sky.backdrop.visible = false; renderer.setClearColor(0, 0); sunMat.uniforms.uShot.value = n; scene.overrideMaterial = sunMat; renderer.setRenderTarget(sun);
  if (g) g.visible = false; renderer.render(scene, camera);
  if (shown) { const kids = W.root.children.map(o => o.visible), parts = m.static.children.map(o => o.visible); W.root.children.forEach((o) => { o.visible = o === m.static; }); m.static.children.forEach((o) => { o.visible = o === g; }); sunMat.uniforms.uGround.value = 1; sunMat.uniformsNeedUpdate = true; renderer.autoClear = false; renderer.render(scene, camera); sunMat.uniforms.uGround.value = 0; sunMat.uniformsNeedUpdate = true; W.root.children.forEach((o, i) => { o.visible = kids[i]; }); m.static.children.forEach((o, i) => { o.visible = parts[i]; }); }
  if (g) g.visible = shown;
  scene.overrideMaterial = null; W.sky.backdrop.visible = sky; renderer.autoClear = c; renderer.setClearColor(col, al); hooks.after();
}

/** Una toma más. Devuelve false cuando ya no queda nada por afinar. */
idle.step = (n) => {
  const m = W.model; if (n > SHOTS || !compiled || !m?.prep || !W.baker.ready || W.baker.job || W.baker.progress < 1) return false;
  fit(); const { x: w, y: h } = size;
  if (n === 0) { renderer.setRenderTarget(null); renderer.render(scene, camera); renderer.copyFramebufferToTexture(base); return true; }
  camera.setViewOffset(w, h, (n * 0.7548776662466927) % 1 - 0.5, (n * 0.5698402909980532) % 1 - 0.5, w, h);
  try {
    if (!m.mixer && !W.baker.night) { sunPass(m, n - 1); lit.tSunPix.value = sun.texture; lit.uSunPix.value = 1; }
    renderer.setRenderTarget(null); renderer.render(scene, camera); renderer.copyFramebufferToTexture(shot);
  } finally { lit.uSunPix.value = 0; lit.tSunPix.value = null; camera.clearViewOffset(); }
  addMat.uniforms.tNew.value = shot; addMat.uniforms.uK.value = 1 / n; paint(addMat, sum);
  // Las primeras tomas tienen grano: se sigue viendo la imagen normal y se funde con la fina.
  showMat.uniforms.tBase.value = base; showMat.uniforms.tSum.value = sum.texture; showMat.uniforms.uK.value = THREE.MathUtils.smoothstep(n, 6, 18); paint(showMat, null);
  return true;
};
