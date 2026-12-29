// La página: lista de modelos, ajustes de luz y lámparas.
import { Notice } from './notice.js';
import * as S from './state.js';
import { mount, onFrame, renderer, moving } from './view/viewer.js';
import * as W from './view/world.js';
import * as nav from './view/nav.js';
import * as lamps from './view/lamps.js';
if (!S.LITE) import('./view/still.js');
import * as drive from './drive.js';
import { extensionOf, FORMATS, CLOSED } from './formats/index.js';
import { sunDirection } from './light/sky.js';
import { initVR } from './xr/session.js';
import { VERSION } from './version.js';

const $ = (id) => document.getElementById(id);
$('version').textContent = `Versión ${VERSION}`;
const el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids); return n; };

// ---------- Abrir ----------
let ticket = 0;
const busy = (text, f) => { S.set({ busy: text ? { text, f: f ?? null } : false }); $('busy').hidden = !text; if (text) { $('busyText').textContent = text; $('busyBar').style.transform = `scaleX(${f ?? 0})`; } };
const fail = (e) => {
  console.error(e); const text = e instanceof Notice ? e.message : 'No se ha podido abrir el archivo. Puede estar dañado o incompleto: vuelve a exportarlo y prueba otra vez.';
  S.set({ error: text }); $('error').hidden = false; $('error').firstElementChild.textContent = text;
};
$('error').lastElementChild.onclick = () => { $('error').hidden = true; };

export async function openModel(entry, listing) {
  const me = ++ticket; $('error').hidden = true; $('library').classList.remove('open');
  try {
    if (entry.closed) throw new Notice(`Los archivos .${entry.ext} de ${CLOSED[entry.ext]} solo los abre su propio programa. Expórtalo desde ahí como .glb, .fbx u .obj y súbelo a la carpeta.`);
    busy('Descargando…', 0);
    const [buffer, siblings] = await Promise.all([drive.download(entry, (f) => { if (me === ticket) busy('Descargando…', f); }), listing ? drive.siblingsOf(listing) : new Map()]);
    if (me !== ticket) return;
    await W.open({ name: entry.name, buffer, siblings }, (text, f) => { if (me === ticket) busy(text, f); });
    S.set({ model: entry.id || entry.name }); document.title = entry.name; $('empty').hidden = true; $('bar').hidden = false;
    if (S.get('presenting')) W.events.dispatchEvent(new Event('arrive')); else nav.frame(false);
    showInspector(innerWidth > 1100);
  } catch (e) { if (me === ticket) fail(e); } finally { if (me === ticket) { busy(); renderList(); } }
}
const again = async (fn, stay) => { const me = ++ticket; try { busy('Preparando la geometría…', 0); await fn((t, f) => busy(t, f)); if (!stay && !S.get('presenting')) nav.frame(false); } catch (e) { fail(e); } finally { if (me === ticket) busy(); } };
export const turn = (axis) => W.model && again((r) => W.turn(axis, r));

// ---------- Lista ----------
let trail = [{ id: drive.rootFolder(), name: 'Inicio' }], listing = null, listError = '';
export const catalog = () => ({ trail, listing, error: listError });
const size = (b) => !b ? '' : b < 1048576 ? `${Math.max(1, Math.round(b / 1024))} KB` : `${(b / 1048576).toFixed(1).replace('.', ',')} MB`;

export async function go(id, name, quiet) {
  const at = trail.findIndex(t => t.id === id); if (at >= 0) trail = trail.slice(0, at + 1); else if (name) trail = [...trail, { id, name }];
  if (!quiet) { listing = null; listError = ''; renderList(); }
  try { const l = await drive.listFolder(id); if (trail.at(-1).id !== id) return; listing = l; listError = ''; } catch (e) { if (trail.at(-1).id !== id || (quiet && listing)) return; listError = e.message; }
  renderList();
}
let drawn = '';
function renderList() {
  const sign = JSON.stringify([trail, listError, S.get('model'), listing && [listing.folders, listing.models.map(m => [m.name, m.size, m.modified])]]); if (sign === drawn) return; drawn = sign;
  $('crumbs').hidden = trail.length < 2;
  $('crumbs').replaceChildren(...trail.flatMap((t, i) => i === trail.length - 1 ? [el('span', { textContent: t.name })] : [el('button', { textContent: t.name, onclick: () => go(t.id) }), '/']));
  const list = $('list');
  if (listError) list.replaceChildren(el('li', { className: 'message' }, el('p', { textContent: listError }), el('button', { textContent: 'Volver a probar', onclick: () => go(trail.at(-1).id) })));
  else if (!listing) list.replaceChildren(el('li', { className: 'message', textContent: 'Leyendo la carpeta de Drive…' }));
  else {
    const here = listing, rows = [
      ...here.folders.map(f => el('li', {}, el('button', { className: 'folder', textContent: f.name, onclick: () => go(f.id, f.name) }))),
      ...here.models.map(m => { const b = el('button', { className: m.closed ? 'closed' : '', onclick: () => openModel(m, here) }, m.name, el('small', { textContent: [FORMATS[m.ext] || CLOSED[m.ext], size(m.size)].filter(Boolean).join(', ') })); if (S.get('model') === (m.id || m.name)) b.setAttribute('aria-current', 'true'); return el('li', {}, b); })];
    list.replaceChildren(...(rows.length ? rows : [el('li', { className: 'message', textContent: 'Esta carpeta no tiene modelos todavía. Súbelos a Drive y aparecerán aquí.' })]));
  }
  W.events.dispatchEvent(new Event('list'));
}
// La carpeta se vuelve a mirar sola: lo que se suba a Drive aparece sin recargar la página.
const refresh = () => { if (!document.hidden && trail.at(-1).id) go(trail.at(-1).id, null, true); };
document.addEventListener('visibilitychange', refresh); setInterval(refresh, 60000);
$('libraryOpen').onclick = () => $('library').classList.add('open'); $('libraryClose').onclick = () => $('library').classList.remove('open');

// ---------- Archivos del ordenador ----------
function openLocal(files) {
  const l = drive.localFiles(files), first = l.models.find(m => !m.closed) || l.models[0];
  if (!first) { const n = files[0]?.name; if (n) fail(new Error(`No reconozco los archivos .${extensionOf(n)}.`)); return; }
  openModel(first, l);
}
$('openLocal').onclick = () => $('file').click(); $('file').onchange = (e) => { openLocal(e.target.files); e.target.value = ''; };
let over = 0; const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
addEventListener('dragenter', (e) => { if (hasFiles(e)) { over++; $('drop').hidden = false; } }); addEventListener('dragleave', (e) => { if (hasFiles(e) && --over <= 0) { over = 0; $('drop').hidden = true; } });
addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
addEventListener('drop', async (e) => {
  if (!hasFiles(e)) return; e.preventDefault(); over = 0; $('drop').hidden = true; const out = [];
  const walk = async (x) => { if (x.isFile) out.push(await new Promise((ok, no) => x.file(ok, no))); else if (x.isDirectory) { const r = x.createReader(); for (;;) { const b = await new Promise((ok, no) => r.readEntries(ok, no)); if (!b.length) break; for (const y of b) await walk(y); } } };
  const items = [...e.dataTransfer.items].map(i => i.webkitGetAsEntry?.()).filter(Boolean), plain = [...e.dataTransfer.files];
  try { for (const i of items) await walk(i); } catch { /* se usan los sueltos */ } openLocal(out.length ? out : plain);
});

// ---------- Ajustes ----------
function showInspector(on) { $('inspector').hidden = !on || !W.model; $('inspectorToggle').setAttribute('aria-expanded', String(on)); }
$('inspectorToggle').onclick = () => showInspector($('inspector').hidden);
const num = (v, d = 2) => v.toFixed(d).replace('.', ',');
export const lengthText = (m) => { const a = m.toArray ? m.toArray() : [m], big = Math.max(...a), [k, u, d] = big >= 1 ? [1, 'm', 2] : big >= 0.01 ? [100, 'cm', 1] : [1000, 'mm', 2]; return a.map(v => num(v * k, d)).join(' × ') + ' ' + u; };
W.events.addEventListener('built', () => {
  const m = W.model; $('modelName').textContent = m.name; $('dims').textContent = lengthText(m.size);
  const u = $('unit'), same = (o) => Math.abs(o.value / m.unit - 1) < 1e-6; u.querySelector('[data-own]')?.remove();
  if (![...u.options].some(same)) { const o = el('option', { value: m.unit, textContent: 'La del archivo' }); o.dataset.own = '1'; u.prepend(o); }
  u.value = [...u.options].find(same).value;
  $('notes').replaceChildren(...[...m.notes, ...(m.unitKnown || m.unit !== m.fileUnit ? [] : ['El archivo no dice en qué unidad está. Si el tamaño no cuadra, cámbiala aquí debajo.'])].map(t => el('p', { textContent: t })));
  $('animRow').hidden = !m.mixer; $('inspectorToggle').hidden = false; renderLamps();
});
$('inspectorToggle').hidden = true;
$('unit').onchange = (e) => { const v = +e.target.value; again((r) => W.setUnit(v, r)); };
for (const b of document.querySelectorAll('[data-turn]')) b.onclick = () => turn(b.dataset.turn);
for (const k of ['clay', 'ground', 'animating']) { $(k).checked = S.get(k); $(k).onchange = (e) => S.set({ [k]: e.target.checked }); S.on(k, (v) => { $(k).checked = v; }); }
const pct = (v) => `${Math.round(v * 100)} %`, format = { north: (v) => `${v}°`, sun: pct, sky: pct, ao: pct, exposure: (v) => (v > 0 ? '+' : '') + num(v, 1) };
for (const k in format) { const i = $(k), out = i.parentElement.querySelector('output'), show = (v) => { i.value = v; out.textContent = format[k](+v); }; show(S.get(k)); i.oninput = () => S.set({ [k]: +i.value }); S.on(k, show); }
$('quality').value = S.get('quality'); $('quality').onchange = (e) => S.set({ quality: e.target.value }); S.on('quality', (v) => { $('quality').value = v; if (W.model) again((r) => W.rebuild(r), true); });

// ---------- Hora: la curva es la altura real del sol a lo largo del día ----------
const X = (h) => h / 24 * 320, Y = (h) => 30 - sunDirection(h, 0).y * 25; let d = ''; for (let h = 0; h <= 24; h += 0.5) d += `${d ? 'L' : 'M'}${X(h).toFixed(1)} ${Y(h).toFixed(1)}`;
$('arc').setAttribute('d', d); $('night').setAttribute('d', 'M0 30H320V56H0Z'); $('horizon').setAttribute('y1', 30); $('horizon').setAttribute('y2', 30);
export const hourText = (h) => `${Math.floor(h)}:${String(Math.round(h % 1 * 60)).padStart(2, '0')}`;
const showHour = (h) => { $('hour').value = h; $('sunDot').setAttribute('cx', X(h)); $('sunDot').setAttribute('cy', Y(h)); $('hourText').textContent = hourText(h); $('day').classList.toggle('dark', sunDirection(h, 0).y < 0); };
showHour(S.get('hour')); S.on('hour', showHour); $('hour').oninput = (e) => S.set({ hour: +e.target.value });
const press = (attr, key) => { const show = () => { for (const b of document.querySelectorAll(`[data-${attr}]`)) b.setAttribute('aria-pressed', String(b.dataset[attr] === S.get(key))); $('bar').classList.toggle('studio', S.get('mode') === 'studio'); }; for (const b of document.querySelectorAll(`[data-${attr}]`)) b.onclick = () => { S.set({ [key]: b.dataset[attr] }); b.blur(); }; S.on(key, show); show(); };
press('mode', 'mode'); press('nav', 'nav'); $('fit').onclick = () => nav.frame();

// ---------- Lámparas ----------
function renderLamps() {
  const open = S.get('lamp');
  $('lamps').replaceChildren(...W.lamps.map((l, i) => {
    const li = el('li', { className: open === i ? 'open' : '' }), name = el('button', { className: 'name', textContent: `Lámpara ${i + 1}`, onclick: () => S.set({ lamp: open === i ? null : i }) }); name.style.setProperty('--c', `#${l.color.getHexString()}`); name.setAttribute('aria-expanded', String(open === i)); li.append(name);
    if (open !== i) return li;
    const slide = (label, min, max, step, value, text, set) => { const o = el('output', { textContent: text(value) }), r = el('input', { type: 'range', min, max, step }); r.value = value; r.oninput = () => { set(+r.value); o.textContent = text(+r.value); lamps.changed(false); name.style.setProperty('--c', `#${l.color.getHexString()}`); lamps.sync(); }; r.onchange = () => W.remember(); return el('label', { className: 'slide' }, label, o, r); };
    li.append(slide('Intensidad', -4, 4, 0.1, Math.log2(l.power / W.lampBase()), (v) => pct(2 ** v), (v) => { l.power = W.lampBase() * 2 ** v; }),
      slide('Temperatura', 1800, 8000, 100, l.kelvin, (v) => `${v} K`, (v) => { l.kelvin = v; W.kelvin(v, l.color); }),
      el('button', { className: 'remove', textContent: 'Quitar la lámpara', onclick: () => lamps.remove(i) }));
    return li;
  }));
  $('addLamp').disabled = W.lamps.length >= 12;
}
S.on(['lamp', 'lamps'], renderLamps);
$('addLamp').onclick = () => S.set({ placing: !S.get('placing'), roofing: false });

// ---------- Techos ----------
const renderRoofs = () => $('roofs').replaceChildren(...W.model.roofs.map((r, i) => el('li', {}, `Techo ${i + 1}`, el('button', { className: 'remove', textContent: 'Quitar', onclick: () => again((f) => W.removeRoof(i, f), true) }))));
W.events.addEventListener('built', renderRoofs);
$('addRoof').onclick = () => S.set({ roofing: !S.get('roofing'), placing: false });
let pressed = null; renderer.domElement.addEventListener('pointerdown', (e) => { pressed = [e.clientX, e.clientY]; });
renderer.domElement.addEventListener('pointerup', (e) => {
  if (!S.get('roofing') || !W.model || e.button || !pressed || Math.hypot(e.clientX - pressed[0], e.clientY - pressed[1]) > 5) return;
  const r = nav.aim(e).clone(); S.set({ roofing: false }); $('error').hidden = true; again((f) => W.addRoof(r.origin, r.direction, f), true);
});
S.on(['placing', 'roofing'], () => { const on = S.get('placing') || S.get('roofing'); $('addLamp').setAttribute('aria-pressed', String(S.get('placing'))); $('addRoof').setAttribute('aria-pressed', String(S.get('roofing'))); renderer.domElement.style.cursor = on ? 'crosshair' : ''; if (on && innerWidth <= 860) showInspector(false); if (document.pointerLockElement) document.exitPointerLock(); });

const touch = matchMedia('(pointer: coarse)').matches;
const hint = () => { $('hint').textContent = S.get('placing') ? 'Haz clic donde quieras la lámpara. Esc para cancelar.' : S.get('roofing') ? 'Haz clic dentro de la habitación o del hueco que quieras cerrar. Esc para cancelar.' : S.get('nav') === 'walk' ? (touch ? 'Un dedo para mirar, dos para andar. Toca dos veces para ir a un punto.' : 'Clic para mirar, WASD para andar, Mayús para ir más rápido. E y Q suben y bajan. Doble clic para ir a un punto.') : ''; };
S.on(['placing', 'roofing', 'nav'], hint); let bar = -1;
// Con el ratón quieto, la luz se lleva toda la gráfica; en cuanto se toca algo, cede el sitio.
let touched = 0; for (const e of ['pointermove', 'pointerdown', 'wheel', 'keydown']) addEventListener(e, () => { touched = performance.now(); }, { capture: true, passive: true });
onFrame((dt, xr) => {
  const p = W.baker.progress; if (Math.abs(p - bar) > 0.004) { bar = p; $('progress').style.transform = `scaleX(${p})`; $('progress').style.opacity = p >= 1 ? 0 : 1; S.set({ progress: Math.round(p * 100) / 100 }); }
  if (!xr) W.baker.step(moving() || S.get('animating') && W.model?.mixer ? 19 : performance.now() - touched < 600 ? 45 : 60);
});

mount($('view')); initVR($('vr'), { catalog, go, openModel, turn });
W.sky.update({ mode: S.get('mode'), hour: S.get('hour'), north: 0, sun: 1, sky: 1 });   // cielo de fondo mientras no hay modelo
const direct = new URLSearchParams(location.search).get('model');
go(trail[0].id); if (direct) openModel({ id: null, name: decodeURIComponent(direct.split(/[?#]/)[0].split('/').pop()), url: direct, size: 0, ext: extensionOf(direct) });
