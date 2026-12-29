// Copia a vendor/ solo lo que el visor usa de cada librería y convierte los imports «desnudos»
// en rutas relativas: así funciona sin compilar nada, sin CDN y también dentro de los workers.
//   node tools/vendor.mjs <carpeta con los paquetes npm desempaquetados>
import fs from 'node:fs';
import path from 'node:path';

const src = path.resolve(process.argv[2]);
const out = path.resolve(import.meta.dirname, '..', 'vendor');
const L = 'three/examples/jsm/';
const roots = [
  'three/build/three.module.js',
  'three-mesh-bvh/build/index.module.js',
  ...['GLTFLoader', 'DRACOLoader', 'KTX2Loader', 'STLLoader', 'PLYLoader', 'FBXLoader', 'ColladaLoader',
    'TDSLoader', '3MFLoader', 'AMFLoader', 'USDLoader', 'VRMLLoader', 'VOXLoader', 'LWOLoader', 'KMZLoader',
    'PCDLoader', 'XYZLoader', '3DMLoader', 'VTKLoader', 'TGALoader', 'DDSLoader', 'TIFFLoader',
  ].map(n => `${L}loaders/${n}.js`),
  `${L}controls/OrbitControls.js`, `${L}controls/TransformControls.js`,
  `${L}libs/meshopt_decoder.module.js`, `${L}libs/fflate.module.js`,
];
const bare = { three: 'three/build/three.module.js', 'three-mesh-bvh': 'three-mesh-bvh/build/index.module.js' };
const seen = new Set();

function visit(file) {
  if (seen.has(file)) return;
  seen.add(file);
  let code = fs.readFileSync(path.join(src, file), 'utf8');
  code = code.replace(/^(\s*(?:import|export)\b[^;'"]*?(?:from\s*)?|\}\s*from\s*)(['"])([^'"]+)\2/gm, (all, head, q, spec) => {
    let target;
    if (spec.startsWith('.')) target = path.posix.join(path.posix.dirname(file), spec);
    else if (bare[spec]) target = bare[spec];
    else return all;
    if (!fs.existsSync(path.join(src, target))) return all;
    visit(target);
    let rel = path.posix.relative(path.posix.dirname(file), target);
    if (!rel.startsWith('.')) rel = './' + rel;
    return head + q + rel + q;
  });
  code = code.replace(/\n\/\/# sourceMappingURL=.*$/m, '');
  const dest = path.join(out, file);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, code);
}
fs.rmSync(out, { recursive: true, force: true });
roots.forEach(visit);

const copy = (a, b = a) => {
  fs.mkdirSync(path.dirname(path.join(out, b)), { recursive: true });
  fs.copyFileSync(path.join(src, a), path.join(out, b));
};
for (const f of ['draco_decoder.js', 'draco_decoder.wasm', 'draco_wasm_wrapper.js']) {
  copy(`${L}libs/draco/${f}`); copy(`${L}libs/draco/gltf/${f}`);
}
for (const f of ['basis_transcoder.js', 'basis_transcoder.wasm']) copy(`${L}libs/basis/${f}`);
copy('occt-import-js/dist/occt-import-js.js'); copy('occt-import-js/dist/occt-import-js.wasm');
copy('web-ifc/web-ifc-api.js'); copy('web-ifc/web-ifc.wasm');
copy('rhino3dm/rhino3dm.js'); copy('rhino3dm/rhino3dm.wasm');
for (const [p, f] of [['three', 'LICENSE'], ['three-mesh-bvh', 'LICENSE'], ['web-ifc', 'LICENSE.md']]) copy(`${p}/${f}`);
copy('occt-import-js/dist/license.occt-import-js.txt'); copy('occt-import-js/dist/license.occt.txt');
console.log(seen.size, 'módulos');
