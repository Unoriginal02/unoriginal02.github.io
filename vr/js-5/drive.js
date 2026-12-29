// La carpeta de Google Drive: qué hay dentro y cómo se baja.
//
// Se usa la API de Drive con una clave de solo lectura (js/config.js). Es la única vía que
// funciona desde una web estática: los enlaces normales de descarga de Drive no se dejan leer
// desde otra página. Con la carpeta compartida como «cualquiera con el enlace» no hay que iniciar
// sesión, que dentro de unas gafas sería un suplicio.

import { Notice } from './notice.js';
import { DRIVE, requestedFolder } from './config.js';
import { FORMATS, COMPANIONS, CLOSED, extensionOf } from './formats/index.js';

const API = 'https://www.googleapis.com/drive/v3/files';
const FOLDER = 'application/vnd.google-apps.folder', SHORTCUT = 'application/vnd.google-apps.shortcut';
export const rootFolder = () => requestedFolder();

function url(path, params) {
  const u = new URL(API + path);
  for (const [k, v] of Object.entries({ supportsAllDrives: 'true', ...params, key: DRIVE.apiKey })) u.searchParams.set(k, v);
  return u;
}

async function explain(response) {
  let detail = ''; try { detail = (await response.json())?.error?.message || ''; } catch { /* no era JSON */ }
  const s = response.status;
  if (s === 404 || s === 400) return new Error('Drive no encuentra la carpeta. Comprueba que está compartida como «Cualquier persona con el enlace».');
  if (s === 429 || /quota|rate/i.test(detail)) return new Error('Drive ha recibido demasiadas peticiones seguidas. Espera un minuto y vuelve a probar.');
  if (s === 403 || s === 401) return new Error(/referer|referrer|blocked/i.test(detail) ? `La clave de Drive no está autorizada para ${location.origin}.` : 'Drive no deja leer la carpeta. Compártela como «Cualquier persona con el enlace».');
  return new Error(`Drive no responde bien (${s}). Prueba otra vez en un momento.`);
}

async function get(u) {
  let r; try { r = await fetch(u); } catch { throw new Notice('No hay conexión con Google Drive.'); }
  if (!r.ok) throw await explain(r); return r;
}

const byName = (a, b) => a.name.localeCompare(b.name, 'es', { numeric: true, sensitivity: 'base' });

/** Reparte los archivos de una carpeta en modelos y acompañantes (materiales, texturas…). */
export function sort(files) {
  const folders = [], models = [], companions = new Map();
  for (const f of files) {
    if (f.folder) { folders.push(f); continue; }
    const ext = extensionOf(f.name);
    companions.set(f.name.toLowerCase(), f);
    if (FORMATS[ext] || CLOSED[ext]) models.push({ ...f, ext, closed: !FORMATS[ext] });
    else if (!COMPANIONS.includes(ext) && !/^\./.test(f.name)) continue;
  }
  return { folders: folders.sort(byName), models: models.sort(byName), companions };
}

export async function listFolder(id = rootFolder()) {
  if (!DRIVE.apiKey || !id) throw new Notice('Falta configurar la carpeta de Drive en js/config.js.');
  const files = []; let pageToken = '';
  do {
    const r = await get(url('', { includeItemsFromAllDrives: 'true', q: `'${id}' in parents and trashed = false`, pageSize: '1000',
      fields: 'nextPageToken, files(id, name, mimeType, size, modifiedTime, shortcutDetails)', ...(pageToken ? { pageToken } : {}) }));
    const d = await r.json(); pageToken = d.nextPageToken || '';
    for (const f of d.files || []) {
      const link = f.mimeType === SHORTCUT ? f.shortcutDetails : null, mime = link?.targetMimeType || f.mimeType;
      files.push({ id: link?.targetId || f.id, name: f.name, size: Number(f.size) || 0, modified: f.modifiedTime || '', folder: mime === FOLDER });
    }
  } while (pageToken);
  return { id, ...sort(files) };
}

// Lo ya descargado se guarda en el navegador mientras el archivo no cambie en Drive.
const store = async () => { try { return await caches.open('vmv-modelos'); } catch { return null; } };
const keyOf = (f) => `${location.origin}/__modelo/${f.id}/${encodeURIComponent(f.modified || f.size)}`;

export async function download(file, onProgress = () => {}) {
  if (file.blob) return file.blob.arrayBuffer();
  const cache = file.id ? await store() : null, key = file.id && keyOf(file);
  try { const hit = await cache?.match(key); if (hit) return await hit.arrayBuffer(); } catch { /* se baja otra vez */ }
  const r = await get(file.url || url('/' + file.id, { alt: 'media' }));
  const total = Number(r.headers.get('content-length')) || file.size;
  let buffer;
  if (!r.body || !total) buffer = await r.arrayBuffer();
  else {
    const reader = r.body.getReader(), chunks = []; let n = 0;
    for (;;) { const { done, value } = await reader.read(); if (done) break; chunks.push(value); n += value.length; onProgress(Math.min(1, n / total)); }
    const a = new Uint8Array(n); let o = 0; for (const c of chunks) { a.set(c, o); o += c.length; } buffer = a.buffer;
  }
  if (cache) (async () => {
    try { for (const k of await cache.keys()) if (k.url.includes(`/__modelo/${file.id}/`) && k.url !== key) await cache.delete(k); await cache.put(key, new Response(buffer.slice(0))); } catch { /* sin sitio */ }
  })();
  return buffer;
}

/** Lo que acompaña a un modelo: su misma carpeta y las subcarpetas de texturas. */
export async function siblingsOf(listing) {
  const map = new Map(), add = (l) => { for (const [name, f] of l.companions) if (!map.has(name)) map.set(name, () => download(f)); };
  add(listing);
  const extra = listing.folders.filter(f => f.id && /tex|map|mat|imag|source|fbm|asset/i.test(f.name)).slice(0, 6);
  await Promise.all(extra.map(async (f) => { try { add(await listFolder(f.id)); } catch { /* sin texturas */ } }));
  return map;
}

/** Archivos soltados desde el ordenador. */
export function localFiles(list) {
  return { id: null, ...sort([...list].map(f => ({ id: null, name: f.name, size: f.size, modified: '', blob: f }))) };
}
