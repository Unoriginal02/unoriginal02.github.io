// Renderizador, cámara, jugador y bucle. Todo va en metros reales.
import * as THREE from '../lib.js';
import * as S from '../state.js';

export const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.toneMapping = THREE.NeutralToneMapping;
renderer.shadowMap.enabled = true; renderer.shadowMap.autoUpdate = false;
renderer.xr.enabled = true; renderer.xr.setReferenceSpaceType('local-floor');

export const scene = new THREE.Scene();
export const camera = new THREE.PerspectiveCamera(45, 1, 0.05, 500);
/** La plataforma sobre la que estás de pie. En VR se mueve y se escala ella, nunca el modelo. */
export const player = new THREE.Group(); player.add(camera); scene.add(player);

const frame = new Set(), after = new Set();
export const onFrame = (fn) => { frame.add(fn); };
export const onAfter = (fn) => { after.add(fn); };

let wrap = null;
export function mount(el) {
  wrap = el; el.append(renderer.domElement); resize();
  new ResizeObserver(resize).observe(el);
  renderer.setAnimationLoop(tick);
}
function resize() {
  const w = wrap.clientWidth || 1, h = wrap.clientHeight || 1;
  if (renderer.xr.isPresenting) return;
  renderer.setSize(w, h); camera.aspect = w / h; camera.updateProjectionMatrix(); wake();
}
// Si nada cambia no se pinta: el portátil no se calienta por tener el visor abierto.
let awake = 0, moved = 0; export const moving = () => performance.now() - moved < 350; export const wake = (ms = 500) => { awake = Math.max(awake, performance.now() + ms); };
/** Qué hacer cuando todo está quieto: lo rellena still.js. */
export const idle = { step: () => false }; let shots = 0;
const seen = new THREE.Matrix4();
let last = performance.now();
function tick(now) {
  const dt = Math.min(0.05, Math.max(0, (now - last) / 1000)); last = now;
  const xr = renderer.xr.isPresenting;
  for (const fn of frame) fn(dt, xr);
  camera.updateMatrixWorld(); if (!camera.matrixWorld.equals(seen)) { seen.copy(camera.matrixWorld); moved = now; wake(); }
  if (!xr && now > awake) { if (shots >= 0) shots = idle.step(shots) ? shots + 1 : shots && -1; return; }
  shots = 0;
  renderer.render(scene, camera);
  for (const fn of after) fn(dt, xr);
}

// ---------- Exposición automática ----------
// Igual que el ojo: al entrar en una habitación la imagen se abre, y al salir al sol se cierra.
const METER = 24;
const meter = new THREE.WebGLRenderTarget(METER, METER, { type: THREE.FloatType, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
const meterCam = new THREE.PerspectiveCamera(55, 1, 0.05, 500), pixels = new Float32Array(METER * METER * 4);
let goal = 1, current = 1, clock = 0, reading = false, snap = true;
export const resetExposure = () => { snap = true; clock = 1; due = true; wake(); };
// Medir obliga a dibujar la escena otra vez. En las gafas solo se hace si ha cambiado la luz o te has movido.
let due = true; const stood = new THREE.Vector3(); export const meterSoon = () => { due = true; };

/** Valor medio que hace que lo que miras quede bien expuesto, sin dejarse engañar por el cielo. */
function measure() {
  const l = [];
  for (let j = 0; j < METER; j++) for (let i = 0; i < METER; i++) {
    const o = (j * METER + i) * 4, v = pixels[o] * 0.2126 + pixels[o + 1] * 0.7152 + pixels[o + 2] * 0.0722;
    if (v > 0 && v < 1e4) l.push(v);
  }
  if (l.length < 20) return;
  l.sort((a, b) => a - b);
  const a = Math.floor(l.length * 0.25), b = Math.floor(l.length * 0.92); let s = 0;
  for (let i = a; i < b; i++) s += Math.log(l[i] + 1e-5);
  const mean = Math.exp(s / (b - a)), high = l[Math.floor(l.length * 0.97)];
  const night = S.get('mode') === 'sky' ? THREE.MathUtils.smoothstep(Math.abs(S.get('hour') - 13), 6, 8.5) : 0;   // de noche, que se note que es de noche
  goal = THREE.MathUtils.clamp(Math.min((0.62 - 0.26 * night) / mean, 4.2 / high), 0.05, 26);
}
onAfter((dt, xr) => {
  clock += dt;
  if (xr && !due && stood.distanceToSquared(camera.getWorldPosition(meterCam.position)) > 1) due = true;
  if (clock > (xr ? 1 : 0.12) && (!xr || due) && !reading && hooks.ready()) {
    clock = 0; reading = true; due = false; camera.getWorldPosition(stood);
    const e = renderer.xr.enabled, rt = renderer.getRenderTarget();
    const src = xr ? renderer.xr.getCamera() : camera;
    src.matrixWorld.decompose(meterCam.position, meterCam.quaternion, meterCam.scale); const k = meterCam.scale.x; meterCam.scale.set(1, 1, 1); meterCam.updateMatrixWorld(); meterCam.near = camera.near * k; meterCam.far = camera.far * k; meterCam.updateProjectionMatrix();
    renderer.xr.enabled = false; hooks.before(); renderer.setRenderTarget(meter); renderer.render(scene, meterCam); renderer.setRenderTarget(rt); hooks.after(); renderer.xr.enabled = e;
    renderer.readRenderTargetPixelsAsync(meter, 0, 0, METER, METER, pixels).then(() => { measure(); if (snap) { current = goal; snap = false; wake(); } else if (Math.abs(goal / current - 1) > 0.004) wake(); }, () => {}).finally(() => { reading = false; });
  }
  if (Math.abs(goal / current - 1) > 0.004) wake();
  current *= Math.exp(Math.log(goal / current) * Math.min(1, dt * 3.2));
  renderer.toneMappingExposure = current * 2 ** S.get('exposure');
});
S.on(['exposure', 'ao', 'ground', 'clay', 'presenting'], () => wake());
/** Lo que no debe contar al medir (paneles, lámparas, ayudas). */
export const hooks = { ready: () => true, before: () => {}, after: () => {} };
