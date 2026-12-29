/* global importScripts, occtimportjs */
onmessage = async ({ data: { kind, buffer, base } }) => {
  try {
    importScripts(base + 'occt-import-js.js');
    const occt = await occtimportjs({ locateFile: (f) => base + f });
    const read = { step: 'ReadStepFile', iges: 'ReadIgesFile', brep: 'ReadBrepFile' }[kind];
    const r = occt[read](new Uint8Array(buffer), { linearUnit: 'meter', linearDeflectionType: 'bounding_box_ratio', linearDeflection: 0.0006, angularDeflection: 0.25 });
    if (!r.success) throw new Error('El archivo CAD no se ha podido interpretar.');
    const meshes = r.meshes.flatMap((m) => {
      const position = Float32Array.from(m.attributes.position.array), normal = m.attributes.normal ? Float32Array.from(m.attributes.normal.array) : null;
      const all = m.index.array, colored = (m.brep_faces || []).filter(f => f.color);
      if (!colored.length) return [{ position, normal, index: Uint32Array.from(all), color: m.color ? [...m.color, 1] : null }];
      const by = new Map();
      for (const f of m.brep_faces) { const c = f.color || m.color || [0.8, 0.8, 0.8], k = c.join(); if (!by.has(k)) by.set(k, { c, ix: [] }); const l = by.get(k).ix; for (let t = f.first * 3; t < (f.last + 1) * 3; t++) l.push(all[t]); }
      return [...by.values()].map(({ c, ix }) => ({ position: position.slice(), normal: normal && normal.slice(), index: Uint32Array.from(ix), color: [...c, 1] }));
    });
    postMessage({ meshes }, meshes.flatMap(m => [m.position.buffer, m.index.buffer, ...(m.normal ? [m.normal.buffer] : [])]));
  } catch (e) { postMessage({ error: e.message || String(e) }); }
};
