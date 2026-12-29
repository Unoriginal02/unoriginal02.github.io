import { parseOBJ } from '../formats/obj.js';
import { prepare } from './prepare.js';

let source = null;

const handlers = {
  parseOBJ({ buffer }) {
    const r = parseOBJ(new Uint8Array(buffer));
    source = r.groups;
    return { names: r.groups.map(g => g.name), hasUv: r.groups.map(g => !!g.uv), hasColor: r.groups.map(g => !!g.color), libs: r.libs, unit: r.unit, lines: r.lines, bounds: bounds(source), triangles: r.groups.reduce((s, g) => s + g.index.length / 3, 0) };
  },
  setGroups({ groups }) { source = groups; return { bounds: bounds(source) }; },
  /** matrix: giro (9 números, por filas) · scale: metros por unidad. Se centra en planta y se apoya en y = 0. */
  prepare({ kinds, matrix: m, scale, atlas, ground, extra, lite, roofs = [] }) {
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    const grow = (p) => { for (let i = 0; i < p.length; i += 3) for (let a = 0; a < 3; a++) { const v = (m[a * 3] * p[i] + m[a * 3 + 1] * p[i + 1] + m[a * 3 + 2] * p[i + 2]) * scale; if (v < min[a]) min[a] = v; if (v > max[a]) max[a] = v; } };
    for (const g of source) grow(g.position);
    if (extra) grow(extra);
    const off = [-(min[0] + max[0]) / 2, -min[1], -(min[2] + max[2]) / 2];
    const groups = source.map((g, i) => {
      const n = g.position.length, position = new Float32Array(n), normal = g.normal ? new Float32Array(n) : null;
      for (let k = 0; k < n; k += 3) for (let a = 0; a < 3; a++) {
        position[k + a] = (m[a * 3] * g.position[k] + m[a * 3 + 1] * g.position[k + 1] + m[a * 3 + 2] * g.position[k + 2]) * scale + off[a];
        if (normal) normal[k + a] = m[a * 3] * g.normal[k] + m[a * 3 + 1] * g.normal[k + 1] + m[a * 3 + 2] * g.normal[k + 2];
      }
      return { ...g, ...(kinds[i] || {}), position, normal };
    });
    groups.push(...roofs);
    const r = prepare(groups, { atlas, ground, lite, box: extra && { min: min.map((v, a) => v + off[a]), max: max.map((v, a) => v + off[a]) } }, (f) => postMessage({ progress: f }));
    r.offset = off; r.top = max[1] + off[1];      // la altura del modelo, sin los techos añadidos
    return r;
  },
};

function bounds(groups) {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (const { position: p } of groups) for (let i = 0; i < p.length; i++) { const a = i % 3; if (p[i] < min[a]) min[a] = p[i]; if (p[i] > max[a]) max[a] = p[i]; }
  return { min, max };
}

function buffers(o, set = new Set()) {
  if (ArrayBuffer.isView(o)) set.add(o.buffer); else if (o instanceof ArrayBuffer) set.add(o);
  else if (o && typeof o === 'object') for (const v of Object.values(o)) buffers(v, set);
  return set;
}

onmessage = ({ data: { id, type, ...args } }) => {
  try { const result = handlers[type](args); postMessage({ id, result }, [...buffers(result)]); }
  catch (e) { console.error(e); postMessage({ id, error: e.message || String(e) }); }
};
