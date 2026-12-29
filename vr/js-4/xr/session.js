// Dentro de las gafas: mandos, manos, andar, teletransporte y agarrar el mundo.
//
//   gatillo          pulsa el panel de la muñeca, coloca una lámpara o teletransporta
//   agarre           coge la lámpara que señalas; si no, arrastra el mundo. Con los dos, escala y gira
//   stick izquierdo  andar
//   stick derecho    a los lados gira 30°; arriba y abajo cambia de altura
// Con las manos, el pellizco hace de gatillo y de agarre.
//
// El modelo no se mueve nunca: lo que se desplaza y cambia de tamaño eres tú (`player`). Así la
// luz calculada sigue siendo válida pase lo que pase.

import * as THREE from '../lib.js';
import * as S from '../state.js';
import { renderer, scene, camera, player, onFrame, resetExposure } from '../view/viewer.js';
import * as W from '../view/world.js';
import * as nav from '../view/nav.js';
import * as lamps from '../view/lamps.js';
import * as panel from './panel.js';

const UP = new THREE.Vector3(0, 1, 0), DEAD = 0.15, MIN = 0.02, MAX = 60;
const v = new THREE.Vector3(), w = new THREE.Vector3(), a = new THREE.Vector3(), b = new THREE.Vector3(), origin = new THREE.Vector3(), dir = new THREE.Vector3(), rot = new THREE.Matrix4();
const inputs = [];

// ---------- Mandos y manos ----------
const rayGeo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3(0, 0, -1)]);
const JOINTS = ['wrist', 'thumb-metacarpal', 'thumb-phalanx-proximal', 'thumb-phalanx-distal', 'thumb-tip', ...['index', 'middle', 'ring', 'pinky'].flatMap(f => ['metacarpal', 'phalanx-proximal', 'phalanx-intermediate', 'phalanx-distal', 'tip'].map(j => `${f}-finger-${j}`))];

function build(index) {
  const aim = renderer.xr.getController(index), grip = renderer.xr.getControllerGrip(index), hand = renderer.xr.getHand(index);
  const ray = new THREE.Line(rayGeo, new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.75, toneMapped: false })); ray.visible = false; aim.add(ray);
  const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.018, 0.06, 4, 12), new THREE.MeshStandardMaterial({ color: 0x2a3238, roughness: 0.55 })); body.rotation.x = -Math.PI / 3; body.visible = false; grip.add(body);
  const dots = new THREE.InstancedMesh(new THREE.SphereGeometry(1, 8, 6), new THREE.MeshStandardMaterial({ color: 0xd9dde0, roughness: 0.7 }), 25); dots.frustumCulled = false; dots.visible = false; hand.add(dots);
  player.add(aim, grip, hand);
  const i = { aim, grip, hand, ray, body, dots, side: index ? 'right' : 'left', isHand: false, on: false, pointing: false, taken: false, grabbing: false, pad: null, lamp: null };
  aim.addEventListener('connected', ({ data }) => { i.on = true; if (data.handedness !== 'none') i.side = data.handedness; i.isHand = !!data.hand; i.pad = data.gamepad || null; i.source = data; ray.visible = body.visible = !i.isHand; });
  aim.addEventListener('disconnected', () => { release(i); i.on = i.pointing = false; i.pad = null; ray.visible = body.visible = dots.visible = false; });
  aim.addEventListener('selectstart', () => { if (!i.isHand) press(i); }); aim.addEventListener('selectend', () => { if (!i.isHand) lift(i); });
  aim.addEventListener('squeezestart', () => { if (!i.isHand) grab(i); }); aim.addEventListener('squeezeend', () => { if (!i.isHand) release(i); });
  hand.addEventListener('pinchstart', () => { press(i); if (!i.taken) grab(i); }); hand.addEventListener('pinchend', () => { release(i); lift(i); });
  return i;
}
const buzz = (i, k = 0.4, ms = 20) => { try { i.pad?.hapticActuators?.[0]?.pulse(k, ms); } catch { /* sin vibración */ } };
const wrist = () => inputs.find(i => i.on && i.side === 'left') || inputs.find(i => i.on) || null;
const pointer = () => { const l = wrist(); return inputs.find(i => i.on && i !== l) || null; };

function aimFrom(i) { i.aim.updateWorldMatrix(true, false); rot.extractRotation(i.aim.matrixWorld); origin.setFromMatrixPosition(i.aim.matrixWorld); dir.set(0, 0, -1).applyMatrix4(rot).normalize(); }
/** Rayo con el que se pulsa el panel: el del mando, o el dedo índice. */
function touchRay(i) {
  if (!i.isHand) { aimFrom(i); return true; }
  const tip = i.hand.joints?.['index-finger-tip'], base = i.hand.joints?.['index-finger-phalanx-proximal']; if (!tip || !base) return false;
  tip.getWorldPosition(origin); dir.copy(origin).sub(base.getWorldPosition(v)).normalize(); origin.addScaledVector(dir, -0.04 * player.scale.x); return true;
}

// ---------- Gatillo ----------
function press(i) {
  i.pointing = true; i.taken = false;
  if (i === pointer() && touchRay(i) && panel.press(origin, dir)) { i.taken = true; buzz(i); return; }
  if (i.isHand && !S.get('placing')) return;
  aimFrom(i);
  if (S.get('placing')) { const h = W.cast(origin, dir); if (h) { lamps.placeAt(h.point, h.normal); buzz(i, 0.7, 40); } S.set({ placing: false }); i.taken = true; return; }
  const l = lampAt(i); if (l !== null) { S.set({ lamp: l }); i.taken = true; buzz(i); }
}
function lift(i) {
  if (!i.pointing) return; i.pointing = false; panel.lift();
  if (!i.taken && !i.isHand && !i.grabbing && !S.get('lock')) { aimFrom(i); if (landing(w)) { stand(w); buzz(i); } }
  i.taken = false;
}

// ---------- Teletransporte ----------
const marker = new THREE.Group(), blue = { color: 0xffffff, transparent: true, depthTest: false, toneMapped: false };
const ring = new THREE.Mesh(new THREE.RingGeometry(0.17, 0.22, 40), new THREE.MeshBasicMaterial({ ...blue, opacity: 0.9, side: THREE.DoubleSide })); ring.rotation.x = -Math.PI / 2;
const shade = new THREE.Mesh(new THREE.RingGeometry(0.22, 0.25, 40), new THREE.MeshBasicMaterial({ ...blue, color: 0x12171b, opacity: 0.6, side: THREE.DoubleSide })); shade.rotation.x = -Math.PI / 2;
const stem = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3(0, -1, 0)]), new THREE.LineBasicMaterial({ ...blue, opacity: 0.4 }));
marker.add(ring, shade, stem); marker.visible = false; marker.traverse(o => { o.renderOrder = 45; }); scene.add(marker);

/** Primera superficie pisable que cruza el rayo; si no hay ninguna, el suelo. */
function landing(out) {
  a.copy(origin); let gone = 0;
  for (let k = 0; k < 24; k++) { const h = W.cast(a, dir, 200); if (!h) break; gone += h.distance; if (h.normal.y > 0.4 && gone > 0.2) { out.copy(h.point); return true; } a.copy(h.point).addScaledVector(dir, 1e-3 * player.scale.x + 1e-5); }
  if (dir.y >= -0.05) return false; const y = W.model?.prep.groundY || 0, t = (y - origin.y) / dir.y; if (t < 0.2 || t > 60 * Math.max(1, player.scale.x)) return false;
  out.copy(origin).addScaledVector(dir, t); return true;
}
function stand(p) { camera.getWorldPosition(v); player.position.x += p.x - v.x; player.position.z += p.z - v.z; player.position.y = p.y; tell(); }
const tell = () => S.set({ elevation: Math.round(player.position.y * 10) / 10, playerScale: player.scale.x });

// ---------- Agarrar: el mundo o una lámpara ----------
function lampAt(i) {
  let best = null, d = 0.045; const tip = i.isHand ? i.hand.joints?.['index-finger-tip'] : i.grip; tip?.getWorldPosition(b); if (!i.isHand) aimFrom(i);
  W.lamps.forEach((l, k) => { if (tip && b.distanceTo(l.position) < 0.12 * player.scale.x) { best = k; d = 0; return; } if (i.isHand) return; v.copy(l.position).sub(origin); const ang = v.angleTo(dir); if (ang < d) { d = ang; best = k; } }); return best;
}
let held = [], s0 = 1, yaw0 = 0, y0 = 0, span0 = 1, ang0 = 0; const p0 = new THREE.Vector3(), anchor = new THREE.Vector3();
const local = (i, out) => out.copy((i.isHand ? i.hand.joints?.wrist || i.hand : i.grip).position);
const toWorld = (p, out) => out.copy(p).multiplyScalar(player.scale.x).applyQuaternion(player.quaternion).add(player.position);
const yaw = (q) => Math.atan2(q.x, q.z);
function hold() {
  if (!held.length) return; s0 = player.scale.x; yaw0 = player.rotation.y; y0 = player.position.y; local(held[0], a);
  if (held.length > 1) { local(held[1], b); w.subVectors(b, a); span0 = Math.max(1e-4, w.length()); ang0 = yaw(w); a.add(b).multiplyScalar(0.5); }
  toWorld(a, anchor);
}
function grab(i) {
  if (i.taken) return; i.grabbing = true; const l = lampAt(i);
  if (l !== null) { i.lamp = W.lamps[l]; S.set({ lamp: l }); const src = i.isHand ? i.hand.joints.wrist : i.grip; src.updateWorldMatrix(true, false); i.lampAt = src.worldToLocal(i.lamp.position.clone()); buzz(i); return; }
  if (S.get('lock')) return; if (!held.includes(i)) held.push(i); hold();
}
function release(i) { i.grabbing = false; if (i.lamp) { i.lamp = null; W.remember(); } const k = held.indexOf(i); if (k >= 0) { held.splice(k, 1); hold(); } }
function drag() {
  for (const i of inputs) if (i.lamp) { const src = i.isHand ? i.hand.joints?.wrist : i.grip; if (!src) continue; v.copy(i.lampAt); src.updateWorldMatrix(true, false); src.localToWorld(v); if (v.distanceTo(i.lamp.position) > 2e-3 * player.scale.x) { i.lamp.position.copy(v); lamps.changed(false); } }
  if (!held.length) return; local(held[0], a);
  if (held.length === 1) { v.copy(a).multiplyScalar(player.scale.x).applyQuaternion(player.quaternion); player.position.subVectors(anchor, v); return tell(); }
  local(held[1], b); w.subVectors(b, a); const s = THREE.MathUtils.clamp(s0 * span0 / Math.max(1e-4, w.length()), MIN, MAX);
  player.rotation.set(0, yaw0 + ang0 - yaw(w), 0); player.scale.setScalar(s); a.add(b).multiplyScalar(0.5).multiplyScalar(s).applyQuaternion(player.quaternion);
  // La altura no cambia al escalarse: el suelo real y el del modelo siguen coincidiendo.
  player.position.set(anchor.x - a.x, y0, anchor.z - a.z); tell();
}

// ---------- Sticks ----------
let armed = true;
function sticks(dt) {
  if (S.get('lock')) return; let turn = 0, rise = 0, move = null;
  for (const i of inputs) { const x = i.on && !i.isHand && i.pad?.axes; if (!x?.length) continue; const s = { x: x[2] ?? x[0] ?? 0, y: x[3] ?? x[1] ?? 0 }; if (i.side === 'right') { turn = s.x; rise = -s.y; } else move = s; }
  if (move && Math.hypot(move.x, move.y) > DEAD) {
    camera.getWorldDirection(v).setY(0); if (v.lengthSq() < 1e-6) v.set(0, 0, -1); v.normalize(); w.crossVectors(v, UP); const k = 2.2 * player.scale.x * dt;
    player.position.addScaledVector(v, -move.y * k).addScaledVector(w, move.x * k);
  }
  if (Math.abs(rise) > 0.35 && Math.abs(rise) > Math.abs(turn)) { player.position.y += rise * 1.6 * player.scale.x * dt; tell(); }
  if (Math.abs(turn) > 0.7) { if (armed) { armed = false; camera.getWorldPosition(a); player.rotateY(turn > 0 ? -Math.PI / 6 : Math.PI / 6); player.updateMatrixWorld(true); camera.getWorldPosition(b); player.position.add(a.sub(b)); } } else if (Math.abs(turn) < 0.3) armed = true;
}

/** A tamaño real, de pie delante del modelo. Lo pequeño queda a la altura de una mesa. */
const start = new THREE.Vector3(); let settle = 0;
export function home() {
  held = []; const m = W.model; player.scale.setScalar(1); player.rotation.set(0, 0, 0); if (!m) { player.position.set(0, 0, 2); return tell(); }
  const small = Math.max(m.size.x, m.size.y, m.size.z) < 0.9; start.copy(spot); if (small) { v.copy(spot).setY(0).normalize(); start.copy(v).multiplyScalar(Math.max(m.size.x, m.size.z) / 2 + 0.42); }
  player.rotation.y = Math.atan2(start.x, start.z); player.updateMatrixWorld(true); camera.getWorldDirection(v); const off = Math.atan2(-v.x, -v.z) - Math.atan2(start.x, start.z); player.rotation.y -= off; player.updateMatrixWorld(true);
  camera.getWorldPosition(v); player.position.x += start.x - v.x; player.position.z += start.z - v.z; player.position.y = m.prep.groundY + (small ? -0.85 : 0); tell(); resetExposure();
}
const spot = new THREE.Vector3(0, 0, 3);

// ---------- Bucle ----------
const dummy = new THREE.Object3D(); let late = 0, best = 0.02, beat = 0;
onFrame((dt, xr) => {
  if (!xr) { marker.visible = false; return; }
  if (settle && --settle === 0) home();                    // en el primer fotograma aún no hay cabeza
  sticks(dt); drag(); player.updateMatrixWorld(true);
  const p = pointer(), l = wrist(), over = panel.update(l, p && touchRay(p) ? [origin, dir] : null);
  let show = false;
  for (const i of inputs) {
    if (!i.on) continue;
    if (!i.isHand) i.ray.scale.z = i === p && over ? over / player.scale.x : 4;
    const j = i.isHand && i.hand.joints; i.dots.visible = !!j?.wrist;
    if (i.dots.visible) { JOINTS.forEach((n, k) => { const o = j[n]; if (o) { dummy.position.copy(o.position); dummy.quaternion.copy(o.quaternion); dummy.scale.setScalar(Math.max(0.004, o.jointRadius || 0.008)); } else dummy.scale.setScalar(0); dummy.updateMatrix(); i.dots.setMatrixAt(k, dummy.matrix); }); i.dots.instanceMatrix.needsUpdate = true; }
    const placing = S.get('placing') && i === p && !over;
    if ((placing || (i.pointing && !i.taken && !i.grabbing && !S.get('lock'))) && !(i.isHand && !placing)) {
      aimFrom(i); let ok; if (placing) { const h = W.cast(origin, dir); ok = !!h; if (h) w.copy(h.point); } else ok = landing(w);
      if (ok) { show = true; marker.position.copy(w); marker.scale.setScalar(player.scale.x * (placing ? 0.4 : 1)); const y = (w.y - (W.model?.prep.groundY || 0)) / marker.scale.x; stem.visible = y > 0.05; stem.scale.y = Math.max(1e-3, y); }
    }
  }
  marker.visible = show;
  // Profundidad en las unidades de quien mira.
  const f = beat++ % 12 ? null : W.fitDepth(camera, 0.3), s = player.scale.x; if (f) { const n = THREE.MathUtils.clamp(f.near / s, 0.02, 0.06), far = Math.max(20, f.far / s); if (Math.abs(n / camera.near - 1) > 0.1 || Math.abs(far / camera.far - 1) > 0.1) { camera.near = n; camera.far = far; } }
  // La luz se calcula con lo que le sobra a cada fotograma: antes que nada, que no haya tirones.
  if (S.LITE) { if (dt < 0.03 || beat % 4 === 0) W.baker.step(0); return; }
  best = Math.min(best * 1.003, Math.max(dt, 0.005)); late = late * 0.9 + (dt > best * 1.5 ? 0.1 : 0); const k = W.baker; k.cap = THREE.MathUtils.clamp(k.cap * (late > 0.12 ? 0.85 : 1.01), 2e5, 6e6); k.budget = Math.min(k.budget, k.cap); k.step(best * 1150);
});

// ---------- Sesión ----------
let session = null; const view = { p: new THREE.Vector3(), q: new THREE.Quaternion() };
export const leave = () => session?.end();
export async function initVR(button, actions) {
  inputs.push(build(0), build(1)); panel.init({ ...actions, home, leave });
  W.events.addEventListener('arrive', home);
  const offer = async () => { let ok = false; try { ok = !!navigator.xr && await navigator.xr.isSessionSupported('immersive-vr'); } catch { /* no hay gafas */ } button.hidden = !ok; };
  offer(); navigator.xr?.addEventListener?.('devicechange', offer);
  button.onclick = async () => {
    if (session) return leave(); button.disabled = true;
    try {
      if (W.model) nav.standSpot(spot); renderer.xr.setFramebufferScaleFactor(S.get('quality') === 'low' ? 1 : 1.15);
      await renderer.xr.setSession(await navigator.xr.requestSession('immersive-vr', { optionalFeatures: ['local-floor', 'bounded-floor', 'hand-tracking', 'layers'] }));
    } catch (e) { console.error(e); } finally { button.disabled = false; }
  };
  S.on('presenting', (on) => { button.textContent = on ? 'Salir de VR' : 'Entrar en VR'; });
}
renderer.xr.addEventListener('sessionstart', async () => {
  session = renderer.xr.getSession(); if (S.get('nav') === 'walk') { S.set({ nav: 'orbit' }); } nav.orbit.enabled = false; view.p.copy(camera.position); view.q.copy(camera.quaternion); S.set({ presenting: true, placing: false, lamp: null }); settle = 3; W.baker.cap = 6e5;
  try { renderer.xr.setFoveation(S.LITE ? 1 : S.get('quality') === 'low' ? 0.6 : 0.3); } catch { /* no soportado */ }
  session.addEventListener('end', () => {
    session = null; held = []; for (const i of inputs) { i.lamp = null; i.grabbing = i.pointing = false; } player.position.set(0, 0, 0); player.rotation.set(0, 0, 0); player.scale.setScalar(1); marker.visible = false; W.baker.cap = 6e7;
    camera.position.copy(view.p); camera.quaternion.copy(view.q); camera.scale.set(1, 1, 1); camera.fov = 45; S.set({ presenting: false, hz: 0, elevation: 0, playerScale: 1 }); nav.orbit.enabled = true; dispatchEvent(new Event('resize')); if (W.model) nav.frame(false);
  });
  // En las propias gafas, 72 Hz fijos: vale más un ritmo que nunca falla que uno alto a trompicones.
  const r = session.supportedFrameRates; if (r?.length && session.updateTargetFrameRate) { const top = S.LITE ? Math.min(...r.filter(x => x >= 72), Math.max(...r)) : Math.max(...r); try { await session.updateTargetFrameRate(top); } catch { /* se queda como estaba */ } if (session) S.set({ hz: Math.round(session.frameRate || top) }); }
});
