// El modelo abierto: su geometría preparada, sus materiales, la luz y las lámparas.
import { Notice } from '../notice.js';
import * as THREE from '../lib.js';
import * as S from '../state.js';
import { renderer, scene, camera, resetExposure, meterSoon, onFrame, wake } from './viewer.js';
import { Sky } from '../light/sky.js';
import { Baker, QUALITY } from '../light/baker.js';
import { LiteBaker, LITE_QUALITY } from '../light/lite.js';
import { findRoof, roofGroups, onRoof } from '../core/roof.js';
import { lit, makeLit } from '../light/lit.js';
import { readModel, objMaterials, guessUnit } from '../formats/index.js';
import { flatten } from '../core/flatten.js';
import { kindOf, toStandard } from '../formats/materials.js';
import { MeshBVH } from '../../vendor/three-mesh-bvh/build/index.module.js';

export const sky = new Sky(renderer);
export const baker = S.LITE ? new LiteBaker(renderer) : new Baker(renderer); Object.assign(lit, baker.spots.uniforms);
// Las sombras de las lámparas siguen a la lámpara al momento. En las gafas, dos caras por fotograma para no dar tirones.
onFrame((dt, xr) => { const s = baker.spots; if (s.queue.length || s.now) { baker.guarded(() => s.flush(xr ? 2 : Infinity)); wake(); } });
const Matte = S.LITE ? THREE.MeshLambertMaterial : THREE.MeshStandardMaterial, rough = (roughness) => S.LITE ? {} : { roughness };
export const root = new THREE.Group(); scene.add(root, sky.backdrop);
export const lamps = [];

const CLAY = new THREE.Color(0xdcd8d0);
const clay = makeLit(new Matte({ color: CLAY, ...rough(0.85) }));
const groundMat = makeLit(new Matte({ ...rough(0.95), transparent: true, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 4 }), true);

export let model = null;

// ---------- Worker ----------
let worker = null, seq = 0; const waiting = new Map();
function call(type, args = {}, transfer = [], onProgress) {
  if (!worker) {
    worker = new Worker(new URL('../core/geometry.worker.js', import.meta.url), { type: 'module' });
    worker.onmessage = ({ data }) => {
      if (data.progress !== undefined) { for (const w of waiting.values()) w.onProgress?.(data.progress); return; }
      const w = waiting.get(data.id); waiting.delete(data.id); data.error ? w.no(new Error(data.error)) : w.ok(data.result);
    };
    worker.onerror = (e) => { for (const w of waiting.values()) w.no(new Error(e.message || 'Fallo al preparar la geometría')); waiting.clear(); worker = null; };
  }
  return new Promise((ok, no) => { const id = ++seq; waiting.set(id, { ok, no, onProgress }); worker.postMessage({ id, type, ...args }, transfer); });
}

// ---------- Abrir ----------
const QUARTER = { x: [1, 0, 0, 0, 0, -1, 0, 1, 0], y: [0, 0, 1, 0, 1, 0, -1, 0, 0], z: [0, -1, 0, 1, 0, 0, 0, 0, 1] };
const mul = (a, b) => { const o = []; for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) o.push(a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c]); return o; };

export async function open(file, report = () => {}) {
  report('Leyendo el archivo…');
  const src = await readModel(file, renderer);
  const m = { name: file.name, ext: src.ext, notes: src.notes, clips: src.clips, unitKnown: true, extras: [], fileLamps: [], roofs: [], object: null };
  let info;
  if (src.raw) {
    info = await call('parseOBJ', { buffer: src.raw }, [src.raw]);
    if (!info.names.length && !info.lines) throw new Notice('El .obj no tiene ninguna cara.');
    const r = await objMaterials(info.names, info.libs, src);
    m.materials = r.materials; src.unit = info.unit;
    info.hasColor.forEach((c, i) => { if (c) { m.materials[i].vertexColors = true; if (!r.found) m.materials[i].color.set(0xffffff); } });
    if (!r.found && info.libs.length) m.notes.push(`Falta «${info.libs[0]}». Los colores del modelo viven en ese archivo: súbelo a la misma carpeta y saldrán. Los cristales se han reconocido por el nombre.`);
    else if (r.found === 'partial') m.notes.push('Faltan algunas texturas junto al modelo.');
    if (info.lines) { const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(info.lines, 3)); m.extras.push(new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: 0x333333 }))); }
    m.triangles = info.triangles;
  } else {
    report('Preparando la geometría…');
    const animated = m.clips.length > 0, f = flatten(src.object, animated);
    m.materials = f.materials; m.extras = f.extras; m.fileLamps = f.lamps; m.triangles = f.triangles;
    if (animated) m.object = src.object;
    m.links = f.groups.map(g => g.meshId);
    info = await call('setGroups', { groups: f.groups }, f.groups.flatMap(g => [g.position, g.normal, g.uv, g.uv1, g.color, g.index].filter(Boolean).map(a => a.buffer)));
  }
  m.kinds = m.materials.map(x => ({ kind: kindOf(x), doubleSided: x.side === THREE.DoubleSide }));
  const box = new THREE.Box3(); if (info.bounds.min[0] <= info.bounds.max[0]) box.set(new THREE.Vector3(...info.bounds.min), new THREE.Vector3(...info.bounds.max));
  for (const e of m.extras) box.expandByObject(e);
  if (box.isEmpty()) throw new Notice('El archivo no contiene geometría visible.');
  const size = box.getSize(new THREE.Vector3());
  m.rawSize = size; m.unitKnown = src.unit !== null; m.unit = src.unit ?? guessUnit(src.ext, Math.max(size.x, size.y, size.z));
  m.fileUnit = m.unit; m.matrix = src.up === 'z' ? [1, 0, 0, 0, 0, 1, 0, -1, 0] : [1, 0, 0, 0, 1, 0, 0, 0, 1];
  m.release = src.release || src.net?.release;
  const old = model; model = m;
  try { const saved = JSON.parse(localStorage.getItem('vmv:' + m.name) || 'null'); if (saved) { m.unit = saved.unit ?? m.unit; m.matrix = saved.matrix ?? m.matrix; m.savedLamps = saved.lamps; m.roofs = saved.roofs || []; } } catch { /* nada guardado */ }
  try { await build(report, old); } catch (e) { model = old; throw e; }
  return m;
}

const packLamps = (k = 1) => lamps.map(l => ({ p: l.position.clone().multiplyScalar(k).toArray(), radius: l.radius, power: l.power * k * k, kelvin: l.kelvin }));
export function remember() {
  if (!model) return;
  try { localStorage.setItem('vmv:' + model.name, JSON.stringify({ unit: model.unit, matrix: model.matrix, lamps: packLamps(), roofs: model.roofs })); } catch { /* da igual */ }
}

/** Coloca, despliega y enciende. Se repite al girar o al cambiar de unidad. */
async function build(report, old) {
  const m = model, q = (S.LITE ? LITE_QUALITY : QUALITY)[S.get('quality')];
  report('Preparando la geometría…', 0);
  let extra = null;
  if (m.extras.length) { const b = new THREE.Box3(); for (const e of m.extras) b.expandByObject(e); extra = new Float32Array(24); for (let i = 0; i < 8; i++) extra.set([i & 1 ? b.max.x : b.min.x, i & 2 ? b.max.y : b.min.y, i & 4 ? b.max.z : b.min.z], i * 3); }
  const prep = await call('prepare', { kinds: m.kinds, matrix: m.matrix, scale: m.unit, atlas: q.atlas, ground: true, extra, lite: S.LITE, roofs: m.roofs.flatMap(roofGroups) }, [], (f) => report('Preparando la geometría…', f));
  clear(old && old !== m ? old : null);
  m.prep = prep; m.size = new THREE.Vector3(...prep.max.map((v, a) => v - prep.min[a])); if (m.roofs.length) m.size.y = prep.top - prep.min[1];
  m.box = new THREE.Box3(new THREE.Vector3(...prep.min), new THREE.Vector3(...prep.max));
  const M = m.matrix, s = m.unit, o = prep.offset;
  m.place = new THREE.Matrix4().set(M[0] * s, M[1] * s, M[2] * s, o[0], M[3] * s, M[4] * s, M[5] * s, o[1], M[6] * s, M[7] * s, M[8] * s, o[2], 0, 0, 0, 1);

  m.parts = []; m.static = new THREE.Group(); root.add(m.static);
  const byMesh = new Map();
  prep.meshes.forEach((d, i) => {
    if (!d) return;
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(d.position, 3)); g.setAttribute('normal', new THREE.BufferAttribute(d.normal, 3)); g.setAttribute('lm', new THREE.BufferAttribute(d.lm, 2));
    if (d.uv) g.setAttribute('uv', new THREE.BufferAttribute(d.uv, 2)); if (d.uv1) g.setAttribute('uv1', new THREE.BufferAttribute(d.uv1, 2)); if (d.color) g.setAttribute('color', new THREE.BufferAttribute(d.color, d.colorSize));
    g.setIndex(new THREE.BufferAttribute(d.index, 1));
    const material = d.ground ? groundMat : i >= m.kinds.length ? litMaterial(toStandard(null), { kind: 'opaque' }, false, i) : litMaterial(m.materials[i], m.kinds[i], d.twoSided, i);
    const glass = m.kinds[i]?.kind === 'glass';
    for (const geo of d.ground ? [horizon(d, prep)] : blocks(g)) {
      const mesh = new THREE.Mesh(geo, material); mesh.matrixAutoUpdate = false; mesh.userData = { material, glass };
      if (d.ground) { m.ground = mesh; mesh.renderOrder = -10; mesh.visible = S.get('ground'); }
      if (glass) mesh.renderOrder = 10;
      if (!d.ground && i >= m.kinds.length && (i - m.kinds.length) % 2) mesh.visible = false;      // la tapa de un techo: solo da sombra
      if (m.links?.[i] && !d.ground) { mesh.visible = false; if (!byMesh.has(m.links[i])) byMesh.set(m.links[i], d.inputLm); }
      m.static.add(mesh);
    }
    m.parts.push({ geometry: g, material, ground: d.ground, cutout: m.kinds[i]?.kind === 'cutout' });
  });
  if (m.object) animate(m, byMesh);
  if (m.extras.length) { const h = new THREE.Group(); h.matrixAutoUpdate = false; h.matrix.copy(m.place); for (const e of m.extras) { const c = e.parent && !m.object ? e.clone(false) : e; if (m.object && e.parent) continue; e.updateMatrixWorld(true); c.matrixAutoUpdate = false; c.matrix.copy(e.matrixWorld); if (c.isPoints) { c.material = c.material.clone(); c.material.sizeAttenuation = false; c.material.size = 2; } h.add(c); } root.add(h); m.extraRoot = h; }

  // Árbol en la CPU, para pisar suelos, apuntar y colocar lámparas.
  const b = prep.bvh; if (b) { const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(b.position, 3)); g.setIndex(new THREE.BufferAttribute(b.index, 1)); m.bvh = MeshBVH.deserialize({ roots: b.roots, index: b.index, indirectBuffer: b.indirect, version: 1 }, g, { setIndex: false }); }
  report('Encendiendo la luz…');
  if (prep.gpu || prep.casters) { baker.setScene(prep, m.parts, q); baker.spots.setScene(prep, m.parts); }
  lamps.length = 0;
  if (m.savedLamps) for (const l of m.savedLamps) lamps.push(newLamp(new THREE.Vector3(...l.p), l));
  else for (const l of m.fileLamps) { const p = l.getWorldPosition(new THREE.Vector3()).applyMatrix4(m.place); if (lamps.length < 12) lamps.push(newLamp(p, { power: Math.min(40, l.intensity / 40), color: l.color })); }
  m.savedLamps = null; m.fileLamps = [];
  applyClay(); applyLight(); resetExposure(); events.dispatchEvent(new Event('built'));
}
/** Parte una malla grande en bloques del espacio: los que quedan fuera de la vista no se dibujan. */
function blocks(g) {
  const ix = g.index.array, T = ix.length / 3; if (T < 12000) return [g];
  const p = g.attributes.position.array, b = new THREE.Box3().setFromBufferAttribute(g.attributes.position), s = b.getSize(new THREE.Vector3()), cell = Math.max(s.x, s.y, s.z) / 3 || 1, n = s.toArray().map(v => Math.max(1, Math.round(v / cell))), lo = b.min.toArray(), k = n.map((c, a) => c / (s.getComponent(a) || 1));
  const id = new Uint8Array(T), count = new Uint32Array(n[0] * n[1] * n[2]);
  for (let t = 0; t < T; t++) { const c = [0, 1, 2].map(a => Math.min(n[a] - 1, Math.floor(((p[ix[t * 3] * 3 + a] + p[ix[t * 3 + 1] * 3 + a] + p[ix[t * 3 + 2] * 3 + a]) / 3 - lo[a]) * k[a]))); count[id[t] = c[0] + n[0] * (c[1] + n[1] * c[2])]++; }
  const out = [...count].map(c => c ? new ix.constructor(c * 3) : null), at = new Uint32Array(count.length), v = new THREE.Vector3();
  for (let t = 0; t < T; t++) { const c = id[t]; out[c].set(ix.subarray(t * 3, t * 3 + 3), at[c]); at[c] += 3; }
  return out.filter(Boolean).map((index) => {
    const o = new THREE.BufferGeometry(), box = new THREE.Box3(); for (const a in g.attributes) o.setAttribute(a, g.attributes[a]); o.setIndex(new THREE.BufferAttribute(index, 1));
    for (let i = 0; i < index.length; i++) box.expandByPoint(v.fromArray(p, index[i] * 3)); o.boundingBox = box; o.boundingSphere = box.getBoundingSphere(new THREE.Sphere()); return o;
  });
}
/** El suelo que se ve llega mucho más lejos que el que recibe luz calculada, y se funde con el cielo. */
function horizon(d, prep) {
  const n = d.position.length / 3, k = 5, w = prep.half, a = [0, n - 1].map(i => [d.position[i * 3], d.position[i * 3 + 2], d.lm[i * 2], d.lm[i * 2 + 1]]);
  const cx = (a[0][0] + a[1][0]) / 2, cz = (a[0][1] + a[1][1]) / 2, y = prep.groundY, P = [], N = [], L = [], I = [], stops = [-k, -1, -0.5, 0, 0.5, 1, k];
  // La luz va por posición: el trozo del suelo en el atlas no está girado (u = x, v = -z).
  let ux = null; for (let i = 1; i < n && !ux; i++) if (d.position[i * 3] !== d.position[0] && d.position[i * 3 + 2] === d.position[2]) ux = [(d.lm[i * 2] - d.lm[0]) / (d.position[i * 3] - d.position[0]), (d.lm[i * 2 + 1] - d.lm[1]) / (d.position[i * 3] - d.position[0])];
  let uz = null; for (let i = 1; i < n && !uz; i++) if (d.position[i * 3] === d.position[0] && d.position[i * 3 + 2] !== d.position[2]) uz = [(d.lm[i * 2] - d.lm[0]) / (d.position[i * 3 + 2] - d.position[2]), (d.lm[i * 2 + 1] - d.lm[1]) / (d.position[i * 3 + 2] - d.position[2])];
  for (const v of stops) for (const u of stops) {
    const x = cx + u * w, z = cz + v * w; P.push(x, y, z); N.push(0, 1, 0);
    L.push(d.lm[0] + (x - d.position[0]) * ux[0] + (z - d.position[2]) * uz[0], d.lm[1] + (x - d.position[0]) * ux[1] + (z - d.position[2]) * uz[1]);
  }
  const s = stops.length; for (let j = 0; j < s - 1; j++) for (let i = 0; i < s - 1; i++) { const q = j * s + i; I.push(q, q + s, q + 1, q + 1, q + s, q + s + 1); }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(N, 3)); g.setAttribute('lm', new THREE.Float32BufferAttribute(L, 2)); g.setIndex(I); return g;
}
export const events = new EventTarget();
export const rebuild = async (report) => { model.savedLamps = packLamps(); await build(report); };
/** Cierra con un techo el hueco que se señala. */
export async function addRoof(origin, dir, report) {
  const m = model, r = findRoof(origin, dir, { cast, min: m.prep.min, max: m.prep.max, roofs: m.roofs, thick: S.LITE ? 0.012 : 0.003 });
  if (r.why) throw new Notice(r.why === 'covered' ? 'Ahí ya hay techo.' : 'Ahí no encuentro un hueco rodeado de paredes. Haz clic dentro de una habitación sin techo.');
  m.roofs.push(r); try { await rebuild(report); } catch (e) { m.roofs.pop(); throw e; } remember();
}
export async function removeRoof(i, report) { model.roofs.splice(i, 1); await rebuild(report); remember(); }
export async function turn(axis, report) { model.matrix = mul(QUARTER[axis], model.matrix); lamps.length = 0; model.roofs = []; await rebuild(report); remember(); }
export async function setUnit(unit, report) { const k = unit / model.unit; model.unit = unit; model.savedLamps = packLamps(k); model.roofs = model.roofs.map(r => ({ y: r.y * k, cap: r.cap * k, poly: r.poly.map(p => p.map(v => v * k)) })); await build(report); remember(); }

/** El mismo material sin brillos: en las gafas es la mitad de trabajo por píxel. */
function matte(s) {
  const m = new THREE.MeshLambertMaterial({ name: s.name, transparent: s.transparent, opacity: s.opacity, alphaTest: s.alphaTest, vertexColors: s.vertexColors, emissiveIntensity: s.emissiveIntensity ?? 1 });
  m.color.copy(s.color); if (s.emissive) m.emissive.copy(s.emissive); for (const k of ['map', 'alphaMap', 'emissiveMap', 'normalMap']) if (s[k]) m[k] = s[k]; if (s.normalScale) m.normalScale.copy(s.normalScale); return m;
}
function litMaterial(src, kind, twoSided, index) {
  const plain = S.LITE && kind.kind !== 'glass' && !(src.metalness > 0.5);
  const m = plain ? matte(src) : src.clone(); m.side = twoSided ? THREE.DoubleSide : THREE.FrontSide; m.lightMap = null; m.aoMap = null;
  if (kind.kind === 'glass') { if (m.transmission) { m.opacity = Math.max(0.08, 1 - m.transmission * 0.9); m.transmission = 0; } m.transparent = true; m.depthWrite = false; m.roughness = Math.min(m.roughness, 0.15); m.envMapIntensity = 1; }
  else if (kind.kind === 'cutout') { if (!m.alphaTest) m.alphaTest = 0.35; if (!m.alphaMap && src.userData.maybeAlpha) m.transparent = false; }
  else if (m.opacity <= 0) { m.opacity = 1; m.transparent = false; } else m.transparent = false;
  for (const t of Object.values(m)) if (t?.isTexture && t.anisotropy < 8) { t.anisotropy = 8; t.needsUpdate = !!t.image; }      // nítidas también de lado
  // Dos materiales en el mismo plano: gana siempre el mismo, sin parpadeo.
  m.polygonOffset = true; m.polygonOffsetFactor = 0; m.polygonOffsetUnits = -(index % 24) * 2;
  return makeLit(m);
}

function animate(m, byMesh) {
  const holder = new THREE.Group(); holder.matrixAutoUpdate = false; holder.matrix.copy(m.place); holder.add(m.object); root.add(holder); m.holder = holder;
  m.object.traverse((o) => {
    if (!o.isMesh) return; const lm = byMesh.get(o.uuid); if (!lm) return;
    o.geometry = o.geometry.clone(); o.geometry.setAttribute('lm', new THREE.BufferAttribute(lm, 2)); o.frustumCulled = false;
    const conv = [].concat(o.material).map((x) => { const i = m.materials.findIndex((y, k) => m.links[k] === o.uuid && (y === x || y.name === x.name)); const y = makeLit((m.materials[i] || x).clone()); y.lightMap = null; return y; });
    o.material = Array.isArray(o.material) ? conv : conv[0]; o.userData.material = o.material;
  });
  m.mixer = new THREE.AnimationMixer(m.object); m.mixer.clipAction(m.clips[0]).play();
}
onFrame((dt) => { if (model?.mixer && S.get('animating')) { model.mixer.update(dt); wake(); } });

function clear(old) {
  baker.dispose(); lit.tLight.value = lit.tSunVis.value = null;
  const m = old || model;
  root.traverse((o) => { o.geometry?.dispose?.(); }); root.clear(); for (const p of m?.parts || []) p.geometry.dispose();
  for (const p of m?.parts || []) if (!p.ground) p.material.dispose();
  if (old) { for (const x of old.materials) { for (const v of Object.values(x)) if (v?.isTexture) v.dispose(); x.dispose(); } old.release?.(); }
}

// ---------- Luz ----------
/** Potencia de partida: la de una bombilla de habitación, o menos si el modelo es pequeño. */
export const lampBase = () => 1.2 * Math.min(1, ((model?.prep.diag || 6) / 6) ** 2);
export function newLamp(position, o = {}) {
  const l = { position, radius: o.radius ?? Math.min(0.08, Math.max(0.002, (model?.prep.diag || 10) * 0.004)), power: o.power ?? lampBase(), kelvin: o.kelvin ?? 3000, color: new THREE.Color() };
  if (o.color) l.color.copy(o.color); else l.color.copy(kelvin(l.kelvin)); return l;
}
export function kelvin(k, out = new THREE.Color()) {
  const t = k / 100, c = (v) => Math.max(0, Math.min(255, v)) / 255;
  return out.setRGB(c(t <= 66 ? 255 : 329.7 * (t - 60) ** -0.1332), c(t <= 66 ? 99.47 * Math.log(t) - 161.12 : 288.12 * (t - 60) ** -0.0755), c(t >= 66 ? 255 : t <= 19 ? 0 : 138.52 * Math.log(t - 10) - 305.04), THREE.SRGBColorSpace);
}
const aoRadius = () => THREE.MathUtils.clamp((model?.prep.diag || 10) * 0.055, 1e-4, 0.9);

export function applyLight() {
  baker.spots.set(lamps);
  baker.invalidate(() => {
    sky.update({ mode: S.get('mode'), hour: S.get('hour'), north: S.get('north'), sun: S.get('sun'), sky: S.get('sky') });
    baker.setLight(sky, lamps, aoRadius());
    pending = { dir: sky.dir.clone(), E: sky.sunE.clone(), sh: sky.sh.map(v => v.clone()), open: sky.open.slice(), albedo: sky.albedo };
    scene.environment = sky.env.texture; if (baker.fresh) baker.onUpdate();
  });
  S.set({ progress: baker.progress });
}
// El color del sol y el mapa de sombras se cambian a la vez, para que nunca vayan descuadrados.
let pending = null;
baker.onUpdate = () => {
  wake(200); meterSoon(); lit.uBoot.value = baker.fresh ? 1 : 0;
  lit.tLight.value = baker.textures.light; lit.tSunVis.value = baker.textures.sun; lit.uAO.value = S.get('ao');
  if (pending) {
    lit.uSunDir.value.copy(pending.dir); lit.uSunE.value.copy(pending.E); pending.sh.forEach((v, i) => lit.uSH.value[i].copy(v)); lit.uOpen.value.set(...pending.open);
    const p = model.prep, c = [(p.min[0] + p.max[0]) / 2, (p.min[2] + p.max[2]) / 2];
    lit.uFade.value.set(c[0], c[1], p.half * 0.72, p.half * 0.985);
    const a = pending.albedo; if (groundMat.color.r !== a) groundMat.color.setRGB(a, a * 0.985, a * 0.955);
    pending = null;
  }
};
export function applyClay() {
  if (!model) return; const on = S.get('clay');
  model.static.children.forEach((o) => { if (o === model.ground || o.userData.glass) return; o.material = on ? clay : o.userData.material; });
  model.object?.traverse((o) => { if (o.isMesh && o.userData.material) o.material = on ? clay : o.userData.material; });
  clay.side = model.prep.stats.dense ? THREE.DoubleSide : THREE.FrontSide;
  const a = sky.albedo; groundMat.color.setRGB(a, a * 0.985, a * 0.955);
  if (baker.ready) baker.guarded(() => baker.setAlbedo(on ? CLAY : null));
}
S.on(['mode', 'hour', 'north', 'sun', 'sky'], () => { if (model) { const a = S.get('mode') === 'studio' ? 0.72 : 0.50; if (Math.abs(groundMat.color.r - a) > 0.01) { groundMat.color.setRGB(a, a * 0.985, a * 0.955); baker.guarded(() => baker.setAlbedo(S.get('clay') ? CLAY : null)); } applyLight(); } });
S.on('clay', () => { applyClay(); applyLight(); });
S.on('ao', (v) => { lit.uAO.value = v; });
S.on('ground', (v) => { if (model?.ground) model.ground.visible = v; });

// ---------- Profundidad ----------
// La precisión con la que se decide qué está delante depende de dónde empieza a verse. Se ajusta
// a lo que haya más cerca: de lejos desaparecen los puntitos en las juntas y de cerca no corta nada.
const eye = new THREE.Vector3(), near = {};
export function fitDepth(cam, slack = 0.5) {
  const m = model; if (!m?.prep) return; cam.getWorldPosition(eye); const D = m.prep.diag;
  let d = m.bvh ? m.bvh.closestPointToPoint(eye, near)?.distance ?? D : m.box.distanceToPoint(eye);
  if (S.get('ground')) d = Math.min(d, Math.abs(eye.y - m.prep.groundY)); if (m.extras.length || m.mixer) d = Math.min(d, m.box.distanceToPoint(eye));
  const n = Math.max(D * 2e-4, d * slack), f = eye.distanceTo(m.box.getCenter(near.c ||= new THREE.Vector3())) + m.prep.half * 9;
  return { near: n, far: Math.max(f, n * 10) };
}
onFrame((dt, xr) => {
  if (xr || !model?.prep) return; camera.updateMatrixWorld(); const r = fitDepth(camera); if (!r) return;
  if (Math.abs(r.near / camera.near - 1) > 0.05 || Math.abs(r.far / camera.far - 1) > 0.05) { camera.near = r.near; camera.far = r.far; camera.updateProjectionMatrix(); }
});

// ---------- Rayos en la CPU ----------
const ray = new THREE.Ray(), nrm = new THREE.Vector3();
/** Primer punto del modelo que toca el rayo: { point, normal, distance } o null. El suelo cuenta. */
export function cast(origin, dir, far = Infinity) {
  if (!model?.bvh) return null; ray.origin.copy(origin); ray.direction.copy(dir);
  let h = model.bvh.raycastFirst(ray, THREE.DoubleSide, 0, far), gone = 0; if (!h) return null;
  // Los techos puestos aquí no se ven desde arriba, así que desde arriba tampoco paran la mirada.
  while (dir.y < 0 && model.roofs.some(r => onRoof(r, h.point))) {
    const s = h.distance + model.prep.diag * 1e-5; gone += s; ray.origin.addScaledVector(ray.direction, s); h = model.bvh.raycastFirst(ray, THREE.DoubleSide, 0, far - gone); if (!h) return null;
  }
  nrm.copy(h.face.normal); if (nrm.dot(dir) > 0) nrm.negate();
  return { point: h.point, normal: nrm.clone(), distance: h.distance + gone };
}
/** Suelo pisable bajo un punto. */
export function floorBelow(p, far = Infinity) {
  let y = p.y; const o = p.clone(), down = new THREE.Vector3(0, -1, 0), limit = p.y - far;
  for (let i = 0; i < 12; i++) { const h = cast(o, down, o.y - limit); if (!h) return null; if (h.normal.y > 0.5) return h.point.y; o.y = h.point.y - 1e-3; y = o.y; if (y < limit) return null; }
  return null;
}
