// Cose las uniones en «T». Cuando una cara termina a mitad del borde de otra, entre las dos queda
// una rendija del grosor de un pelo por la que se ve el otro lado (los puntitos que parpadean) y
// por la que se cuela la luz. Aquí se añade a ese borde el vértice que le faltaba. No cambia la
// forma de nada: los puntos nuevos están justo encima de la arista.

import { triangulate2D } from '../formats/earcut.js';

export function healTJunctions(groups, base, wid, diag) {
  const tol = diag * 6e-6, total = groups.reduce((s, g) => s + g.index.length / 3, 0), nV = wid.length;
  const cell = diag / Math.min(1000, Math.max(48, Math.cbrt(total) * 9)), inv = 1 / cell;
  const X = new Float32Array(nV), Y = new Float32Array(nV), Z = new Float32Array(nV), used = new Uint8Array(nV);
  const at = (gi, i) => groups[gi].position.subarray(i * 3, i * 3 + 3), where = (w) => [X[w], Y[w], Z[w]];
  groups.forEach((g, gi) => {
    const p = g.position, o = base[gi]; for (let i = 0, n = p.length / 3; i < n; i++) if (wid[o + i] === o + i) { X[o + i] = p[i * 3]; Y[o + i] = p[i * 3 + 1]; Z[o + i] = p[i * 3 + 2]; }
    if (!g.ground) for (const i of g.index) used[wid[o + i]] = 1;
  });
  // Rejilla de vértices. El que está pegado al borde de una casilla entra también en la vecina.
  let size = 1; while (size < nV * 2) size *= 2;
  const mask = size - 1, table = new Int32Array(size).fill(-1); let item = new Int32Array(nV * 2), next = new Int32Array(nV * 2), count = 0;
  const slot = (x, y, z) => { const h = Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791); return (h ^ (h >>> 13)) & mask; };
  const put = (h, w) => { if (count === item.length) { const a = new Int32Array(count * 2), b = new Int32Array(count * 2); a.set(item); b.set(next); item = a; next = b; } item[count] = w; next[count] = table[h]; table[h] = count++; };
  for (let w = 0; w < nV; w++) {
    if (!used[w]) continue;
    const x0 = Math.floor((X[w] - tol) * inv), x1 = Math.floor((X[w] + tol) * inv), y0 = Math.floor((Y[w] - tol) * inv), y1 = Math.floor((Y[w] + tol) * inv), z0 = Math.floor((Z[w] - tol) * inv), z1 = Math.floor((Z[w] + tol) * inv);
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) for (let z = z0; z <= z1; z++) put(slot(x, y, z), w);
  }
  // Aristas. En modelos normales se miran todas: dos cajas cerradas pegadas también dejan rendija
  // entre ellas. En los enormes, solo las que quedan abiertas.
  let es = 1; while (es < total * 4) es *= 2;
  const ea = new Int32Array(es).fill(-1), eb = new Int32Array(es), en = new Uint8Array(es), every = total < 1.6e5;
  const find = (a, b) => { if (a > b) { const t = a; a = b; b = t; } let h = Math.imul(a, 0x9e3779b1) ^ Math.imul(b, 0x85ebca6b); h = (h ^ (h >>> 15)) & (es - 1); while (ea[h] !== -1 && (ea[h] !== a || eb[h] !== b)) h = (h + 1) & (es - 1); return h; };
  groups.forEach((g, gi) => {
    if (g.ground) return; const ix = g.index, o = base[gi];
    for (let i = 0; i < ix.length; i++) { const a = wid[o + ix[i]], b = wid[o + ix[i % 3 === 2 ? i - 2 : i + 1]]; if (a === b) continue; const h = find(a, b); if (ea[h] < 0) { ea[h] = Math.min(a, b); eb[h] = Math.max(a, b); } if (en[h] < 9) en[h]++; }
  });
  const splits = new Map(), seen = new Int32Array(nV).fill(-1);
  for (let h = 0; h < es; h++) {
    if (ea[h] < 0 || (en[h] === 2 && !every)) continue;
    const a = ea[h], b = eb[h], ax = X[a], ay = Y[a], az = Z[a], dx = X[b] - ax, dy = Y[b] - ay, dz = Z[b] - az, L2 = dx * dx + dy * dy + dz * dz, L = Math.sqrt(L2);
    if (L < tol * 10) continue;
    let cx = Math.floor(ax * inv), cy = Math.floor(ay * inv), cz = Math.floor(az * inv); const hits = [];
    const sx = dx > 0 ? 1 : -1, sy = dy > 0 ? 1 : -1, sz = dz > 0 ? 1 : -1, ix = Math.abs(cell / dx), iy = Math.abs(cell / dy), iz = Math.abs(cell / dz);
    let tx = dx ? ((cx + (dx > 0 ? 1 : 0)) * cell - ax) / dx : Infinity, ty = dy ? ((cy + (dy > 0 ? 1 : 0)) * cell - ay) / dy : Infinity, tz = dz ? ((cz + (dz > 0 ? 1 : 0)) * cell - az) / dz : Infinity;
    for (let guard = 0; guard < 4000; guard++) {
      for (let k = table[slot(cx, cy, cz)]; k >= 0; k = next[k]) {
        const w = item[k]; if (w === a || w === b || seen[w] === h) continue; seen[w] = h;
        const px = X[w] - ax, py = Y[w] - ay, pz = Z[w] - az, t = (px * dx + py * dy + pz * dz) / L2;
        if (t * L < tol * 2 || (1 - t) * L < tol * 2) continue;
        const ex = px - dx * t, ey = py - dy * t, ez = pz - dz * t; if (ex * ex + ey * ey + ez * ez < tol * tol) hits.push({ w, t });
      }
      if (tx > 1 && ty > 1 && tz > 1) break;
      if (tx <= ty && tx <= tz) { cx += sx; tx += ix; } else if (ty <= tz) { cy += sy; ty += iy; } else { cz += sz; tz += iz; }
    }
    if (hits.length) splits.set(h, hits.sort((p, q) => p.t - q.t));
  }
  if (!splits.size) return 0;
  let added = 0;
  groups.forEach((g, gi) => {
    if (g.ground) return;
    const ix = g.index, out = [], extra = [], n = g.position.length / 3; let touched = false;
    for (let t = 0; t < ix.length; t += 3) {
      const ring = [];
      for (let e = 0; e < 3; e++) {
        const i = ix[t + e], j = ix[t + (e + 1) % 3], a = wid[base[gi] + i], b = wid[base[gi] + j]; ring.push({ i });
        const s = a !== b && splits.get(find(a, b)); if (!s) continue;
        for (const h of a < b ? s : [...s].reverse()) ring.push({ i, j, f: a < b ? h.t : 1 - h.t, w: h.w });
      }
      if (ring.length === 3) { out.push(ix[t], ix[t + 1], ix[t + 2]); continue; }
      touched = true;
      const P = ring.map(r => (r.w === undefined ? at(gi, r.i) : where(r.w))), [A, B, C] = [0, 1, 2].map(e => at(gi, ix[t + e]));
      const u = [B[0] - A[0], B[1] - A[1], B[2] - A[2]], v = [C[0] - A[0], C[1] - A[1], C[2] - A[2]], m = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
      const ax = m.map(Math.abs), d = ax[0] >= ax[1] && ax[0] >= ax[2] ? 0 : ax[1] >= ax[2] ? 1 : 2, U = (d + 1) % 3, W = (d + 2) % 3, sg = m[d] > 0 ? 1 : -1;
      const tri = triangulate2D(P.map(p => p[U] * sg), P.map(p => p[W]));
      if (!tri.length) { out.push(ix[t], ix[t + 1], ix[t + 2]); continue; }
      const id = ring.map((r) => { if (r.w === undefined) return r.i; extra.push(r); added++; return n + extra.length - 1; });
      for (const k of tri) out.push(id[k]);
    }
    if (!touched) return;
    const grow = (a, s, pos) => {
      if (!a) return a; const b = new Float32Array(a.length + extra.length * s); b.set(a);
      extra.forEach((r, q) => { const o = a.length + q * s; if (pos) b.set(where(r.w), o); else for (let k = 0; k < s; k++) b[o + k] = a[r.i * s + k] * (1 - r.f) + a[r.j * s + k] * r.f; });
      return b;
    };
    const old = g.position; g.normal = grow(g.normal, 3); g.uv = grow(g.uv, 2); g.uv1 = grow(g.uv1, 2); g.color = grow(g.color, g.colorSize || 3); g.position = grow(old, 3, true); g.index = Uint32Array.from(out);
  });
  return added;
}
