// Preparación de la geometría para poder iluminarla de verdad. Corre en un worker.
//
//  1. Se quitan los triángulos degenerados y los repetidos exactos (los que parpadean).
//  2. Cada cara de doble cara pasa a tener DOS lados con luz propia. Un tabique dibujado sin
//     grosor tiene el sol por fuera y sombra por dentro: con un solo lado la luz se cuela.
//  3. Se despliega todo en un atlas: a cada trozo de superficie le toca su sitio en la textura
//     de luz. Las mallas densas (escaneos, esculturas) no se despliegan: llevan una muestra por
//     vértice, que ahí ya es más fina que cualquier textura.
//  4. Se construye el árbol (BVH) con el que la GPU lanza los rayos.

import { BufferAttribute, BufferGeometry } from '../../vendor/three/build/three.module.js';
import { MeshBVH, SAH, CENTER } from '../../vendor/three-mesh-bvh/build/index.module.js';

import { healTJunctions } from './heal.js';

const CREASE = Math.cos(40 * Math.PI / 180);       // más abierto que esto es una arista viva
const CHART_JOIN = Math.cos(38 * Math.PI / 180);
const CHART_SPREAD = Math.cos(55 * Math.PI / 180); // cuánto puede curvarse un trozo del atlas
const GAP = 3;                                     // texels libres entre trozos

export const TEX_W = 2048;

/** Tabla hash de claves enteras (a, b) → id correlativo. */
class PairMap {
  constructor(capacity) {
    this.size = 1; while (this.size < capacity * 2) this.size *= 2;
    this.a = new Int32Array(this.size).fill(-1); this.b = new Int32Array(this.size); this.v = new Int32Array(this.size);
  }
  /** Devuelve el hueco de la clave; `this.v[hueco]` es suyo. `fresh` dice si es nueva. */
  slot(a, b, init) {
    const mask = this.size - 1;
    let h = (Math.imul(a, 0x9e3779b1) ^ Math.imul(b, 0x85ebca6b)); h = (h ^ (h >>> 15)) & mask;
    while (this.a[h] !== -1) { if (this.a[h] === a && this.b[h] === b) return h; h = (h + 1) & mask; }
    this.a[h] = a; this.b[h] = b; this.v[h] = init;
    return h;
  }
}

/** Une los vértices que están a menos de `eps`, caigan en la casilla de la rejilla que caigan. */
function weld(groups, base, total, eps) {
  let size = 1; while (size < total * 2) size *= 2;
  const mask = size - 1, table = new Int32Array(size).fill(-1), id = new Int32Array(total), next = new Int32Array(total).fill(-1);
  const X = new Float32Array(total), Y = new Float32Array(total), Z = new Float32Array(total);
  const cell = eps * 4, inv = 1 / cell, e2 = eps * eps, edge = 0.26;
  const slot = (x, y, z) => { const h = Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791); return (h ^ (h >>> 13)) & mask; };
  groups.forEach((g, gi) => {
    const p = g.position;
    for (let i = 0, n = p.length / 3; i < n; i++) {
      const k = base[gi] + i, x = X[k] = p[i * 3], y = Y[k] = p[i * 3 + 1], z = Z[k] = p[i * 3 + 2];
      const gx = x * inv, gy = y * inv, gz = z * inv, cx = Math.floor(gx), cy = Math.floor(gy), cz = Math.floor(gz);
      // Solo se mira la casilla de al lado si el punto está pegado a su borde.
      const fx = gx - cx, fy = gy - cy, fz = gz - cz, ox = fx < edge ? -1 : fx > 1 - edge ? 1 : 0, oy = fy < edge ? -1 : fy > 1 - edge ? 1 : 0, oz = fz < edge ? -1 : fz > 1 - edge ? 1 : 0;
      let found = -1;
      for (let m = 0; m < 8 && found < 0; m++) {
        if ((m & 1 && !ox) || (m & 2 && !oy) || (m & 4 && !oz)) continue;
        for (let o = table[slot(cx + (m & 1 ? ox : 0), cy + (m & 2 ? oy : 0), cz + (m & 4 ? oz : 0))]; o >= 0; o = next[o]) {
          const dx = X[o] - x, dy = Y[o] - y, dz = Z[o] - z; if (dx * dx + dy * dy + dz * dz <= e2) { found = o; break; }
        }
      }
      if (found >= 0) { id[k] = found; continue; }
      const h = slot(cx, cy, cz); id[k] = k; next[k] = table[h]; table[h] = k;
    }
  });
  return id;
}

/** Normales para lo que no las trae (STL, muchos .obj): suaves salvo en las aristas vivas. */
function creaseNormals(g, wid, offset, scale2) {
  const { index, position: p } = g, nt = index.length / 3;
  const face = new Float32Array(nt * 3), area = new Float32Array(nt);
  const head = new Map(), next = new Int32Array(index.length);
  const heads = nt > 2e5 ? null : head;
  const H = heads ? null : new Int32Array(wid.length).fill(-1);
  for (let t = 0; t < nt; t++) {
    const a = index[t * 3] * 3, b = index[t * 3 + 1] * 3, c = index[t * 3 + 2] * 3;
    const e1x = p[b] - p[a], e1y = p[b + 1] - p[a + 1], e1z = p[b + 2] - p[a + 2];
    const e2x = p[c] - p[a], e2y = p[c + 1] - p[a + 1], e2z = p[c + 2] - p[a + 2];
    const x = e1y * e2z - e1z * e2y, y = e1z * e2x - e1x * e2z, z = e1x * e2y - e1y * e2x;
    const l = Math.hypot(x, y, z);
    area[t] = l;
    if (l > scale2 * 1e-16) { face[t * 3] = x / l; face[t * 3 + 1] = y / l; face[t * 3 + 2] = z / l; }
    for (let k = 0; k < 3; k++) {
      const w = wid[offset + index[t * 3 + k]], c3 = t * 3 + k;
      if (H) { next[c3] = H[w]; H[w] = c3; } else { next[c3] = head.has(w) ? head.get(w) : -1; head.set(w, c3); }
    }
  }
  const cap = index.length, map = new PairMap(cap), newIndex = new Uint32Array(cap);
  const src = [], nrm = [];
  for (let c3 = 0; c3 < cap; c3++) {
    const t = (c3 / 3) | 0, w = wid[offset + index[c3]], fx = face[t * 3], fy = face[t * 3 + 1], fz = face[t * 3 + 2];
    let x = 0, y = 0, z = 0, guard = 0;
    for (let o = H ? H[w] : head.get(w); o >= 0 && guard < 256; o = next[o], guard++) {
      const u = ((o / 3) | 0) * 3;
      if (fx * face[u] + fy * face[u + 1] + fz * face[u + 2] >= CREASE) {
        const A = area[u / 3]; x += face[u] * A; y += face[u + 1] * A; z += face[u + 2] * A;
      }
    }
    const l = Math.hypot(x, y, z) || 1;
    x = l === 1 && !x && !y && !z ? fx : x / l; y /= l; z /= l;
    const key = (Math.round(x * 511) + 512) | ((Math.round(y * 511) + 512) << 10) | ((Math.round(z * 511) + 512) << 20);
    const h = map.slot(index[c3], key, src.length);
    if (map.v[h] === src.length) { src.push(index[c3]); nrm.push(x, y, z); }
    newIndex[c3] = map.v[h];
  }
  const pick = (a, s) => { if (!a) return null; const o = new Float32Array(src.length * s); for (let i = 0; i < src.length; i++) for (let k = 0; k < s; k++) o[i * s + k] = a[src[i] * s + k]; return o; };
  g.position = pick(g.position, 3); g.uv = pick(g.uv, 2); g.uv1 = pick(g.uv1, 2); g.color = pick(g.color, g.colorSize || 3);
  g.normal = Float32Array.from(nrm); g.index = newIndex;
}

/**
 * @param {object[]} groups  uno por material: { position, normal?, uv?, color?, index, doubleSided, kind }
 *        kind: 'opaque' | 'cutout' (recortado por textura) | 'glass' (deja pasar la luz)
 * @param {{ atlas:number, ground:boolean, groundY:number }} opts
 */
export function prepare(groups, opts, progress = () => {}) {
  // ---------- Medidas ----------
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  let totalV = 0, totalT = 0;
  for (const g of groups) {
    const p = g.position;
    for (let i = 0; i < g.index.length; i++) {
      const o = g.index[i] * 3;
      for (let a = 0; a < 3; a++) { const v = p[o + a]; if (v < min[a]) min[a] = v; if (v > max[a]) max[a] = v; }
    }
    totalV += p.length / 3; totalT += g.index.length / 3;
  }
  if (opts.box) for (let a = 0; a < 3; a++) { min[a] = Math.min(min[a], opts.box.min[a]); max[a] = Math.max(max[a], opts.box.max[a]); }   // nubes de puntos y líneas
  const size = max.map((m, a) => m - min[a]);
  const diag = Math.hypot(...size) || 1;
  const dense = totalT > 1.5e6;                     // demasiado para analizar aristas: todo por vértice

  // ---------- Suelo ----------
  let R = opts.atlas;
  const half = Math.max(size[0], size[2]) * 0.5 + Math.max(size[1] * 1.6, diag * 0.55);
  if (opts.ground) {
    const cx = (min[0] + max[0]) / 2, cz = (min[2] + max[2]) / 2, y = min[1] - diag * 0.00006, n = 24;
    const position = new Float32Array((n + 1) ** 2 * 3), normal = new Float32Array((n + 1) ** 2 * 3), index = [];
    for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) {
      const k = j * (n + 1) + i;
      position.set([cx + (i / n * 2 - 1) * half, y, cz + (j / n * 2 - 1) * half], k * 3); normal[k * 3 + 1] = 1;
      if (i < n && j < n) index.push(k, k + n + 1, k + 1, k + 1, k + n + 1, k + n + 2);
    }
    groups = [...groups, { position, normal, uv: null, color: null, index: Uint32Array.from(index), doubleSided: false, kind: 'opaque', ground: true }];
  }

  const bases = () => { const b = []; let n = 0; for (const g of groups) { b.push(n); n += g.position.length / 3; } b.total = n; return b; };
  let base = bases();
  const eps = diag * 5e-6;
  let wid = weld(groups, base, base.total, eps);
  // Lo que se considera el mismo punto pasa a serlo exactamente: así no quedan rendijas.
  const snap = () => groups.forEach((g, gi) => {
    const p = g.position, b = base[gi];
    for (let i = 0, n = p.length / 3; i < n; i++) {
      const w = wid[b + i]; if (w === b + i) continue;
      let o = groups.length - 1; while (base[o] > w) o--;
      const q = groups[o].position, j = (w - base[o]) * 3; p[i * 3] = q[j]; p[i * 3 + 1] = q[j + 1]; p[i * 3 + 2] = q[j + 2];
    }
  });
  snap();
  let remade = false, healed = 0;
  if (totalT < 4e5 && !groups.some(g => g.forceVertex)) {
    // Dos vueltas: al partir una cara salen diagonales nuevas que también pueden tocar un vértice.
    for (let i = 0; i < 2; i++) { const n = healTJunctions(groups, base, wid, diag); if (!n) break; healed += n; base = bases(); wid = weld(groups, base, base.total, eps); snap(); }
  }
  groups.forEach((g, i) => { if (!g.normal) { creaseNormals(g, wid, base[i], diag * diag); remade = true; } });
  if (remade) { base = bases(); wid = weld(groups, base, base.total, eps); }
  progress(0.15);

  // ---------- Triángulos ----------
  const tStart = []; let T = 0;
  for (const g of groups) { tStart.push(T); T += g.index.length / 3; }
  const tw = new Int32Array(T * 3), tn = new Float32Array(T * 3), tArea = new Float32Array(T), tg = new Uint16Array(T);
  const alive = new Uint8Array(T);
  groups.forEach((g, gi) => {
    const { index: ix, position: p } = g;
    for (let t = 0, n = ix.length / 3; t < n; t++) {
      const k = tStart[gi] + t, a = ix[t * 3], b = ix[t * 3 + 1], c = ix[t * 3 + 2];
      tg[k] = gi;
      const wa = tw[k * 3] = wid[base[gi] + a], wb = tw[k * 3 + 1] = wid[base[gi] + b], wc = tw[k * 3 + 2] = wid[base[gi] + c];
      if (wa === wb || wb === wc || wc === wa) continue;
      const A = a * 3, B = b * 3, C = c * 3;
      const e1x = p[B] - p[A], e1y = p[B + 1] - p[A + 1], e1z = p[B + 2] - p[A + 2];
      const e2x = p[C] - p[A], e2y = p[C + 1] - p[A + 1], e2z = p[C + 2] - p[A + 2];
      const x = e1y * e2z - e1z * e2y, y = e1z * e2x - e1x * e2z, z = e1x * e2y - e1y * e2x, l = Math.hypot(x, y, z);
      if (!(l > diag * diag * 1e-15)) continue;
      tn[k * 3] = x / l; tn[k * 3 + 1] = y / l; tn[k * 3 + 2] = z / l; tArea[k] = l / 2; alive[k] = 1;
    }
  });

  // ---------- Caras repetidas: mismas tres esquinas ----------
  // twin[t] = la misma cara mirando al otro lado (anverso y reverso con materiales distintos).
  const twin = new Int32Array(T).fill(-1), owner = new Uint8Array(T);
  let duplicates = 0;
  {
    let hs = 1; while (hs < T * 2) hs *= 2;
    const table = new Int32Array(hs).fill(-1), chain = new Int32Array(T).fill(-1);
    for (let t = 0; t < T; t++) {
      if (!alive[t]) continue;
      const a = tw[t * 3], b = tw[t * 3 + 1], c = tw[t * 3 + 2];
      const lo = Math.min(a, b, c), hi = Math.max(a, b, c), mid = a + b + c - lo - hi;
      const h = ((Math.imul(lo, 73856093) ^ Math.imul(mid, 19349663) ^ Math.imul(hi, 83492791)) >>> 0) & (hs - 1);
      let o = table[h], done = false;
      const glass = groups[tg[t]].kind === 'glass';
      for (; o >= 0 && !done; o = chain[o]) {
        const x = tw[o * 3], y = tw[o * 3 + 1], z = tw[o * 3 + 2];
        if (Math.min(x, y, z) !== lo || Math.max(x, y, z) !== hi || x + y + z !== a + b + c) continue;
        if (glass !== (groups[tg[o]].kind === 'glass')) continue;
        const same = (a === x && b === y) || (a === y && b === z) || (a === z && b === x);
        if (same || twin[o] >= 0) { alive[t] = 0; duplicates++; } else { twin[o] = t; twin[t] = o; }
        done = true;
      }
      if (!done) owner[t] = 1;
      if (alive[t]) { chain[t] = table[h]; table[h] = t; }
    }
  }
  progress(0.25);

  // ---------- Vecindad y cuerpos cerrados ----------
  const adj = dense ? null : new Int32Array(T * 3).fill(-1);      // siguiente media arista en la misma arista
  const solid = new Uint8Array(T);
  let headOf = null;
  if (!dense) {
    const map = new PairMap(T * 2 + 16);
    headOf = new Int32Array(T * 3);
    const parent = new Int32Array(T); for (let t = 0; t < T; t++) parent[t] = t;
    const find = (t) => { while (parent[t] !== t) { parent[t] = parent[parent[t]]; t = parent[t]; } return t; };
    const count = new Int32Array(map.size), dirs = new Int32Array(map.size);
    for (let t = 0; t < T; t++) {
      if (!alive[t]) continue;
      for (let e = 0; e < 3; e++) {
        const a = tw[t * 3 + e], b = tw[t * 3 + (e + 1) % 3], he = t * 3 + e;
        const s = map.slot(Math.min(a, b), Math.max(a, b), -1);
        const o = map.v[s];
        adj[he] = o; map.v[s] = he; headOf[he] = s; count[s]++; dirs[s] += a < b ? 1 : -1;
        if (o >= 0) { const x = find(t), y = find((o / 3) | 0); if (x !== y) parent[x] = y; }
      }
    }
    // Cerrado = todas sus aristas las comparten dos caras que giran al revés la una de la otra.
    const open = new Uint8Array(T), vol = new Float64Array(T);
    groups.forEach((g, gi) => {
      const p = g.position, ix = g.index;
      for (let t = 0, n = ix.length / 3; t < n; t++) {
        const k = tStart[gi] + t; if (!alive[k]) continue;
        const r = find(k), a = ix[t * 3] * 3, b = ix[t * 3 + 1] * 3, c = ix[t * 3 + 2] * 3;
        if (twin[k] >= 0) open[r] = 1;
        for (let e = 0; e < 3; e++) { const s = headOf[k * 3 + e]; if (count[s] !== 2 || dirs[s] !== 0) open[r] = 1; }
        vol[r] += p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]) + p[a + 1] * (p[b + 2] * p[c] - p[b] * p[c + 2]) + p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c]);
      }
    });
    for (let t = 0; t < T; t++) if (alive[t]) { const r = find(t); solid[t] = open[r] ? 0 : vol[r] > 0 ? 1 : 2; }
    for (let s = 0; s < 1; s++) headOf.map_v = map.v;
  }
  progress(0.35);

  // ---------- Trozos del atlas ----------
  const chartOf = new Int32Array(T).fill(-1);
  const order = new Int32Array(T); let filled = 0;
  const charts = [];
  const heads = headOf?.map_v;
  // Una rampa puede unir dos plantas en un mismo trozo, y al aplanarlo caerían una encima de la
  // otra compartiendo luz. Lo que pisa algo ya colocado se suelta y formará su propio trozo.
  const cells = new Int32Array(512 * 512).fill(-1); let turn = 0;
  const unfold = (gi, start, nx, ny, nz) => {
    if (filled - start === 2) return;               // dos caras seguidas no se pueden pisar
    const p = groups[gi].position, ix = groups[gi].index, t0 = tStart[gi], s = nz >= 0 ? 1 : -1, a = -1 / (s + nz), b = nx * ny * a;
    const ux = 1 + s * nx * nx * a, uy = s * b, uz = -s * nx, vx = b, vy = s + ny * ny * a, vz = -ny;
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity; const n = filled - start, q = new Float64Array(n * 6);
    for (let i = 0; i < n; i++) for (let e = 0; e < 3; e++) {
      const k = ix[(order[start + i] - t0) * 3 + e] * 3, u = p[k] * ux + p[k + 1] * uy + p[k + 2] * uz, v = p[k] * vx + p[k + 1] * vy + p[k + 2] * vz;
      q[i * 6 + e * 2] = u; q[i * 6 + e * 2 + 1] = v; if (u < u0) u0 = u; if (u > u1) u1 = u; if (v < v0) v0 = v; if (v > v1) v1 = v;
    }
    // En una malla densa las caras son menudas y parejas: con menos casillas por cara se ve lo mismo.
    const N = Math.min(512, Math.ceil(T > 1.5e5 ? 12 + Math.sqrt(n) * 5 : 64 + Math.sqrt(n) * 12)), k = (N - 1) / (Math.max(u1 - u0, v1 - v0) || 1); let w = start; turn++;
    const stamp = turn; if (stamp === 1) cells.fill(0);
    for (let i = 0; i < n; i++) {
      const o = i * 6, x0 = (q[o] - u0) * k, y0 = (q[o + 1] - v0) * k, x1 = (q[o + 2] - u0) * k, y1 = (q[o + 3] - v0) * k, x2 = (q[o + 4] - u0) * k, y2 = (q[o + 5] - v0) * k;
      const A = (x1 - x0) * (y2 - y0) - (y1 - y0) * (x2 - x0), t = order[start + i]; let hit = 0;
      const X0 = Math.max(0, Math.floor(Math.min(x0, x1, x2))), X1 = Math.min(N - 1, Math.ceil(Math.max(x0, x1, x2))), Y0 = Math.max(0, Math.floor(Math.min(y0, y1, y2))), Y1 = Math.min(N - 1, Math.ceil(Math.max(y0, y1, y2)));
      if (Math.abs(A) > 1e-9) for (let pass = 0; pass < 2 && !hit; pass++) for (let y = Y0; y <= Y1 && !hit; y++) for (let x = X0; x <= X1; x++) {
        const X = x + 0.5, Y = y + 0.5, c0 = ((x1 - x0) * (Y - y0) - (y1 - y0) * (X - x0)) / A, c1 = ((x2 - x1) * (Y - y1) - (y2 - y1) * (X - x1)) / A;
        if (c0 < 1e-4 || c1 < 1e-4 || c0 + c1 > 0.9999) continue;
        const c = y * N + x; if (pass) cells[c] = stamp; else if (cells[c] === stamp) { hit = 1; break; }
      }
      if (hit) chartOf[t] = -1; else order[w++] = t;
    }
    filled = w;
  };
  if (!dense) {
    for (let seed = 0; seed < T; seed++) {
      if (!alive[seed] || chartOf[seed] >= 0) continue;
      const id = charts.length, start = filled, gi = tg[seed];
      if (groups[gi].forceVertex) {                 // malla animada: la luz va pegada a sus vértices
        for (let t = tStart[gi]; t < tStart[gi] + groups[gi].index.length / 3; t++) if (alive[t]) { chartOf[t] = id; order[filled++] = t; }
        charts.push({ g: gi, start, end: filled, nx: 0, ny: 1, nz: 0, vertex: true }); continue;
      }
      const nx = tn[seed * 3], ny = tn[seed * 3 + 1], nz = tn[seed * 3 + 2];
      let sx = 0, sy = 0, sz = 0;
      chartOf[seed] = id; order[filled++] = seed;
      for (let q = start; q < filled; q++) {
        const t = order[q];
        sx += tn[t * 3] * tArea[t]; sy += tn[t * 3 + 1] * tArea[t]; sz += tn[t * 3 + 2] * tArea[t];
        for (let e = 0; e < 3; e++) for (let he = heads[headOf[t * 3 + e]]; he >= 0; he = adj[he]) {
          const u = (he / 3) | 0;
          // Si las dos recorren la arista en el mismo sentido, están dobladas una sobre otra.
          if (tw[he] === tw[t * 3 + e]) continue;
          if (chartOf[u] >= 0 || tg[u] !== gi || solid[u] !== solid[t] || (twin[u] >= 0) !== (twin[t] >= 0)) continue;
          if (tn[u * 3] * tn[t * 3] + tn[u * 3 + 1] * tn[t * 3 + 1] + tn[u * 3 + 2] * tn[t * 3 + 2] < CHART_JOIN) continue;
          if (tn[u * 3] * nx + tn[u * 3 + 1] * ny + tn[u * 3 + 2] * nz < CHART_SPREAD) continue;
          chartOf[u] = id; order[filled++] = u;
        }
      }
      const l = Math.hypot(sx, sy, sz) || 1; sx /= l; sy /= l; sz /= l;
      if (filled - start > 1) unfold(gi, start, sx, sy, sz);
      charts.push({ g: gi, start, end: filled, nx: sx, ny: sy, nz: sz });
    }
  } else {
    groups.forEach((g, gi) => {
      const start = filled;
      for (let t = tStart[gi]; t < tStart[gi] + g.index.length / 3; t++) if (alive[t]) { chartOf[t] = charts.length; order[filled++] = t; }
      if (filled > start) charts.push({ g: gi, start, end: filled, nx: 0, ny: 1, nz: 0, vertex: !g.ground });
    });
  }

  // Proyección de cada trozo sobre su plano, alineado con su arista más larga.
  for (const ch of charts) {
    const g = groups[ch.g], p = g.position, ix = g.index, t0 = tStart[ch.g];
    let ux = 1, uy = 0, uz = 0, best = 0, area = 0;
    for (let q = ch.start; q < ch.end; q++) {
      const t = order[q]; area += tArea[t];
      if (ch.vertex) continue;
      for (let e = 0; e < 3; e++) {
        // Solo valen las aristas del contorno: las diagonales interiores tumbarían el trozo.
        let inner = false;
        for (let he = heads ? heads[headOf[t * 3 + e]] : -1; he >= 0; he = adj[he]) { const u = (he / 3) | 0; if (u !== t && chartOf[u] === chartOf[t]) { inner = true; break; } }
        if (inner) continue;
        const a = ix[(t - t0) * 3 + e] * 3, b = ix[(t - t0) * 3 + (e + 1) % 3] * 3;
        let x = p[b] - p[a], y = p[b + 1] - p[a + 1], z = p[b + 2] - p[a + 2];
        const d = x * ch.nx + y * ch.ny + z * ch.nz; x -= d * ch.nx; y -= d * ch.ny; z -= d * ch.nz;
        const l = Math.hypot(x, y, z); if (l > best) { best = l; ux = x / l; uy = y / l; uz = z / l; }
      }
    }
    if (!best || g.ground) { ux = 1; uy = 0; uz = 0; const d = ch.nx; ux -= d * ch.nx; uy -= d * ch.ny; uz -= d * ch.nz; let l = Math.hypot(ux, uy, uz); if (l < 0.1) { ux = -ch.nz * ch.ny; uy = 1 - ch.ny * ch.ny; uz = -ch.ny * ch.nz; ux = -ch.ny * ch.nx; l = Math.hypot(ux, uy, uz); } ux /= l; uy /= l; uz /= l; }
    if (g.ground) { ux = 1; uy = 0; uz = 0; }
    ch.area = area;
    ch.u = [ux, uy, uz]; ch.v = [ch.ny * uz - ch.nz * uy, ch.nz * ux - ch.nx * uz, ch.nx * uy - ch.ny * ux];
    if (ch.vertex) continue;
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    for (let q = ch.start; q < ch.end; q++) for (let e = 0; e < 3; e++) {
      const a = ix[(order[q] - t0) * 3 + e] * 3;
      const u = p[a] * ch.u[0] + p[a + 1] * ch.u[1] + p[a + 2] * ch.u[2], v = p[a] * ch.v[0] + p[a + 1] * ch.v[1] + p[a + 2] * ch.v[2];
      if (u < u0) u0 = u; if (u > u1) u1 = u; if (v < v0) v0 = v; if (v > v1) v1 = v;
    }
    ch.u0 = u0; ch.v0 = v0; ch.w = u1 - u0; ch.h = v1 - v0;
  }
  progress(0.5);

  // ---------- Reparto del atlas ----------
  // Cada trozo sale una vez, y otra por detrás si se ve por los dos lados.
  const sides = [];
  let vertexSamples = 0;
  for (const ch of charts) {
    const g = groups[ch.g], t = order[ch.start];
    const back = g.doubleSided && twin[t] < 0 && !(dense && ch.vertex) && !g.forceVertex;
    // El interior de un cuerpo macizo casi nunca se ve: va con menos detalle.
    const front = { ch, back: false, k: g.ground ? 0 : solid[t] === 2 ? 0.45 : 1 };
    sides.push(front);
    if (back) sides.push({ ch, back: true, k: solid[t] === 1 ? 0.45 : 1 });
    const seen = new Set();
    if (ch.end - ch.start < 4000) { for (let q = ch.start; q < ch.end; q++) for (let e = 0; e < 3; e++) seen.add(g.index[(order[q] - tStart[ch.g]) * 3 + e]); ch.verts = seen.size; }
    else ch.verts = Math.min(g.position.length / 3, (ch.end - ch.start) * 3);
  }
  const groundSide = sides.find(s => groups[s.ch.g].ground);
  const maxTexel = diag / 220, minTexel = Math.max(diag / 6000, 1e-7);
  let texel = 0, rowsV = 0;

  const attempt = (d) => {
    vertexSamples = 0;
    for (const s of sides) {
      const { ch } = s;
      const k = d * s.k, n = ch.end - ch.start;
      s.vertex = !!ch.vertex || (s !== groundSide && (ch.area * k * k / n < 2.5 && ch.verts < 1.5 * (ch.w * k + GAP) * (ch.h * k + GAP)));
      if (s.vertex) vertexSamples += ch.verts;
    }
    rowsV = Math.ceil(vertexSamples / R) + (vertexSamples ? 1 : 0);
    const H = R - rowsV;
    if (H < (groundSide ? R * 0.3 : 0)) return false;
    // El suelo se queda con una esquina cuadrada; el resto se coloca por estantes.
    const gs = groundSide ? Math.floor(R * (dense ? 0.9 : 0.3)) : 0;
    const list = [];
    for (const s of sides) {
      if (s.vertex) continue;
      const { ch } = s;
      if (s === groundSide) { s.d = (Math.min(gs, H) - 4) / Math.max(ch.w, ch.h); s.x = 1; s.y = 1; s.rot = false; continue; }
      s.d = Math.min(d * s.k, (Math.min(R, H) - 8) / Math.max(ch.w, ch.h, 1e-12));
      s.rot = ch.h > ch.w;
      s.pw = Math.ceil((s.rot ? ch.h : ch.w) * s.d) + 1 + GAP; s.ph = Math.ceil((s.rot ? ch.w : ch.h) * s.d) + 1 + GAP;
      list.push(s);
    }
    list.sort((a, b) => b.ph - a.ph || b.pw - a.pw);
    // Perfil («skyline»): se busca el hueco más bajo, y a igualdad el que menos desperdicia.
    const sx = gs ? [0, gs] : [0], sy = gs ? [gs, 0] : [0];
    for (const s of list) {
      let bestY = Infinity, bestWaste = Infinity, at = -1;
      for (let q = 0; q < sx.length; q++) {
        if (sx[q] + s.pw > R) break;
        let y = 0, r = q, waste = 0;
        for (; r < sx.length && sx[r] < sx[q] + s.pw; r++) if (sy[r] > y) y = sy[r];
        if (y + s.ph > H || y > bestY) continue;
        for (let m = q; m < r; m++) waste += (y - sy[m]) * (Math.min(m + 1 < sx.length ? sx[m + 1] : R, sx[q] + s.pw) - sx[m]);
        if (y < bestY || waste < bestWaste) { bestY = y; bestWaste = waste; at = q; }
      }
      if (at < 0) return false;
      const x = sx[at], end = x + s.pw;
      s.x = x + 1; s.y = bestY + 1;
      let r = at, tail = 0;
      while (r < sx.length && sx[r] < end) { tail = sy[r]; r++; }
      const more = r < sx.length ? sx[r] > end : end < R;
      sx.splice(at, r - at, x, ...(more ? [end] : [])); sy.splice(at, r - at, bestY + s.ph, ...(more ? [tail] : []));
      if (at > 0 && sy[at - 1] === sy[at]) { sx.splice(at, 1); sy.splice(at, 1); }
    }
    return true;
  };

  const area = sides.reduce((a, s) => a + (s === groundSide ? 0 : s.ch.vertex ? 0 : s.ch.w * s.ch.h * s.k * s.k), 0) || diag * diag;
  let d = Math.min(Math.sqrt(R * R * 0.86 / area), 1 / minTexel);
  // Con pocas muestras por vértice de más, es mejor subir de atlas que perderlas.
  while (!attempt(d)) { d *= 0.955; if (d < 1 / maxTexel / 8) { if (R >= 8192) throw new Error('El modelo tiene demasiado detalle para calcular su luz.'); R *= 2; d = Math.min(Math.sqrt(R * R * 0.86 / area), 1 / minTexel); } }
  texel = 1 / d;
  progress(0.65);

  // ---------- Geometría final ----------
  const lmF = new Float32Array(T * 6).fill(NaN), lmB = new Float32Array(T * 6).fill(NaN);
  let sample = 0;
  const bySide = groups.map(() => []);
  for (const s of sides) bySide[s.ch.g].push(s);
  const meshes = groups.map((g, gi) => {
    const { position: p, normal: nr, uv, uv1, color, index: ix } = g, cs = g.colorSize || 3;
    const list = bySide[gi]; if (!list.length) return null;
    let tris = 0; for (const s of list) tris += s.ch.end - s.ch.start;
    const nIn = p.length / 3, stamp = [new Int32Array(nIn).fill(-1), new Int32Array(nIn).fill(-1)], at = [new Int32Array(nIn), new Int32Array(nIn)];
    let cap = Math.max(64, Math.ceil(nIn * 1.3)), n = 0;
    let P = new Float32Array(cap * 3), N = new Float32Array(cap * 3), L = new Float32Array(cap * 2);
    let U = uv && new Float32Array(cap * 2), U1 = uv1 && new Float32Array(cap * 2), K = color && new Float32Array(cap * cs);
    const grow = () => {
      cap = Math.ceil(cap * 1.7);
      const up = (a, k) => { if (!a) return a; const b = new Float32Array(cap * k); b.set(a); return b; };
      P = up(P, 3); N = up(N, 3); L = up(L, 2); U = up(U, 2); U1 = up(U1, 2); K = up(K, cs);
    };
    const I = new Uint32Array(tris * 3); let w = 0;
    list.forEach((s, si) => {
      const { ch } = s, sgn = s.back ? -1 : 1;
      for (let q = ch.start; q < ch.end; q++) {
        const t = order[q], lt = t - tStart[gi], out = [0, 0, 0];
        for (let e = 0; e < 3; e++) {
          const v = ix[lt * 3 + e];
          // Si la normal del archivo mira al revés que la cara, se endereza.
          const agree = nr[v * 3] * tn[t * 3] + nr[v * 3 + 1] * tn[t * 3 + 1] + nr[v * 3 + 2] * tn[t * 3 + 2];
          const f = agree < 0 ? 1 : 0;
          if (stamp[f][v] !== si) {
            stamp[f][v] = si; if (n === cap) grow(); at[f][v] = n;
            const s2 = f ? -sgn : sgn;
            const zero = Math.abs(agree) < 1e-6;
            for (let a = 0; a < 3; a++) { P[n * 3 + a] = p[v * 3 + a]; N[n * 3 + a] = zero ? tn[t * 3 + a] * sgn : nr[v * 3 + a] * s2; }
            if (U) { U[n * 2] = uv[v * 2]; U[n * 2 + 1] = uv[v * 2 + 1]; }
            if (U1) { U1[n * 2] = uv1[v * 2]; U1[n * 2 + 1] = uv1[v * 2 + 1]; }
            if (K) for (let a = 0; a < cs; a++) K[n * cs + a] = color[v * cs + a];
            if (s.vertex) {
              // Muestra por vértice: su texel propio, en negativo para que el shader lo distinga.
              const col = sample % R, row = R - 1 - Math.floor(sample / R); sample++;
              L[n * 2] = -(col + 0.5) / R; L[n * 2 + 1] = -(row + 0.5) / R;
            } else {
              const a = (p[v * 3] * ch.u[0] + p[v * 3 + 1] * ch.u[1] + p[v * 3 + 2] * ch.u[2] - ch.u0) * s.d;
              const b = (p[v * 3] * ch.v[0] + p[v * 3 + 1] * ch.v[1] + p[v * 3 + 2] * ch.v[2] - ch.v0) * s.d;
              L[n * 2] = (s.x + (s.rot ? b : a) + 0.5) / R; L[n * 2 + 1] = (s.y + (s.rot ? a : b) + 0.5) / R;
            }
            n++;
          }
          out[e] = at[f][v];
          const lm = s.back ? lmB : lmF;
          lm[t * 6 + e * 2] = L[out[e] * 2]; lm[t * 6 + e * 2 + 1] = L[out[e] * 2 + 1];
        }
        I[w++] = out[0]; I[w++] = out[s.back ? 2 : 1]; I[w++] = out[s.back ? 1 : 2];
      }
    });
    let inputLm = null;
    if (g.forceVertex) {
      inputLm = new Float32Array(nIn * 2);
      for (let v = 0; v < nIn; v++) { const f = stamp[0][v] >= 0 ? 0 : 1, k = stamp[f][v] >= 0 ? at[f][v] : 0; inputLm[v * 2] = L[k * 2]; inputLm[v * 2 + 1] = L[k * 2 + 1]; }
    }
    const cut = (a, k) => a && a.slice(0, n * k);
    return { inputLm, position: cut(P, 3), normal: cut(N, 3), uv: cut(U, 2), uv1: cut(U1, 2), color: cut(K, cs), colorSize: cs, lm: cut(L, 2),
      index: n < 65536 ? new Uint16Array(I) : I, ground: !!g.ground, twoSided: dense && g.doubleSided && !g.ground };
  });
  if (sample > rowsV * R) throw new Error('Reparto de muestras inconsistente');
  progress(0.8);

  // ---------- Árbol de rayos: cada cara una sola vez ----------
  let count = 0;
  for (let t = 0; t < T; t++) if (owner[t] && alive[t] && groups[tg[t]].kind !== 'glass') count++;
  const bp = new Float32Array(base.total * 3), bi = new Uint32Array(count * 3), id = new Int32Array(count);
  groups.forEach((g, gi) => bp.set(g.position, base[gi] * 3));
  for (let t = 0, w = 0; t < T; t++) {
    if (!owner[t] || !alive[t] || groups[tg[t]].kind === 'glass') continue;
    const g = groups[tg[t]], lt = t - tStart[tg[t]];
    for (let e = 0; e < 3; e++) bi[w * 3 + e] = base[tg[t]] + g.index[lt * 3 + e];
    id[w++] = t;
  }
  const geo = new BufferGeometry();
  geo.setAttribute('position', new BufferAttribute(bp, 3)); geo.setIndex(new BufferAttribute(bi, 1));
  const bvh = count ? new MeshBVH(geo, { strategy: count < 6e5 ? SAH : CENTER, maxLeafSize: 3, maxLeafTris: 3, indirect: true }) : null;
  progress(0.93);

  let gpu = null;
  if (bvh && !opts.lite) {
    const root = bvh._roots[0], f32 = new Float32Array(root), u32 = new Uint32Array(root), u16 = new Uint16Array(root);
    const nodes = root.byteLength / 32, rows = (n) => Math.max(1, Math.ceil(n / TEX_W)), isLeaf = (i) => u16[i * 16 + 15] === 0xffff;
    // Cada rama guarda juntas las cajas de sus DOS hijos, en enteros de 16 bits: un texel por hijo.
    // Así cada paso del rayo lee la mitad y sabe cuál está más cerca antes de bajar.
    const slot = new Int32Array(nodes); let inner = 0; for (let i = 0; i < nodes; i++) slot[i] = isLeaf(i) ? -1 : inner++;
    const lone = !inner; if (lone) inner = 1;
    const nd = new Uint32Array(TEX_W * rows(inner * 2) * 4), lo = [0, 1, 2].map(k => f32[k]), step = [0, 1, 2].map(k => Math.max(f32[3 + k] - f32[k], diag * 1e-6) / 65000);
    for (let k = 0; k < 3; k++) lo[k] -= step[k] * 200;
    const child = (w, i) => {
      const o = i * 8, q = (k, up) => { const v = (f32[o + k + (up ? 3 : 0)] - lo[k]) / step[k]; return Math.max(0, Math.min(65535, up ? Math.ceil(v + 0.05) : Math.floor(v - 0.05))); };
      nd[w] = (q(0, 0) | (q(1, 0) << 16)) >>> 0; nd[w + 1] = (q(2, 0) | (q(0, 1) << 16)) >>> 0; nd[w + 2] = (q(1, 1) | (q(2, 1) << 16)) >>> 0;
      nd[w + 3] = isLeaf(i) ? (0x80000000 | u32[o + 6]) >>> 0 : slot[i];          // hoja: primer triángulo; rama: su sitio
    };
    if (lone) { child(0, 0); nd.set([0xffffffff, 0xffff, 0, 0x80000000], 4); }
    else for (let i = 0; i < nodes; i++) if (slot[i] >= 0) { child(slot[i] * 8, i + 1); child(slot[i] * 8 + 4, i + u32[i * 8 + 6]); }
    const ind = bvh._indirectBuffer;
    const tri = new Float32Array(TEX_W * rows(count * 3) * 4), lms = new Float32Array(TEX_W * rows(count * 3) * 4);
    for (let i = 0; i < count; i++) {
      const j = ind[i], t = id[j], o = i * 12;
      const a = bi[j * 3] * 3, b = bi[j * 3 + 1] * 3, c = bi[j * 3 + 2] * 3;
      for (let k = 0; k < 3; k++) { tri[o + k] = bp[a + k]; tri[o + 4 + k] = bp[b + k] - bp[a + k]; tri[o + 8 + k] = bp[c + k] - bp[a + k]; }
      tri[o + 3] = groups[tg[t]].kind === 'cutout' ? 1 : 0;
      const tb = twin[t];
      for (let e = 0; e < 3; e++) {
        lms[o + e * 4] = lmF[t * 6 + e * 2]; lms[o + e * 4 + 1] = lmF[t * 6 + e * 2 + 1];
        let x = lmB[t * 6 + e * 2], y = lmB[t * 6 + e * 2 + 1];
        if (tb >= 0) for (let q = 0; q < 3; q++) if (tw[tb * 3 + q] === tw[t * 3 + e]) { x = lmF[tb * 6 + q * 2]; y = lmF[tb * 6 + q * 2 + 1]; }
        if (x !== x) { x = 9; y = 0; }                                // sin reverso: no devuelve luz
        lms[o + e * 4 + 2] = x; lms[o + e * 4 + 3] = y;
      }
    }
    for (let i = 0; i < nodes; i++) if (isLeaf(i)) tri[(u32[i * 8 + 6] + u16[i * 16 + 14] - 1) * 12 + 7] = 1;     // el último de su hoja
    gpu = { nodes: nd, tris: tri, lms, lo, step };
  }

  // Para la luz ligera y para las lámparas basta con saber qué caras tapan: ni cristales, ni suelo, ni lo recortado por textura.
  let casters = null;
  { let n = 0; casters = new Uint32Array(bi.length); for (let i = 0; i < count; i++) { const g = groups[tg[id[i]]]; if (g.ground || g.kind === 'cutout') continue; casters.set(bi.subarray(i * 3, i * 3 + 3), n); n += 3; } casters = casters.slice(0, n); }
  return {
    meshes, casters, gpu, atlas: R, texel, vertexRows: rowsV, min, max, diag, half,
    groundY: opts.ground ? min[1] - diag * 0.00006 : min[1],
    bvh: bvh && { roots: bvh._roots, indirect: bvh._indirectBuffer, position: bp, index: bi, cutoff: id, tStart, kinds: null },
    stats: { triangles: totalT, vertices: totalV, charts: charts.length, sides: sides.length, vertexSamples: sample, duplicates, healed, dense },
  };
}
