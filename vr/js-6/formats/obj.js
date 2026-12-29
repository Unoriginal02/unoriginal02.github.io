// Lector de .obj propio. Trabaja sobre los bytes (sin crear ni una cadena por línea), así que
// aguanta archivos de cientos de megas, y triangula cada cara respetando sus huecos.
// No importa nada de three: corre dentro del worker.

import { triangulateFace } from './earcut.js';

class Grow {
  constructor(Type, n = 4096) { this.a = new Type(n); this.n = 0; }
  push(v) {
    if (this.n === this.a.length) { const b = new this.a.constructor(this.n * 2); b.set(this.a); this.a = b; }
    this.a[this.n++] = v;
  }
  done() { return this.a.slice(0, this.n); }
}

const UNITS = {
  meter: 1, metre: 1, m: 1, millimeter: 0.001, millimetre: 0.001, mm: 0.001, centimeter: 0.01, centimetre: 0.01,
  cm: 0.01, decimeter: 0.1, dm: 0.1, kilometer: 1000, km: 1000, inch: 0.0254, inche: 0.0254, in: 0.0254,
  feet: 0.3048, foot: 0.3048, ft: 0.3048, yard: 0.9144,
};

/** Dedupe de la terna posición/uv/normal: tabla hash abierta sobre enteros. */
class Corners {
  constructor() { this.size = 1 << 12; this.table = new Int32Array(this.size).fill(-1); this.k = new Grow(Int32Array); this.count = 0; }
  hash(a, b, c) { return (Math.imul(a, 73856093) ^ Math.imul(b, 19349663) ^ Math.imul(c, 83492791)) >>> 0; }
  get(a, b, c) {
    if (this.count * 2 > this.size) this.rehash();
    const k = this.k.a, mask = this.size - 1;
    let h = this.hash(a, b, c) & mask;
    for (;;) {
      const i = this.table[h];
      if (i < 0) break;
      if (k[i * 3] === a && k[i * 3 + 1] === b && k[i * 3 + 2] === c) return i;
      h = (h + 1) & mask;
    }
    this.table[h] = this.count;
    this.k.push(a); this.k.push(b); this.k.push(c);
    return this.count++;
  }
  rehash() {
    this.size *= 4; this.table = new Int32Array(this.size).fill(-1);
    const k = this.k.a, mask = this.size - 1;
    for (let i = 0; i < this.count; i++) {
      let h = this.hash(k[i * 3], k[i * 3 + 1], k[i * 3 + 2]) & mask;
      while (this.table[h] >= 0) h = (h + 1) & mask;
      this.table[h] = i;
    }
  }
}

/** @param {Uint8Array} b */
export function parseOBJ(b) {
  const len = b.length;
  const V = new Grow(Float64Array), C = new Grow(Float32Array), T = new Grow(Float32Array), N = new Grow(Float32Array);
  let colored = false;
  const groups = new Map();
  let material = '', group = null;
  const libs = [];
  let unit = null, i = 0;
  const text = new TextDecoder();
  const lines = new Grow(Float64Array, 64);

  const useGroup = () => {
    group = groups.get(material);
    if (!group) groups.set(material, group = { name: material, corners: new Corners(), index: new Grow(Uint32Array) });
  };

  const isEnd = (c) => c === 10 || c === 13;
  const blanks = () => {
    for (;;) {
      const c = b[i];
      if (c === 32 || c === 9) i++;
      else if (c === 92 && isEnd(b[i + 1])) i += b[i + 1] === 13 && b[i + 2] === 10 ? 3 : 2;   // «\» al final: sigue abajo
      else return;
    }
  };
  /** Lee un número en `i`, o NaN si no lo hay. */
  const number = () => {
    blanks();
    const start = i;
    let c = b[i], neg = false;
    if (c === 45) { neg = true; c = b[++i]; } else if (c === 43) c = b[++i];
    let m = 0, digits = 0, exp = 0;
    while (c >= 48 && c <= 57) { if (digits < 17) { m = m * 10 + c - 48; if (m) digits++; } else exp++; c = b[++i]; }
    if (c === 46) {
      c = b[++i];
      while (c >= 48 && c <= 57) { if (digits < 17) { m = m * 10 + c - 48; if (m) digits++; exp--; } c = b[++i]; }
    }
    if (i === start || (i === start + 1 && (neg || b[start] === 46))) { i = start; return NaN; }
    if (c === 101 || c === 69) {
      c = b[++i];
      let eneg = false, e = 0;
      if (c === 45) { eneg = true; c = b[++i]; } else if (c === 43) c = b[++i];
      while (c >= 48 && c <= 57) { e = e * 10 + c - 48; c = b[++i]; }
      exp += eneg ? -e : e;
    }
    const v = exp === 0 ? m : exp < 0 && exp >= -22 ? m / 10 ** -exp : m * 10 ** exp;
    return neg ? -v : v;
  };
  const integer = () => {
    let c = b[i], neg = false, m = 0, any = false;
    if (c === 45) { neg = true; c = b[++i]; }
    while (c >= 48 && c <= 57) { m = m * 10 + c - 48; any = true; c = b[++i]; }
    return any ? (neg ? -m : m) : 0;
  };
  const rest = () => {
    blanks();
    const s = i;
    while (i < len && !isEnd(b[i])) i++;
    return text.decode(b.subarray(s, i)).trim();
  };

  const fv = [], ft = [], fn = [], px = [], py = [], pz = [];
  const readCorners = () => {
    fv.length = ft.length = fn.length = 0;
    const nv = V.n / 3, nt = T.n / 2, nn = N.n / 3;
    for (;;) {
      blanks();
      const c = b[i];
      if (!(c === 45 || (c >= 48 && c <= 57))) break;
      let v = integer(), t = 0, n = 0;
      if (b[i] === 47) { i++; if (b[i] !== 47) t = integer(); if (b[i] === 47) { i++; n = integer(); } }
      v = v < 0 ? nv + v : v - 1; t = t < 0 ? nt + t : t - 1; n = n < 0 ? nn + n : n - 1;
      if (v < 0 || v >= nv) continue;
      // Un vértice repetido seguido no aporta nada y rompe la triangulación.
      if (fv.length && fv[fv.length - 1] === v) continue;
      fv.push(v); ft.push(t < nt ? t : -1); fn.push(n < nn ? n : -1);
    }
  };

  while (i < len) {
    while (i < len && b[i] <= 32) i++;
    const c = b[i], d = b[i + 1];
    if (c === 118 && (d === 32 || d === 9)) {                         // v
      i += 1;
      V.push(number()); V.push(number()); V.push(number());
      const r = number();
      if (r === r) {
        const g = number(), bl = number();
        if (bl === bl) {                                              // color por vértice (no el peso w)
          if (!colored) { colored = true; while (C.n < V.n - 3) C.push(1); }
          const s = r > 1 || g > 1 || bl > 1 ? 1 / 255 : 1;
          C.push(r * s); C.push(g * s); C.push(bl * s);
        }
      }
      while (colored && C.n < V.n) C.push(1);
    } else if (c === 118 && d === 116) { i += 2; T.push(number()); T.push(number() || 0); }
    else if (c === 118 && d === 110) { i += 2; N.push(number()); N.push(number()); N.push(number()); }
    else if (c === 102 && (d === 32 || d === 9)) {                    // f
      i += 1;
      readCorners();
      let n = fv.length;
      if (n > 3 && fv[0] === fv[n - 1]) n--;
      if (n >= 3) {
        if (!group) useGroup();
        let tris;
        if (n === 3) tris = [0, 1, 2];
        else {
          px.length = py.length = pz.length = n;
          const a = V.a;
          for (let k = 0; k < n; k++) { const o = fv[k] * 3; px[k] = a[o]; py[k] = a[o + 1]; pz[k] = a[o + 2]; }
          tris = triangulateFace(px, py, pz);
        }
        for (const k of tris) group.index.push(group.corners.get(fv[k], ft[k], fn[k]));
      }
    } else if (c === 108 && (d === 32 || d === 9)) {                  // l
      i += 1;
      readCorners();
      for (let k = 1; k < fv.length; k++) for (const p of [fv[k - 1], fv[k]]) for (let a = 0; a < 3; a++) lines.push(V.a[p * 3 + a]);
    } else if (c === 117 && b[i + 5] === 108) { i += 6; material = rest(); useGroup(); }     // usemtl
    else if (c === 109 && b[i + 4] === 105) { i += 6; libs.push(rest()); }                    // mtllib
    else if (c === 35 && unit === null) {                                                    // comentario con unidades
      const m = /units?\s*[=:]\s*([a-z]+)/i.exec(rest());
      if (m) { const w = m[1].toLowerCase(); unit = UNITS[w] ?? UNITS[w.replace(/s$/, '')] ?? null; }
    }
    while (i < len && !isEnd(b[i])) i++;
  }

  // Coordenadas georreferenciadas: se resta el origen en doble precisión antes de pasar a float.
  const va = V.a, nv = V.n / 3;
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let k = 0; k < V.n; k++) { const a = k % 3, v = va[k]; if (v < min[a]) min[a] = v; if (v > max[a]) max[a] = v; }
  const origin = nv ? min.map((m, a) => (Math.max(Math.abs(m), Math.abs(max[a])) > 1e3 * Math.max(1e-9, max[a] - m) ? (m + max[a]) / 2 : 0)) : [0, 0, 0];

  const out = [];
  for (const g of groups.values()) {
    if (!g.index.n) continue;
    const k = g.corners.k.a, n = g.corners.count;
    const position = new Float32Array(n * 3);
    let hasN = N.n > 0, hasT = T.n > 0;
    for (let q = 0; q < n && (hasN || hasT); q++) { if (k[q * 3 + 2] < 0) hasN = false; if (k[q * 3 + 1] < 0) hasT = false; }
    const normal = hasN ? new Float32Array(n * 3) : null, uv = hasT ? new Float32Array(n * 2) : null;
    const color = colored ? new Float32Array(n * 3) : null;
    for (let q = 0; q < n; q++) {
      const v = k[q * 3] * 3, t = k[q * 3 + 1] * 2, m = k[q * 3 + 2] * 3;
      for (let a = 0; a < 3; a++) {
        position[q * 3 + a] = va[v + a] - origin[a];
        if (normal) normal[q * 3 + a] = N.a[m + a];
        if (color) color[q * 3 + a] = C.a[v + a];
      }
      if (uv) { uv[q * 2] = T.a[t]; uv[q * 2 + 1] = T.a[t + 1]; }
    }
    out.push({ name: g.name, position, normal, uv, color, index: g.index.done() });
  }
  const segs = lines.n ? Float32Array.from(lines.a.subarray(0, lines.n), (v, k) => v - origin[k % 3]) : null;
  return { groups: out, lines: segs, libs, unit, origin };
}

/** .mtl → descripción neutra de materiales. */
export function parseMTL(source) {
  const out = {};
  let m = null;
  for (const raw of source.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line[0] === '#') continue;
    const at = line.search(/\s/);
    const key = (at < 0 ? line : line.slice(0, at)).toLowerCase(), value = at < 0 ? '' : line.slice(at + 1).trim();
    if (key === 'newmtl') { m = out[value] = {}; continue; }
    if (!m) continue;
    const nums = value.split(/\s+/).map(Number);
    if (key === 'kd') m.color = nums.slice(0, 3);
    else if (key === 'ke') m.emissive = nums.slice(0, 3);
    else if (key === 'ks') m.specular = nums.slice(0, 3);
    else if (key === 'ns') m.shininess = nums[0];
    else if (key === 'pr') m.roughness = nums[0];
    else if (key === 'pm') m.metalness = nums[0];
    else if (key === 'd') m.opacity = nums[nums.length - 1];
    else if (key === 'tr' && m.opacity === undefined) m.opacity = 1 - nums[0];
    else if (/^(map_|bump|norm|disp)/.test(key)) {
      // Opciones delante del nombre: -s u v w, -o u v w, -bm n…
      const map = { file: value };
      const opt = /^-(\w+)((?:\s+(?:-?[\d.]+(?:e-?\d+)?|on|off|[rgbmlz](?=\s)))+)\s+/i;
      let hit;
      while ((hit = opt.exec(map.file))) {
        const args = hit[2].trim().split(/\s+/).map(Number);
        if (hit[1] === 's') map.scale = args; else if (hit[1] === 'o') map.offset = args; else if (hit[1] === 'bm') map.strength = args[0];
        map.file = map.file.slice(hit[0].length);
      }
      m[{ map_kd: 'map', map_ke: 'emissiveMap', map_d: 'alphaMap', norm: 'normalMap', map_kn: 'normalMap',
        map_bump: 'bumpMap', bump: 'bumpMap', map_pr: 'roughnessMap', map_pm: 'metalnessMap' }[key] || key] = map;
    }
  }
  return out;
}
