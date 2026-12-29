// Encuentra el hueco que hay donde se hace clic y saca su contorno, para cerrarlo con un techo.
//
// Se recorre la línea de la mirada buscando el punto más alto que tenga paredes alrededor y cielo encima:
// vale igual para una habitación sin techo que para un tragaluz. Desde ahí se llena la planta como si
// fuera agua hasta topar con las paredes, y el borde es el contorno.
import * as THREE from '../lib.js';

const UP = new THREE.Vector3(0, 1, 0), AROUND = 48;

export const inside = (poly, x, z) => { let on = false; for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) { const [a, b] = poly[i], [c, d] = poly[j]; if ((b > z) !== (d > z) && x < (c - a) * (z - b) / (d - b) + a) on = !on; } return on; };

/** cast(origen, dirección, límite) → { point, normal, distance } | null. Devuelve { y, poly } o { why }. */
export function findRoof(origin, dir, { cast, min, max, roofs, thick }) {
  const size = max.map((v, a) => v - min[a]), diag = Math.hypot(...size), q = new THREE.Vector3(), d = new THREE.Vector3();
  const look = (p, n = AROUND) => { const r = []; for (let i = 0; i < n; i++) { const a = (i + 0.5) / n * Math.PI * 2, h = cast(p, d.set(Math.cos(a), 0, Math.sin(a)), diag * 2); if (h) r.push(h); } return r; };
  const closed = (p) => { let miss = 0; for (let i = 0; i < AROUND; i++) { const a = (i * 11 % AROUND + 0.5) / AROUND * Math.PI * 2; if (!cast(p, d.set(Math.cos(a), 0, Math.sin(a)), diag * 2) && ++miss > AROUND * 0.1) return false; } return true; };

  // Tramo de la mirada que pasa por dentro de la caja del modelo.
  let t0 = 0, t1 = cast(origin, dir)?.distance ?? Infinity; const o = origin.toArray(), v = dir.toArray();
  for (let a = 0; a < 3; a++) { if (Math.abs(v[a]) < 1e-9) { if (o[a] < min[a] || o[a] > max[a]) t1 = -1; continue; } const x = (min[a] - o[a]) / v[a], y = (max[a] - o[a]) / v[a]; t0 = Math.max(t0, Math.min(x, y)); t1 = Math.min(t1, Math.max(x, y)); }
  if (!(t1 > t0)) return { why: 'out' };
  const N = 90, walk = []; for (let i = 0; i < N; i++) walk.push(t0 + (t1 - t0) * (i + 0.5) / N); if (dir.y > 0) walk.reverse();
  let found = false, covered = false;
  for (const t of walk) {
    q.copy(origin).addScaledVector(dir, t); if (!closed(q)) continue;
    if (cast(q, UP, diag * 2) || roofs.some(r => inside(r.poly, q.x, q.z) && q.y >= r.y - diag * 1e-3 && q.y - r.y < diag * 0.01)) { covered = true; continue; }
    found = true; break;
  }
  if (!found) return { why: covered ? 'covered' : 'open' };
  // Se sube en vertical hasta el borde de las paredes, justo a ras: si asoma pared por encima, su luz se cuela en la junta.
  const step = size[1] / 100; let lo = q.y, hi = q.y; while (hi < max[1] + step) { hi += step; q.y = hi; if (!closed(q)) break; lo = hi; }
  for (let i = 0; i < 12; i++) { q.y = (lo + hi) / 2; if (closed(q)) lo = q.y; else hi = q.y; }
  q.y = lo; const y = q.y, into = Math.min(0.03, diag * 0.004);

  // La cuadrícula se gira con las paredes: así las esquinas salen exactas.
  const seen = look(q); if (!seen.length) return { why: 'open' }; let cs = 0, sn = 0; for (const h of seen) { const a = Math.atan2(h.normal.z, h.normal.x) * 4; cs += Math.cos(a); sn += Math.sin(a); }
  const turn = Math.atan2(sn, cs) / 4, ax = [Math.cos(turn), Math.sin(turn)], g = Math.max(diag / 250, Math.sqrt(size[0] * size[2] / 60000));
  const D = [[1, 0], [0, 1], [-1, 0], [0, -1]], W = D.map(([a, b]) => new THREE.Vector3(a * ax[0] - b * ax[1], 0, a * ax[1] + b * ax[0])), c = new THREE.Vector3();
  const at = (i, j) => c.set(q.x + (i * ax[0] - j * ax[1]) * g, y, q.z + (i * ax[1] + j * ax[0]) * g), key = (i, j) => (i + 4096) * 8192 + j + 4096;
  const cells = new Map([[key(0, 0), [0, 0]]]), queue = [[0, 0]], edge = g * 2; let leak = false;
  for (let n = 0; n < queue.length && !leak; n++) {
    const [i, j] = queue[n];
    for (let k = 0; k < 4; k++) { const a = i + D[k][0], b = j + D[k][1], id = key(a, b); if (cells.has(id)) continue; if (cast(at(i, j), W[k], g)) continue; at(a, b); if (c.x < min[0] - edge || c.x > max[0] + edge || c.z < min[2] - edge || c.z > max[2] + edge || queue.length > 90000) { leak = true; break; } cells.set(id, [a, b]); queue.push([a, b]); }
  }
  let poly = [];
  if (leak) for (const h of look(q, 360)) { const r = Math.atan2(h.point.z - q.z, h.point.x - q.x); poly.push([h.point.x + Math.cos(r) * into, h.point.z + Math.sin(r) * into]); }   // hay una rendija: lo que se ve desde el punto
  else {
    // Borde de la mancha, siguiendo sus lados en orden.
    const next = new Map(); let sides = [];
    for (const [i, j] of cells.values()) for (let k = 0; k < 4; k++) { if (cells.has(key(i + D[k][0], j + D[k][1]))) continue; const s = [[1, 0], [1, 1], [0, 1], [0, 0]][k], e = [[1, 1], [0, 1], [0, 0], [1, 0]][k], S = { i, j, k, from: key(i + s[0], j + s[1]), to: key(i + e[0], j + e[1]) }; sides.push(S); if (!next.has(S.from)) next.set(S.from, []); next.get(S.from).push(S); }
    let best = [], most = 0; const used = new Set();
    for (const s of sides) { if (used.has(s)) continue; const loop = []; let x = s, area = 0; while (x && !used.has(x)) { used.add(x); loop.push(x); area += (x.k === 0 ? x.i + 1 : x.k === 2 ? -x.i : 0); x = next.get(x.to)?.find(e => !used.has(e)); } if (area > most) { most = area; best = loop; } }
    const P = best.map((s) => { at(s.i, s.j); const h = cast(c, W[s.k], g * 1.5), r = (h ? h.distance : g / 2) + into; return { u: s.i * g + D[s.k][0] * r, v: s.j * g + D[s.k][1] * r, k: s.k, flat: !!h && Math.abs(h.normal.dot(W[s.k])) > 0.98 }; });
    P.forEach((p, i) => { const n = P[(i + 1) % P.length]; poly.push([p.u, p.v]); if (p.k % 2 !== n.k % 2 && p.flat && n.flat) poly.push(p.k % 2 ? [n.u, p.v] : [p.u, n.v]); });
    poly = poly.map(([u, w]) => [q.x + u * ax[0] - w * ax[1], q.z + u * ax[1] + w * ax[0]]);
  }
  poly = simplify(poly, g * 0.1); if (poly.length < 3) return { why: 'open' };
  return { y, poly, cap: diag * thick };
}

/** ¿Este punto es de un techo puesto aquí, o de su tapa invisible? */
export function onRoof({ y, poly, cap }, { x, y: h, z }) {
  const e = cap * 1e-2; if (h < y - e || h > y + cap + e) return false; if (inside(poly, x, z)) return true;
  return poly.some(([ax, az], i) => { const [bx, bz] = poly[(i + 1) % poly.length], dx = bx - ax, dz = bz - az, t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1))); return Math.hypot(ax + dx * t - x, az + dz * t - z) < e; });
}

/** Quita los puntos que caen en línea recta (Douglas-Peucker, cerrado). */
function simplify(p, tol) {
  if (p.length < 4) return p; let far = 0, m = 0; p.forEach(([x, z], i) => { const d = Math.hypot(x - p[0][0], z - p[0][1]); if (d > m) { m = d; far = i; } });
  const run = (a) => { const [ax, az] = a[0], [bx, bz] = a.at(-1), l = Math.hypot(bx - ax, bz - az) || 1; let k = 0, w = tol; for (let i = 1; i < a.length - 1; i++) { const d = Math.abs((a[i][0] - ax) * (bz - az) - (a[i][1] - az) * (bx - ax)) / l; if (d > w) { w = d; k = i; } } return k ? [...run(a.slice(0, k + 1)).slice(0, -1), ...run(a.slice(k))] : [a[0], a.at(-1)]; };
  const out = [...run(p.slice(0, far + 1)).slice(0, -1), ...run([...p.slice(far), p[0]]).slice(0, -1)];
  return out.filter((v, i) => { const a = out[(i + out.length - 1) % out.length], b = out[(i + 1) % out.length], l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1; return Math.abs((v[0] - a[0]) * (b[1] - a[1]) - (v[1] - a[1]) * (b[0] - a[0])) / l > tol * 0.5; });
}

/** El techo como dos mallas: la que se ve y una tapa invisible encima, que da grosor a la sombra para que no
 *  se cuele luz por la junta con la pared. La que se ve solo mira hacia abajo: tapa la luz, pero desde arriba se sigue viendo el interior. */
export function roofGroups({ y, poly, cap }) {
  const p = poly.map(([x, z]) => new THREE.Vector2(x, z)), index = THREE.ShapeUtils.triangulateShape(p, []).flat(), position = new Float32Array(p.length * 3), normal = new Float32Array(p.length * 3);
  p.forEach((v, i) => { position.set([v.x, y, v.y], i * 3); normal[i * 3 + 1] = -1; });
  for (let t = 0; t < index.length; t += 3) { const [a, b, c] = [p[index[t]], p[index[t + 1]], p[index[t + 2]]]; if ((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x) < 0) [index[t + 1], index[t + 2]] = [index[t + 2], index[t + 1]]; }
  const P = [], I = [], n = p.length; for (const v of p) P.push(v.x, y + cap, v.y); I.push(...index);
  for (let i = 0; i < n; i++) { const a = p[i], b = p[(i + 1) % n], k = P.length / 3; P.push(a.x, y, a.y, b.x, y, b.y, b.x, y + cap, b.y, a.x, y + cap, a.y); I.push(k, k + 1, k + 2, k, k + 2, k + 3); }
  const make = (position, normal, index) => ({ position, normal, uv: null, color: null, index: Uint32Array.from(index), doubleSided: false, kind: 'opaque' });
  return [make(position, normal, index), make(Float32Array.from(P), null, I)];
}
