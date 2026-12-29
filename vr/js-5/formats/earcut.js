// Triangulación de polígonos planos cóncavos, con o sin agujeros unidos por un «puente».
//
// El recorte de orejas es O(n²), pero las caras de un modelo de arquitectura tienen decenas de
// lados, no miles. A cambio se elige siempre la oreja MÁS ABIERTA, así no salen agujas.

const cross = (ax, ay, bx, by, cx, cy) => (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);

function inside(px, py, ax, ay, bx, by, cx, cy) {
  return cross(ax, ay, bx, by, px, py) >= 0 && cross(bx, by, cx, cy, px, py) >= 0 && cross(cx, cy, ax, ay, px, py) >= 0;
}

/** x, y: contorno en sentido antihorario. Devuelve índices de tres en tres. */
export function triangulate2D(x, y) {
  const n = x.length, out = [];
  if (n < 3) return out;
  const next = new Int32Array(n), prev = new Int32Array(n);
  for (let i = 0; i < n; i++) { next[i] = (i + 1) % n; prev[i] = (i + n - 1) % n; }
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (let i = 0; i < n; i++) {
    minX = Math.min(minX, x[i]); maxX = Math.max(maxX, x[i]);
    minY = Math.min(minY, y[i]); maxY = Math.max(maxY, y[i]);
  }
  const eps = Math.max(maxX - minX, maxY - minY) ** 2 * 1e-11;

  const quality = (i) => {
    const a = prev[i], b = i, c = next[i];
    const area = cross(x[a], y[a], x[b], y[b], x[c], y[c]);
    if (area < -eps) return -1;                          // vértice entrante
    const ab = Math.hypot(x[b] - x[a], y[b] - y[a]);
    const bc = Math.hypot(x[c] - x[b], y[c] - y[b]);
    const ca = Math.hypot(x[a] - x[c], y[a] - y[c]);
    if (area <= eps) return ab + bc <= ca * 1.000001 ? 1e-9 : 3;   // colineal al final; pico plegado, fuera ya
    for (let p = next[c]; p !== a; p = next[p]) {
      const px = x[p], py = y[p];
      // Los extremos de un puente repiten vértice: estar justo encima no es estar dentro.
      if ((px === x[a] && py === y[a]) || (px === x[b] && py === y[b]) || (px === x[c] && py === y[c])) {
        // …salvo que el contorno se meta en la oreja a partir de ahí.
        const q = next[p], r = prev[p];
        const enters = (k) => cross(x[a], y[a], x[b], y[b], x[k], y[k]) > eps
          && cross(x[b], y[b], x[c], y[c], x[k], y[k]) > eps && cross(x[c], y[c], x[a], y[a], x[k], y[k]) > eps;
        if (enters(q) || enters(r)) return -1;
        continue;
      }
      if (inside(px, py, x[a], y[a], x[b], y[b], x[c], y[c])) return -1;
    }
    const longest = Math.max(ab, bc, ca);
    return area / (longest * longest) + 1e-6;
  };

  const q = new Float64Array(n);
  for (let i = 0; i < n; i++) q[i] = quality(i);
  let left = n, i = 0;
  while (left > 3) {
    let best = -1, bestQ = 0, k = i;
    for (let s = 0; s < left; s++) { if (q[k] > bestQ) { bestQ = q[k]; best = k; } k = next[k]; }
    if (best < 0) {
      // Contorno que se cruza a sí mismo: se corta por el vértice más saliente y se sigue.
      let widest = -Infinity;
      for (let s = 0; s < left; s++) {
        const a = prev[k], c = next[k], v = cross(x[a], y[a], x[k], y[k], x[c], y[c]);
        if (v > widest) { widest = v; best = k; }
        k = next[k];
      }
    }
    const a = prev[best], c = next[best];
    if (Math.abs(cross(x[a], y[a], x[best], y[best], x[c], y[c])) > eps) out.push(a, best, c);
    next[a] = c; prev[c] = a; left--; i = c;
    // Al quitar una oreja pueden abrirse otras lejos de ella, solo si estorbaba: se repasa todo.
    k = c;
    for (let s = 0; s < left; s++) { if (q[k] < 0 || k === a || k === c) q[k] = quality(k); k = next[k]; }
  }
  const a = prev[i], c = next[i];
  if (Math.abs(cross(x[a], y[a], x[i], y[i], x[c], y[c])) > eps) out.push(a, i, c);
  return out;
}

/**
 * Triangula una cara 3D. El resultado solo depende de la forma, no de por qué vértice empieza
 * ni de hacia dónde gira: si el archivo trae la misma cara dos veces (anverso y reverso), las
 * dos salen con los mismos triángulos y se pueden emparejar después.
 */
export function triangulateFace(px, py, pz) {
  const n = px.length;
  if (n < 3) return [];
  if (n === 3) return [0, 1, 2];
  let nx = 0, ny = 0, nz = 0;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    nx += (py[i] - py[j]) * (pz[i] + pz[j] - 2 * pz[0]);
    ny += (pz[i] - pz[j]) * (px[i] + px[j] - 2 * px[0]);
    nz += (px[i] - px[j]) * (py[i] + py[j] - 2 * py[0]);
  }
  const ax = Math.abs(nx), ay = Math.abs(ny), az = Math.abs(nz);
  if (!(ax + ay + az > 0)) return [];
  const [u, v, d] = ax >= ay && ax >= az ? [py, pz, nx] : ay >= az ? [pz, px, ny] : [px, py, nz];

  let first = 0;
  for (let i = 1; i < n; i++) {
    if (u[i] < u[first] || (u[i] === u[first] && v[i] < v[first])) first = i;
  }
  const step = d > 0 ? 1 : n - 1;
  const order = new Int32Array(n), x = new Float64Array(n), y = new Float64Array(n);
  for (let i = 0; i < n; i++) { const k = (first + i * step) % n; order[i] = k; x[i] = u[k]; y[i] = v[k]; }

  let tris;
  if (n === 4) {
    const convex = (a, b, c) => cross(x[a], y[a], x[b], y[b], x[c], y[c]) > 0;
    const d02 = convex(0, 1, 2) && convex(0, 2, 3), d13 = convex(1, 2, 3) && convex(1, 3, 0);
    const l02 = Math.hypot(x[0] - x[2], y[0] - y[2]), l13 = Math.hypot(x[1] - x[3], y[1] - y[3]);
    tris = d02 && (!d13 || l02 <= l13) ? [0, 1, 2, 0, 2, 3] : d13 ? [1, 2, 3, 1, 3, 0] : triangulate2D(x, y);
  } else {
    tris = triangulate2D(x, y);
  }
  const out = new Array(tris.length);
  for (let i = 0; i < tris.length; i += 3) {
    out[i] = order[tris[i]];
    out[i + 1] = order[tris[step === 1 ? i + 1 : i + 2]];
    out[i + 2] = order[tris[step === 1 ? i + 2 : i + 1]];
  }
  return out;
}
