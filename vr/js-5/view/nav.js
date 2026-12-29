// Moverse con ratón, teclado o dedos: orbitar alrededor del modelo o recorrerlo a pie.
import * as THREE from '../lib.js';
import * as S from '../state.js';
import { renderer, camera, onFrame, wake } from './viewer.js';
import * as W from './world.js';
import { OrbitControls } from '../../vendor/three/examples/jsm/controls/OrbitControls.js';

const el = renderer.domElement;
export const EYE = 1.65;
export const orbit = new OrbitControls(camera, el);
orbit.enableDamping = true; orbit.dampingFactor = 0.09; orbit.zoomToCursor = true; orbit.screenSpacePanning = true;
orbit.addEventListener('change', () => wake());

const v = new THREE.Vector3(), w = new THREE.Vector3(), UP = new THREE.Vector3(0, 1, 0);
let flight = null;

/** Encaja el modelo entero en pantalla. */
export function frame(animated = true) {
  const m = W.model; if (!m) return; if (S.get('nav') === 'walk') S.set({ nav: 'orbit' });
  const c = m.box.getCenter(new THREE.Vector3()), dir = new THREE.Vector3(0.62, 0.34, 0.85).normalize();
  const cam = camera.clone(); cam.position.copy(c).add(dir); cam.lookAt(c); cam.updateMatrixWorld();
  const x = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 0), y = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 1);
  const ty = Math.tan(camera.fov * Math.PI / 360), tx = ty * camera.aspect; let d = 0;
  for (let i = 0; i < 8; i++) {
    v.set(i & 1 ? m.box.max.x : m.box.min.x, i & 2 ? m.box.max.y : m.box.min.y, i & 4 ? m.box.max.z : m.box.min.z).sub(c);
    d = Math.max(d, v.dot(dir) + Math.max(Math.abs(v.dot(x)) / tx, Math.abs(v.dot(y)) / ty));
  }
  orbit.minDistance = m.prep.diag * 1e-3; orbit.maxDistance = m.prep.diag * 12;
  fly(c.clone().addScaledVector(dir, d * 1.18), c, animated);
}
function fly(position, target, animated) {
  if (!animated || matchMedia('(prefers-reduced-motion: reduce)').matches) { camera.position.copy(position); orbit.target.copy(target); orbit.update(); flight = null; wake(); return; }
  flight = { t: 0, p0: camera.position.clone(), p1: position, t0: orbit.target.clone(), t1: target };
}

// ---------- A pie ----------
const keys = new Set(), look = { yaw: 0, pitch: 0 }; let feet = 0, flying = false;
/** Te pone de pie delante del modelo, por el lado desde el que lo miras. */
export function standSpot(out = new THREE.Vector3()) {
  const m = W.model, c = m.box.getCenter(new THREE.Vector3()); v.copy(camera.position).sub(c).setY(0); if (v.lengthSq() < 1e-6) v.set(0, 0, 1); v.normalize();
  const half = Math.max(m.size.x, m.size.z) / 2, gap = Math.min(4, Math.max(1.1, m.prep.diag * 0.35));
  // Hasta el borde de la caja en esa dirección, y un par de pasos más.
  const edge = Math.min(Math.abs(m.size.x / 2 / (v.x || 1e-6)), Math.abs(m.size.z / 2 / (v.z || 1e-6)), half * 1.5);
  return out.copy(c).addScaledVector(v, edge + gap).setY(m.prep.groundY);
}
export function walkTo(point) { camera.position.set(point.x, point.y + EYE, point.z); feet = point.y; flying = false; wake(); }

S.on('nav', (mode) => {
  orbit.enabled = mode === 'orbit'; flight = null; keys.clear(); camera.fov = mode === 'walk' ? 68 : 45; camera.updateProjectionMatrix();
  if (mode === 'walk') {
    if (!W.model) return S.set({ nav: 'orbit' });
    const c = W.model.box.getCenter(new THREE.Vector3()); walkTo(standSpot(w)); w.copy(c).sub(camera.position);
    look.yaw = Math.atan2(-w.x, -w.z); look.pitch = THREE.MathUtils.clamp(Math.atan2(Math.min(w.y, 1.5), Math.hypot(w.x, w.z)), -0.5, 0.5);
  } else {
    if (document.pointerLockElement) document.exitPointerLock();
    camera.getWorldDirection(v); const d = W.cast(camera.position, v)?.distance ?? (W.model?.prep.diag || 5) * 0.4; orbit.target.copy(camera.position).addScaledVector(v, d); camera.rotation.z = 0; orbit.update();
  }
  wake();
});
const typing = (e) => /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName) && e.target.type !== 'range';
addEventListener('keydown', (e) => { if (typing(e) || e.ctrlKey || e.metaKey || e.altKey) return; keys.add(e.code); if (S.get('nav') === 'walk' && /^(Space|Arrow)/.test(e.code)) e.preventDefault(); if (e.code === 'KeyF') { if (S.get('nav') === 'walk') flying = false; else frame(); } });
addEventListener('keyup', (e) => keys.delete(e.code)); addEventListener('blur', () => keys.clear());

const turn = (dx, dy, k) => { look.yaw -= dx * k; look.pitch = THREE.MathUtils.clamp(look.pitch - dy * k, -1.5, 1.5); wake(); };
const fingers = new Map(); let step = 0;
el.addEventListener('pointerdown', (e) => {
  if (S.get('nav') !== 'walk' || S.get('placing') || S.get('roofing')) return; fingers.set(e.pointerId, [e.clientX, e.clientY]);
  if (e.pointerType === 'mouse' && e.button === 0 && !document.pointerLockElement && !S.get('gizmo')) el.requestPointerLock?.()?.catch?.(() => {});
});
addEventListener('pointermove', (e) => {
  if (S.get('nav') !== 'walk') return;
  if (document.pointerLockElement === el) return turn(e.movementX, e.movementY, 0.0022);
  const f = fingers.get(e.pointerId); if (!f || S.get('gizmo')) return; const dx = e.clientX - f[0], dy = e.clientY - f[1]; fingers.set(e.pointerId, [e.clientX, e.clientY]);
  if (fingers.size > 1) step += dy * 0.012; else turn(-dx, -dy, 0.004);
});
for (const t of ['pointerup', 'pointercancel']) addEventListener(t, (e) => fingers.delete(e.pointerId));

const ray = new THREE.Raycaster(), ndc = new THREE.Vector2();
/** Lo que hay en la pantalla bajo un punto (o en el centro, si el ratón está capturado). */
/** La línea de la mirada que pasa por el puntero. */
export function aim(e) {
  const r = el.getBoundingClientRect(); if (document.pointerLockElement === el) ndc.set(0, 0); else ndc.set((e.clientX - r.left) / r.width * 2 - 1, 1 - (e.clientY - r.top) / r.height * 2);
  camera.updateMatrixWorld(); ray.setFromCamera(ndc, camera); return ray.ray;
}
export function pick(e) { const r = aim(e); return W.cast(r.origin, r.direction); }
el.addEventListener('dblclick', (e) => {
  if (S.get('placing') || S.get('roofing') || !W.model) return; const h = pick(e); if (!h) return;
  if (S.get('nav') === 'walk') { const y = h.normal.y > 0.5 ? h.point.y : W.floorBelow(h.point.clone().addScaledVector(h.normal, 0.35)); if (y !== null) walkTo(h.point.addScaledVector(h.normal, h.normal.y > 0.5 ? 0 : 0.35).setY(y)); }
  else { const d = camera.position.distanceTo(h.point); v.copy(camera.position).sub(h.point).normalize(); fly(h.point.clone().addScaledVector(v, Math.max(d * 0.55, W.model.prep.diag * 0.02)), h.point, true); }
});

onFrame((dt, xr) => {
  if (xr || !W.model) return;
  if (S.get('nav') === 'orbit') {
    if (flight) { flight.t = Math.min(1, flight.t + dt / 0.7); const k = 1 - (1 - flight.t) ** 3; camera.position.lerpVectors(flight.p0, flight.p1, k); orbit.target.lerpVectors(flight.t0, flight.t1, k); if (flight.t === 1) flight = null; wake(); }
    orbit.update(); return;
  }
  const on = (...c) => c.some(x => keys.has(x)) ? 1 : 0;
  const f = on('KeyW', 'ArrowUp') - on('KeyS', 'ArrowDown') + step / Math.max(dt, 1e-3) * 0.6, s = on('KeyD', 'ArrowRight') - on('KeyA', 'ArrowLeft'), up = on('Space', 'KeyE') - on('KeyC', 'KeyQ'); step = 0;
  const speed = 1.7 * (on('ShiftLeft', 'ShiftRight') ? 2.6 : 1) * dt;
  camera.rotation.set(look.pitch, look.yaw, 0, 'YXZ'); v.set(-Math.sin(look.yaw), 0, -Math.cos(look.yaw)); w.crossVectors(v, UP);
  camera.position.addScaledVector(v, f * speed).addScaledVector(w, s * speed);
  if (up) { flying = true; feet += up * speed; }
  if (!flying) {
    // Los pies buscan el suelo: suben peldaños de hasta medio metro y bajan los que haga falta.
    v.copy(camera.position).setY(feet + 0.5); const y = W.floorBelow(v) ?? W.model.prep.groundY, k = Math.min(1, dt * (y > feet ? 12 : 9)); feet += (y - feet) * k;
  }
  if (f || s || up || Math.abs(camera.position.y - feet - EYE) > 1e-4) wake(); camera.position.y = feet + EYE;
});
