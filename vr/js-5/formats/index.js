// Un archivo cualquiera → una escena de three con sus unidades y su eje vertical.
// Cada lector se descarga solo cuando hace falta (los de CAD pesan varios megas).

import { Notice } from '../notice.js';
import * as THREE from '../lib.js';
import { toStandard, isGlassName } from './materials.js';

const V = new URL('../../vendor/', import.meta.url).href;
const L = V + 'three/examples/jsm/';
const mod = async (name) => { const m = await import(`${L}loaders/${name}.js`); return m[Object.keys(m).find(k => k === name || k === 'Rhino3dmLoader' || k === 'ThreeMFLoader') || name]; };

export const FORMATS = {
  glb: 'glTF', gltf: 'glTF', obj: 'OBJ', stl: 'STL', fbx: 'FBX', dae: 'Collada', '3ds': '3D Studio', '3mf': '3MF', ply: 'PLY',
  usdz: 'USD', usda: 'USD', usdc: 'USD', usd: 'USD', step: 'STEP', stp: 'STEP', iges: 'IGES', igs: 'IGES', brep: 'BREP', brp: 'BREP',
  ifc: 'IFC', '3dm': 'Rhino', wrl: 'VRML', vrml: 'VRML', amf: 'AMF', lwo: 'LightWave', kmz: 'KMZ', vox: 'MagicaVoxel', drc: 'Draco',
  pcd: 'Nube de puntos', xyz: 'Nube de puntos', vtk: 'VTK', vtp: 'VTK', zip: 'ZIP',
};
/** Archivos que acompañan a un modelo: no se listan, se usan. */
export const COMPANIONS = ['mtl', 'bin', 'png', 'jpg', 'jpeg', 'webp', 'tga', 'bmp', 'gif', 'tif', 'tiff', 'dds', 'ktx2', 'avif'];
/** Formatos cerrados que ningún lector abierto entiende, y por dónde sacarlos. */
export const CLOSED = { skp: 'SketchUp', blend: 'Blender', max: '3ds Max', c4d: 'Cinema 4D', ma: 'Maya', mb: 'Maya', rvt: 'Revit', dwg: 'AutoCAD', dxf: 'AutoCAD', f3d: 'Fusion', sldprt: 'SolidWorks', sldasm: 'SolidWorks', ztl: 'ZBrush' };

export const extensionOf = (name) => (name.split(/[?#]/)[0].split('.').pop() || '').toLowerCase();
const baseName = (p) => decodeURIComponent(p.split(/[?#]/)[0]).split(/[\\/]/).pop().toLowerCase();

const Z_UP = new Set(['stl', '3mf', 'step', 'stp', 'iges', 'igs', 'brep', 'brp', '3dm', 'amf', '3ds', 'pcd', 'xyz']);
const MM = new Set(['stl', 'amf', '3mf']);
const RHINO_UNITS = { millimeters: 1e-3, centimeters: 1e-2, meters: 1, kilometers: 1e3, inches: 0.0254, feet: 0.3048, yards: 0.9144, microns: 1e-6 };
const TMF_UNITS = { micron: 1e-6, millimeter: 1e-3, centimeter: 1e-2, inch: 0.0254, foot: 0.3048, meter: 1 };

/** Si el archivo no dice en qué unidad está, se deduce por el tamaño. */
export function guessUnit(ext, size) {
  if (MM.has(ext)) return size < 2 ? 1 : 1e-3;             // una pieza de 0,3 mm no existe: son metros
  return size > 1200 ? 1e-3 : size > 120 ? 1e-2 : 1;
}

const BLANK = 'data:image/gif;base64,R0lGODlhAQABAIAAAP///wAAACwAAAAAAQABAAACAkQBADs=';
/** Las texturas que faltaban se quitan: el material se queda con su color. */
function dropBlank(root) {
  root.traverse((o) => { for (const m of [].concat(o.material || [])) for (const [k, t] of Object.entries(m)) if (t?.isTexture && !t.isDataTexture && t.image?.width === 1 && t.image?.height === 1) { m[k] = null; m.needsUpdate = true; } });
}

/** Gestor de carga que resuelve texturas y .bin entre los archivos de al lado. */
function managerFor(siblings, missing) {
  const manager = new THREE.LoadingManager(), urls = new Map(), pending = [];
  manager.setURLModifier((url) => {
    if (/^(blob:|data:)/.test(url) || url.startsWith(V)) return url;
    const key = baseName(url);
    if (urls.has(key)) return urls.get(key);
    missing.add(key);
    return BLANK;
  });
  // Las rutas se resuelven en síncrono, así que lo que se vaya a necesitar se baja antes.
  const fetchAll = async (names) => {
    await Promise.all([...new Set(names.map(baseName))].map(async (key) => {
      const get = siblings.get(key) || siblings.get(key.replace(/\.\w+$/, '.png')) || siblings.get(key.replace(/\.\w+$/, '.jpg'));
      if (!get || urls.has(key)) return;
      try { urls.set(key, URL.createObjectURL(new Blob([await get()]))); } catch { missing.add(key); }
    }));
  };
  return { manager, fetchAll, urls, pending, settle: () => new Promise((ok) => { let n = 0; manager.onStart = () => n++; manager.onLoad = () => { n = 0; ok(); }; setTimeout(() => { if (!n) ok(); }, 30); setTimeout(ok, 20000); }),
    release: () => { for (const u of urls.values()) URL.revokeObjectURL(u); } };
}

const viaWorker = (url, type, message, transfer) => new Promise((ok, no) => {
  const w = new Worker(url, { type });
  w.onmessage = (e) => { w.terminate(); e.data.error ? no(new Error(e.data.error)) : ok(e.data); };
  w.onerror = (e) => { w.terminate(); no(new Error(e.message || 'No se ha podido leer el archivo')); };
  w.postMessage(message, transfer);
});

function cadScene(list) {
  const root = new THREE.Group(), mats = new Map();
  for (const m of list) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(m.position, 3));
    if (m.normal) g.setAttribute('normal', new THREE.BufferAttribute(m.normal, 3));
    g.setIndex(new THREE.BufferAttribute(m.index, 1));
    const c = m.color || [0.8, 0.8, 0.8, 1], key = c.join();
    if (!mats.has(key)) mats.set(key, new THREE.MeshStandardMaterial({ color: new THREE.Color().setRGB(c[0], c[1], c[2], THREE.SRGBColorSpace), opacity: c[3] ?? 1, transparent: (c[3] ?? 1) < 0.98, roughness: 0.6, side: THREE.DoubleSide }));
    root.add(new THREE.Mesh(g, mats.get(key)));
  }
  return root;
}

const plain = (geometry, vertexColors = !!geometry.attributes.color) => {
  const m = new THREE.MeshStandardMaterial({ color: vertexColors ? 0xffffff : 0xd9d9d6, roughness: 0.62, vertexColors, side: THREE.DoubleSide });
  return geometry.index === null && !geometry.attributes.normal && geometry.userData.points ? new THREE.Points(geometry) : new THREE.Mesh(geometry, m);
};

async function unzip(buffer) {
  const { unzipSync } = await import(L + 'libs/fflate.module.js');
  const files = unzipSync(new Uint8Array(buffer)), map = new Map(); let main = null;
  const rank = (n) => Object.keys(FORMATS).indexOf(extensionOf(n));
  for (const [path, data] of Object.entries(files)) {
    if (!data.length || /(^|\/)(__MACOSX|\.)/.test(path)) continue;
    map.set(baseName(path), async () => data);
    const e = extensionOf(path);
    if (FORMATS[e] && e !== 'zip' && (!main || rank(path) < rank(main.name))) main = { name: path.split('/').pop(), data };
  }
  if (!main) throw new Notice('El .zip no lleva dentro ningún modelo que se pueda abrir.');
  return { name: main.name, buffer: main.data.buffer.slice(main.data.byteOffset, main.data.byteOffset + main.data.byteLength), siblings: map };
}

/**
 * @param {{name:string, buffer:ArrayBuffer, siblings?:Map<string, () => Promise<ArrayBuffer>>}} file
 * @returns {Promise<{object?:THREE.Object3D, obj?:object, unit:number|null, up:'y'|'z', clips:[], notes:string[], ext:string}>}
 */
export async function readModel(file, renderer) {
  let { name, buffer, siblings = new Map() } = file, ext = extensionOf(name);
  if (ext === 'zip') { ({ name, buffer, siblings } = await unzip(buffer)); ext = extensionOf(name); }
  if (CLOSED[ext]) throw new Notice(`Los archivos .${ext} de ${CLOSED[ext]} solo los abre su propio programa. Expórtalo desde ahí como .glb, .fbx u .obj.`);
  if (!FORMATS[ext]) throw new Notice(`No reconozco los archivos .${ext}.`);
  const out = { object: null, unit: null, up: Z_UP.has(ext) ? 'z' : 'y', clips: [], notes: [], ext, name };
  const missing = new Set(), text = () => new TextDecoder().decode(buffer);
  const net = managerFor(siblings, missing), { manager } = net;
  /** Adelanta la descarga de lo que el archivo menciona por su nombre. */
  const mentioned = async (source) => { const s = source.toLowerCase(); await net.fetchAll([...siblings.keys()].filter(k => s.includes(k) || s.includes(encodeURI(k)))); };
  const latin = () => new TextDecoder('latin1').decode(buffer);

  if (ext === 'glb' || ext === 'gltf') {
    const [{ GLTFLoader }, { DRACOLoader }, { KTX2Loader }, { MeshoptDecoder }] = await Promise.all([
      import(L + 'loaders/GLTFLoader.js'), import(L + 'loaders/DRACOLoader.js'), import(L + 'loaders/KTX2Loader.js'), import(L + 'libs/meshopt_decoder.module.js')]);
    if (ext === 'gltf') await mentioned(text());
    const draco = new DRACOLoader(manager).setDecoderPath(L + 'libs/draco/gltf/'), ktx = new KTX2Loader(manager).setTranscoderPath(L + 'libs/basis/').detectSupport(renderer);
    const r = await new GLTFLoader(manager).setDRACOLoader(draco).setKTX2Loader(ktx).setMeshoptDecoder(MeshoptDecoder).parseAsync(buffer, '');
    draco.dispose(); ktx.dispose();
    out.object = r.scene || r.scenes[0]; out.clips = r.animations || []; out.unit = 1;
    if (ext === 'gltf' && [...missing].some(m => m.endsWith('.bin'))) throw new Notice('A este .gltf le falta su archivo .bin. Súbelo junto al modelo, o expórtalo como .glb, que lo lleva todo dentro.');
  } else if (ext === 'obj') {
    return { ...out, raw: buffer, net, missing, siblings };                 // lo lee el worker
  } else if (ext === 'stl') { const G = await mod('STLLoader'); const g = new G().parse(buffer); g.deleteAttribute('normal'); out.object = plain(g, !!g.hasColors); }
  else if (ext === 'ply') {
    const G = await mod('PLYLoader'), g = new G().parse(buffer); out.object = g.index ? plain(g) : new THREE.Points(g, new THREE.PointsMaterial({ vertexColors: !!g.attributes.color }));
  } else if (ext === 'fbx') {
    const G = await mod('FBXLoader'); await mentioned(latin()); const o = new G(manager).parse(buffer, ''); await net.settle();
    out.object = o; out.clips = (o.animations || []).filter(c => c.duration > 0.05 && c.tracks.length); out.unit = (o.userData.unitScaleFactor || 1) / 100;
  } else if (ext === 'dae') { const G = await mod('ColladaLoader'); await mentioned(text()); const r = new G(manager).parse(text(), ''); await net.settle(); out.object = r.scene; out.clips = r.scene.animations || []; out.unit = 1; }
  else if (ext === 'kmz') { const G = await mod('KMZLoader'); const r = new G().parse(buffer); out.object = r.scene; out.unit = 1; await new Promise(k => setTimeout(k, 300)); }
  else if (ext === '3ds') { const G = await mod('TDSLoader'); await mentioned(latin()); out.object = new G(manager).parse(buffer, ''); await net.settle(); }
  else if (ext === '3mf') {
    const { ThreeMFLoader } = await import(L + 'loaders/3MFLoader.js'); out.object = new ThreeMFLoader(manager).parse(buffer);
    const { unzipSync } = await import(L + 'libs/fflate.module.js'), z = unzipSync(new Uint8Array(buffer), { filter: (f) => f.name.endsWith('.model') });
    const m = /<model[^>]*\bunit="(\w+)"/.exec(new TextDecoder().decode(Object.values(z)[0]?.subarray(0, 4000) || new Uint8Array())); out.unit = TMF_UNITS[m?.[1] || 'millimeter'];
  } else if (ext === 'amf') { const G = await mod('AMFLoader'); out.object = new G().parse(buffer); out.unit = 1e-3; }
  else if (ext.startsWith('usd')) { const { USDLoader } = await import(L + 'loaders/USDLoader.js'); out.object = await new Promise((ok, no) => { const r = new USDLoader(manager).parse(buffer, '', ok, no); if (r) ok(r); }); await net.settle(); out.unit = 1; out.clips = out.object.animations || []; }
  else if (ext === 'wrl' || ext === 'vrml') { const G = await mod('VRMLLoader'); await mentioned(text()); out.object = new G(manager).parse(text(), ''); await net.settle();
    out.object.traverse((o) => { if (o.renderOrder === -Infinity) o.visible = false; }); }   // el cielo que trae el archivo es una esfera gigante
  else if (ext === 'vox') { const m = await import(L + 'loaders/VOXLoader.js'), r = new m.VOXLoader().parse(buffer); out.object = r.scene || new THREE.Group().add(...(r.chunks || r).map(c => m.buildMesh(c))); }
  else if (ext === 'lwo') { const G = await mod('LWOLoader'); await mentioned(latin()); const r = new G(manager).parse(buffer, '', name); out.object = new THREE.Group().add(...r.meshes); await net.settle(); }
  else if (ext === 'pcd') { const G = await mod('PCDLoader'); out.object = new G().parse(buffer); }
  else if (ext === 'xyz') { const G = await mod('XYZLoader'), g = new G().parse(text()); out.object = new THREE.Points(g, new THREE.PointsMaterial({ vertexColors: !!g.attributes.color })); }
  else if (ext === 'vtk' || ext === 'vtp') { const G = await mod('VTKLoader'); out.object = plain(new G().parse(buffer)); }
  else if (ext === 'drc') { const G = await mod('DRACOLoader'), d = new G().setDecoderPath(L + 'libs/draco/'); const g = await new Promise((ok, no) => d.parse(buffer, ok, no)); d.dispose(); out.object = g.index ? plain(g) : new THREE.Points(g, new THREE.PointsMaterial({ vertexColors: !!g.attributes.color })); }
  else if (ext === '3dm') {
    const { Rhino3dmLoader } = await import(L + 'loaders/3DMLoader.js'), d = new Rhino3dmLoader().setLibraryPath(V + 'rhino3dm/');
    out.object = await d.parseAsync(buffer); const u = String(out.object.userData.settings?.modelUnitSystem?.name || '').toLowerCase(); out.unit = RHINO_UNITS[u] ?? null; d.dispose?.();
  } else if (['step', 'stp', 'iges', 'igs', 'brep', 'brp'].includes(ext)) {
    const kind = ext[0] === 's' ? 'step' : ext[0] === 'i' ? 'iges' : 'brep';
    const r = await viaWorker(new URL('./cad.worker.js', import.meta.url), 'classic', { kind, buffer, base: V + 'occt-import-js/dist/' }, [buffer]);
    out.object = cadScene(r.meshes); out.unit = kind === 'brep' ? 1e-3 : 1;
  } else if (ext === 'ifc') {
    const r = await viaWorker(new URL('./ifc.worker.js', import.meta.url), 'module', { buffer, base: V + 'web-ifc/' }, [buffer]);
    out.object = cadScene(r.meshes); out.unit = 1;
  }
  if (!out.object) throw new Notice('El archivo no contiene ninguna escena.');
  const images = [...missing].filter(m => /\.(png|jpe?g|webp|tga|bmp|tiff?|dds)$/.test(m));
  if (missing.size) dropBlank(out.object);
  if (images.length) out.notes.push(`Faltan texturas junto al modelo: ${images.slice(0, 3).join(', ')}${images.length > 3 ? '…' : ''}`);
  out.release = net.release;
  return out;
}

/** Materiales de un .obj a partir de su .mtl (o de lo que se pueda saber sin él). */
export async function objMaterials(names, libs, { net, siblings }) {
  const { parseMTL } = await import('./obj.js');
  let defs = {}, found = false;
  const wanted = libs.length ? libs.map(baseName) : [];
  if (!wanted.some(w => siblings.has(w))) { const only = [...siblings.keys()].filter(k => k.endsWith('.mtl')); if (only.length === 1 && !libs.length) wanted.push(only[0]); }
  for (const w of wanted) if (siblings.has(w)) { found = true; Object.assign(defs, parseMTL(new TextDecoder().decode(await siblings.get(w)()))); }
  const files = Object.values(defs).flatMap(d => Object.values(d).filter(v => v?.file).map(v => v.file));
  await net.fetchAll(files);
  const loader = new THREE.TextureLoader(net.manager);
  let tga = null; if (files.some(f => /\.tga$/i.test(f))) tga = new (await mod('TGALoader'))(net.manager);
  const out = names.map((name) => {
    const d = defs[name];
    if (!d) {
      const glass = isGlassName(name);
      return new THREE.MeshStandardMaterial({ name, color: glass ? 0xb9c4c6 : 0xe9e7e2, roughness: glass ? 0.05 : 0.7, opacity: glass ? 0.22 : 1, transparent: glass, side: THREE.DoubleSide });
    }
    const op = d.opacity ?? 1, m = new THREE.MeshStandardMaterial({ name, side: THREE.DoubleSide, metalness: d.metalness ?? 0 });
    if (d.color) m.color.setRGB(...d.color, THREE.SRGBColorSpace);
    if (d.emissive) m.emissive.setRGB(...d.emissive, THREE.SRGBColorSpace);
    m.roughness = d.roughness ?? (d.shininess > 0 ? Math.max(0.05, Math.min(0.9, Math.sqrt(2 / (d.shininess + 2)) * (d.specular && Math.max(...d.specular) > 0.05 ? 1 : 1.6))) : 0.75);
    if (op < 0.995) { m.opacity = op; m.transparent = true; }
    for (const k of ['map', 'emissiveMap', 'alphaMap', 'normalMap', 'bumpMap', 'roughnessMap', 'metalnessMap']) {
      const t = d[k]; if (!t || !net.urls.has(baseName(t.file))) { if (t) found = 'partial'; continue; }
      const x = (tga && /\.tga$/i.test(t.file) ? tga : loader).load(t.file); x.wrapS = x.wrapT = THREE.RepeatWrapping;
      if (k === 'map' || k === 'emissiveMap') x.colorSpace = THREE.SRGBColorSpace;
      if (t.scale) x.repeat.set(t.scale[0], t.scale[1] ?? t.scale[0]); if (t.offset) x.offset.set(t.offset[0], t.offset[1] ?? 0);
      m[k] = x;
    }
    if (m.map && d.color && Math.max(...d.color) < 0.02) m.color.set(0xffffff);
    if (m.map && /\.(png|webp|tga)$/i.test(d.map.file)) m.userData.maybeAlpha = true;
    if (m.alphaMap) m.transparent = true;
    return m;
  });
  return { materials: out, found };
}
export { toStandard };
