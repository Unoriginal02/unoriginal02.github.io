import { IfcAPI } from '../../vendor/web-ifc/web-ifc-api.js';
onmessage = async ({ data: { buffer, base } }) => {
  try {
    const api = new IfcAPI(); api.SetWasmPath(base, true); await api.Init(undefined, true);
    const id = api.OpenModel(new Uint8Array(buffer), { COORDINATE_TO_ORIGIN: true });
    const groups = new Map();
    api.StreamAllMeshes(id, (mesh) => {
      const n = mesh.geometries.size();
      for (let i = 0; i < n; i++) {
        const g = mesh.geometries.get(i), c = g.color, key = [c.x, c.y, c.z, c.w].map(v => v.toFixed(3)).join();
        const geo = api.GetGeometry(id, g.geometryExpressID), v = api.GetVertexArray(geo.GetVertexData(), geo.GetVertexDataSize()), ix = api.GetIndexArray(geo.GetIndexData(), geo.GetIndexDataSize());
        if (!groups.has(key)) groups.set(key, { color: [c.x, c.y, c.z, c.w], P: [], N: [], I: [], n: 0 });
        const o = groups.get(key), m = g.flatTransformation, cnt = v.length / 6, P = new Float32Array(cnt * 3), N = new Float32Array(cnt * 3);
        for (let k = 0; k < cnt; k++) {
          const x = v[k * 6], y = v[k * 6 + 1], z = v[k * 6 + 2], a = v[k * 6 + 3], b = v[k * 6 + 4], d = v[k * 6 + 5];
          for (let r = 0; r < 3; r++) { P[k * 3 + r] = m[r] * x + m[4 + r] * y + m[8 + r] * z + m[12 + r]; N[k * 3 + r] = m[r] * a + m[4 + r] * b + m[8 + r] * d; }
        }
        o.P.push(P); o.N.push(N); o.I.push(Uint32Array.from(ix, q => q + o.n)); o.n += cnt; geo.delete();
      }
    });
    const join = (T, l) => { const out = new T(l.reduce((s, a) => s + a.length, 0)); let o = 0; for (const a of l) { out.set(a, o); o += a.length; } return out; };
    const meshes = [...groups.values()].map(o => ({ color: o.color, position: join(Float32Array, o.P), normal: join(Float32Array, o.N), index: join(Uint32Array, o.I) }));
    api.CloseModel(id);
    postMessage({ meshes }, meshes.flatMap(m => [m.position.buffer, m.normal.buffer, m.index.buffer]));
  } catch (e) { postMessage({ error: e.message || String(e) }); }
};
