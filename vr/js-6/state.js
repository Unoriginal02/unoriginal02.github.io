// Lo que el usuario puede tocar. La interfaz de escritorio y el panel de las gafas leen y
// escriben aquí, así que siempre van a la par.
const KEEP = ['mode', 'hour', 'north', 'sun', 'sky', 'ao', 'exposure', 'clay', 'quality', 'ground'];
// Unas gafas o un móvil calculan la luz con menos detalle; se puede subir en Ajustes.
const light = /OculusBrowser|Quest|Pico|Android|iPhone|iPad/i.test(globalThis.navigator?.userAgent || '');
/** Gafas y móviles: luz ligera y materiales sencillos (light/lite.js). Con ?lite se prueba en el ordenador. */
export const LITE = light || /[?&]lite\b/.test(globalThis.location?.search || '');
const state = {
  mode: 'sky',          // 'sky' cielo real · 'studio' plató
  hour: 10.5, north: 0, sun: 1, sky: 1, ao: 0.5, exposure: 0,
  clay: false, ground: true, quality: LITE ? 'low' : 'high',
  nav: 'orbit',         // 'orbit' | 'walk'
  placing: false, roofing: false, lamp: null, lamps: 0, gizmo: false, animating: true,
  presenting: false, lock: false, playerScale: 1, elevation: 0, hz: 0, progress: 1, model: null, busy: false, error: '',
};
try { const s = JSON.parse(localStorage.getItem('vmv') || '{}'); for (const k of KEEP) if (typeof s[k] === typeof state[k]) state[k] = s[k]; } catch { /* sin memoria */ }

const subs = new Map();
export const get = (k) => state[k];
export function on(keys, fn) { for (const k of [].concat(keys)) { if (!subs.has(k)) subs.set(k, new Set()); subs.get(k).add(fn); } }
let timer = 0;
export function set(patch) {
  const changed = Object.keys(patch).filter(k => state[k] !== patch[k]);
  for (const k of changed) state[k] = patch[k];
  const called = new Set();
  for (const k of changed) for (const fn of subs.get(k) || []) if (!called.has(fn)) { called.add(fn); fn(state[k], k); }
  if (changed.some(k => KEEP.includes(k))) { clearTimeout(timer); timer = setTimeout(() => { try { localStorage.setItem('vmv', JSON.stringify(Object.fromEntries(KEEP.map(k => [k, state[k]])))); } catch { /* da igual */ } }, 300); }
}
