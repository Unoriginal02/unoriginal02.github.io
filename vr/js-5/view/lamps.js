// Las lámparas que se colocan en el modelo: su bombilla visible y cómo se mueven con el ratón.
import * as THREE from '../lib.js';
import * as S from '../state.js';
import { renderer, scene, camera, onFrame, hooks, wake } from './viewer.js';
import * as W from './world.js';
import { orbit, pick } from './nav.js';
import { TransformControls } from '../../vendor/three/examples/jsm/controls/TransformControls.js';

export const group = new THREE.Group(); scene.add(group);
const ball = new THREE.SphereGeometry(1, 24, 16), ring = new THREE.RingGeometry(1.7, 2.0, 40);
const bulbs = [];

/** Rehace las bombillas a partir de la lista de lámparas del modelo. */
export function sync() {
  while (bulbs.length > W.lamps.length) group.remove(bulbs.pop());
  while (bulbs.length < W.lamps.length) {
    const b = new THREE.Mesh(ball, new THREE.MeshBasicMaterial({ toneMapped: false }));
    // A través de las paredes se intuye dónde están: si no, una lámpara dentro no se encuentra.
    const ghost = new THREE.Mesh(ball, new THREE.MeshBasicMaterial({ toneMapped: false, transparent: true, opacity: 0.28, depthTest: false })); ghost.renderOrder = 40; b.add(ghost);
    const mark = new THREE.Mesh(ring, new THREE.MeshBasicMaterial({ color: 0x12171b, toneMapped: false, transparent: true, depthTest: false, side: THREE.DoubleSide })); mark.renderOrder = 41; b.add(mark);
    b.userData = { ghost, mark }; group.add(b); bulbs.push(b);
  }
  W.lamps.forEach((l, i) => { const b = bulbs[i]; b.position.copy(l.position); const c = l.color.clone().multiplyScalar(1 / Math.max(l.color.r, l.color.g, l.color.b, 1e-3)).lerp(new THREE.Color(1, 1, 1), 0.35); b.material.color.copy(c); b.userData.ghost.material.color.copy(c); });
  const s = S.get('lamp'); if (s !== null && s >= W.lamps.length) S.set({ lamp: null }); attach(); wake();
}

/** Coloca una lámpara nueva separada de la superficie señalada. */
export function placeAt(point, normal) {
  if (W.lamps.length >= 12) return null;
  const off = THREE.MathUtils.clamp(W.model.prep.diag * 0.03, 1e-4, 0.35), p = point.clone();
  if (normal) { const free = W.cast(p.clone().addScaledVector(normal, off * 0.02), normal, off * 2)?.distance ?? Infinity; p.addScaledVector(normal, Math.min(off, free * 0.5)); }
  W.lamps.push(W.newLamp(p)); sync(); S.set({ lamp: W.lamps.length - 1, lamps: W.lamps.length }); changed(true); return W.lamps.at(-1);
}
export function remove(i) { W.lamps.splice(i, 1); S.set({ lamp: null, lamps: W.lamps.length }); sync(); changed(true); }
export function changed(save) { W.applyLight(); if (save) W.remember(); wake(); }

// ---------- Mover con el ratón ----------
const gizmo = new TransformControls(camera, renderer.domElement); gizmo.setSize(0.75); const helper = gizmo.getHelper(); scene.add(helper);
let moving = null;
function attach() { const i = S.get('lamp'), b = i === null || S.get('presenting') ? null : bulbs[i]; if (b) gizmo.attach(b); else gizmo.detach(); }
gizmo.addEventListener('dragging-changed', (e) => { orbit.enabled = !e.value && S.get('nav') === 'orbit'; S.set({ gizmo: e.value }); if (!e.value) W.remember(); });
gizmo.addEventListener('objectChange', () => { const l = W.lamps[S.get('lamp')]; if (l) { l.position.copy(gizmo.object.position); changed(false); } });
gizmo.addEventListener('change', () => wake());
S.on(['lamp', 'presenting'], () => { attach(); wake(); });

const el = renderer.domElement, ray = new THREE.Raycaster(), ndc = new THREE.Vector2(); let down = null;
const bulbUnder = (e) => { const r = el.getBoundingClientRect(); ndc.set((e.clientX - r.left) / r.width * 2 - 1, 1 - (e.clientY - r.top) / r.height * 2); ray.setFromCamera(ndc, camera); let best = null, d = 16 / r.height * 2;
  bulbs.forEach((b, i) => { const p = b.position.clone().project(camera); if (p.z > 1) return; const q = Math.hypot((p.x - ndc.x) * camera.aspect, p.y - ndc.y); if (q < d) { d = q; best = i; } }); return best; };
el.addEventListener('pointerdown', (e) => { down = [e.clientX, e.clientY, S.get('gizmo') || gizmo.axis]; });
el.addEventListener('pointerup', (e) => {
  if (!down || down[2] || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 5 || !W.model || e.button) return;
  if (S.get('roofing')) return;
  if (S.get('placing')) { const h = pick(e); if (h) { placeAt(h.point, h.normal); S.set({ placing: false }); } return; }
  if (document.pointerLockElement) return; const i = bulbUnder(e); if (i !== S.get('lamp')) S.set({ lamp: i });
});
addEventListener('keydown', (e) => { if (/^(INPUT|SELECT)$/.test(e.target.tagName) && e.target.type !== 'range') return; const i = S.get('lamp'); if (e.code === 'Escape') S.set({ placing: false, roofing: false, lamp: null }); if ((e.code === 'Delete' || e.code === 'Backspace') && i !== null) remove(i); });

const c = new THREE.Vector3(), q = new THREE.Quaternion();
onFrame((dt, xr) => {
  if (!bulbs.length) return; (xr ? renderer.xr.getCamera() : camera).getWorldPosition(c); camera.getWorldQuaternion(q);
  bulbs.forEach((b, i) => {
    const l = W.lamps[i]; if (!l) return; const d = c.distanceTo(b.position); if (gizmo.object !== b || !S.get('gizmo')) b.position.copy(l.position);
    b.scale.setScalar(Math.max(l.radius, d * (xr ? 0.006 : 0.0065))); b.userData.mark.visible = S.get('lamp') === i; b.userData.mark.quaternion.copy(q);
  });
});
hooks.before = () => { group.visible = helper.visible = false; }; hooks.after = () => { group.visible = true; helper.visible = !!gizmo.object; };
W.events.addEventListener('built', () => { S.set({ lamp: null, lamps: W.lamps.length }); sync(); });
