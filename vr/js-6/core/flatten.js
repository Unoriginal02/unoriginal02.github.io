// Escena de three → un paquete de triángulos por material, ya en coordenadas del mundo.
import * as THREE from '../lib.js';
import { toStandard, kindOf } from '../formats/materials.js';

export const MAX_TRIANGLES = 8e6;

export function flatten(root, dynamic) {
  root.updateMatrixWorld(true);
  const groups = new Map(), extras = [], lamps = [], standard = new Map(), v = new THREE.Vector3(), nm = new THREE.Matrix3();
  let triangles = 0;
  const visit = (o) => {
    if (!o.visible) return;
    if (o.isLight && !o.isDirectionalLight && !o.isAmbientLight && !o.isHemisphereLight && o.intensity > 0) lamps.push(o);
    if (o.isPoints || o.isLine || o.isSprite) extras.push(o);
    if (o.isMesh && o.geometry?.attributes?.position) {
      const g = o.geometry, mats = [].concat(o.material), pos = g.attributes.position;
      const total = g.index ? g.index.count : pos.count, dr = g.drawRange;
      const parts = Array.isArray(o.material) && g.groups.length ? g.groups : [{ start: dr.start, count: Math.min(total - dr.start, dr.count), materialIndex: 0 }];
      const copies = o.isInstancedMesh ? o.count : 1;
      for (const part of parts) {
        const src = mats[part.materialIndex ?? 0] || mats[0]; if (src && src.visible === false) continue;
        const color = !!(g.attributes.color && src?.vertexColors), key = `${src?.uuid}|${color}|${!!g.attributes.uv}|${dynamic ? o.uuid : ''}`;
        if (!standard.has(src)) standard.set(src, toStandard(src));
        if (!groups.has(key)) groups.set(key, { material: standard.get(src), color, uv: !!g.attributes.uv, uv1: !!g.attributes.uv1, chunks: [], mesh: dynamic ? o : null });
        const count = Math.min(part.count, total - part.start); triangles += count / 3 * copies;
        if (triangles > MAX_TRIANGLES) throw new Error('El modelo pasa de 8 millones de triángulos: es demasiado para verlo en el navegador. Expórtalo con menos detalle.');
        for (let c = 0; c < copies; c++) groups.get(key).chunks.push({ o, g, start: part.start, count, instance: o.isInstancedMesh ? c : -1 });
      }
    }
    for (const c of o.children) visit(c);
  };
  visit(root);

  const out = [], materials = [], im = new THREE.Matrix4(), M = new THREE.Matrix4();
  for (const e of groups.values()) {
    let nV = 0, nI = 0, normals = true;
    for (const c of e.chunks) {
      // Solo los vértices que usa cada trozo (un material puede coger media malla).
      const ix = c.g.index, n = c.g.attributes.position.count;
      if (!e.mesh && (c.count < n * 0.5)) { const map = new Map(), used = []; c.ids = new Uint32Array(c.count); for (let i = 0; i < c.count; i++) { const k = ix ? ix.getX(c.start + i) : c.start + i; let q = map.get(k); if (q === undefined) { q = used.length; used.push(k); map.set(k, q); } c.ids[i] = q; } c.used = used; }
      nV += c.used ? c.used.length : n; nI += c.count - c.count % 3; if (!c.g.attributes.normal) normals = false;
    }
    const position = new Float32Array(nV * 3), normal = normals ? new Float32Array(nV * 3) : null, uv = e.uv ? new Float32Array(nV * 2) : null, uv1 = e.uv1 ? new Float32Array(nV * 2) : null;
    const cs = e.color ? Math.max(...e.chunks.map(c => c.g.attributes.color.itemSize)) : 3, color = e.color ? new Float32Array(nV * cs).fill(1) : null, index = new Uint32Array(nI);
    let bv = 0, bi = 0;
    for (const c of e.chunks) {
      const { o, g } = c, a = g.attributes, n = c.used ? c.used.length : a.position.count;
      if (c.instance >= 0) { o.getMatrixAt(c.instance, im); M.multiplyMatrices(o.matrixWorld, im); } else M.copy(o.matrixWorld);
      nm.getNormalMatrix(M); const flip = M.determinant() < 0, deform = o.isSkinnedMesh || (g.morphAttributes.position && o.morphTargetInfluences?.some(x => x));
      const fast = a.position.array instanceof Float32Array && !a.position.isInterleavedBufferAttribute && !deform, pa = a.position.array, m = M.elements;
      for (let i = 0; i < n; i++) {
        const k = c.used ? c.used[i] : i, w = (bv + i) * 3; let x, y, z;
        if (fast) { x = pa[k * 3]; y = pa[k * 3 + 1]; z = pa[k * 3 + 2]; } else { if (deform) o.getVertexPosition(k, v); else v.fromBufferAttribute(a.position, k); x = v.x; y = v.y; z = v.z; }
        position[w] = m[0] * x + m[4] * y + m[8] * z + m[12]; position[w + 1] = m[1] * x + m[5] * y + m[9] * z + m[13]; position[w + 2] = m[2] * x + m[6] * y + m[10] * z + m[14];
        if (normal) { v.fromBufferAttribute(a.normal, k).applyMatrix3(nm).normalize(); normal[w] = v.x; normal[w + 1] = v.y; normal[w + 2] = v.z; }
        if (uv) { uv[(bv + i) * 2] = a.uv.getX(k); uv[(bv + i) * 2 + 1] = a.uv.getY(k); }
        if (uv1 && a.uv1) { uv1[(bv + i) * 2] = a.uv1.getX(k); uv1[(bv + i) * 2 + 1] = a.uv1.getY(k); }
        if (color) { const q = (bv + i) * cs; color[q] = a.color.getX(k); color[q + 1] = a.color.getY(k); color[q + 2] = a.color.getZ(k); if (cs > 3 && a.color.itemSize > 3) color[q + 3] = a.color.getW(k); }
      }
      const cnt = c.count - c.count % 3;
      for (let i = 0; i < cnt; i++) { const j = flip ? i - i % 3 + [0, 2, 1][i % 3] : i; index[bi + i] = bv + (c.ids ? c.ids[j] : g.index ? g.index.getX(c.start + j) : c.start + j); }
      bv += n; bi += cnt; c.ids = c.used = null;
    }
    // Un mismo material puede ir con y sin color por vértice: son dos.
    let mat = e.material; if (mat.vertexColors !== e.color) { mat = mat.clone(); mat.vertexColors = e.color; }
    materials.push(mat);
    out.push({ position, normal, uv, uv1, color, colorSize: cs, index, doubleSided: mat.side === THREE.DoubleSide, kind: kindOf(mat), forceVertex: !!e.mesh, meshId: e.mesh ? e.mesh.uuid : null });
  }
  return { groups: out, materials, extras, lamps, triangles };
}
