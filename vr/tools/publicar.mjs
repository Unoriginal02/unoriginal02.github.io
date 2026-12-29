// Copia el visor a la carpeta de la web:  node tools/publicar.mjs <carpeta vr de la web>
//
// El navegador guarda cada archivo unos minutos por su cuenta, y tras publicar podía juntar unos nuevos
// con otros viejos. Por eso el código de cada versión va en su propia carpeta (js-4, js-5…) y la página
// apunta solo a la suya. La anterior se conserva para quien aún tenga abierta o guardada la página vieja.
import fs from 'node:fs';
import path from 'node:path';
import { VERSION } from '../js/version.js';

const from = path.resolve(import.meta.dirname, '..'), to = path.resolve(process.argv[2] || '');
if (!process.argv[2] || !fs.existsSync(path.join(to, 'index.html'))) throw new Error('Falta la carpeta del visor en la web.');
const page = fs.readFileSync(path.join(to, 'index.html'), 'utf8'), live = page.match(/src="\.\/(js[^/]*)\/main\.js"/)?.[1], mine = `js-${VERSION}`;
if (live === mine) throw new Error(`La versión ${VERSION} ya está publicada: sube el número en js/version.js.`);
fs.cpSync(path.join(from, 'js'), path.join(to, mine), { recursive: true });
for (const d of ['css', 'vendor', 'tools']) fs.cpSync(path.join(from, d), path.join(to, d), { recursive: true });
for (const f of ['README.md', 'robots.txt']) fs.copyFileSync(path.join(from, f), path.join(to, f));
const html = fs.readFileSync(path.join(from, 'index.html'), 'utf8').replace('./js/main.js', `./${mine}/main.js`).replace('./css/styles.css', `./css/styles.css?v=${VERSION}`);
if (!html.includes(mine) || !html.includes(`?v=${VERSION}`)) throw new Error('No encuentro el código o los estilos en index.html.');
fs.writeFileSync(path.join(to, 'index.html'), html);
const old = fs.readdirSync(to).filter(d => /^js(-\d+)?$/.test(d) && d !== mine && d !== live); for (const d of old) fs.rmSync(path.join(to, d), { recursive: true });
console.log(`Versión ${VERSION} copiada. Se conserva ${live}.${old.length ? ' Quitadas: ' + old.join(', ') + '.' : ''}`);
