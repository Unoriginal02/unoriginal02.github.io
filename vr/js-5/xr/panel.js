// El panel de la muñeca izquierda: se mira como un reloj y se pulsa con la otra mano.
import * as THREE from '../lib.js';
import * as S from '../state.js';
import { player, camera } from '../view/viewer.js';
import * as W from '../view/world.js';
import * as lamps from '../view/lamps.js';

const PW = 640, PH = 860, WIDTH = 0.21, ROWS = 6, PAD = 28;
const HOLD = { pos: [0.005, 0.06, -0.06], tilt: -0.95 }, HAND = { pos: [0, 0.015, -0.1], tilt: -1.25 };   // mando · muñeca
const INK = '#12171b', MUTE = '#55616a', PAPER = '#f7f9fa', WELL = '#e6ecef', SUN = '#f2b100';
const FONT = '"Segoe UI", Roboto, system-ui, sans-serif';

const canvas = document.createElement('canvas'); canvas.width = PW; canvas.height = PH; const c = canvas.getContext('2d');
const texture = new THREE.CanvasTexture(canvas); texture.colorSpace = THREE.SRGBColorSpace; texture.anisotropy = 8;
const board = new THREE.Mesh(new THREE.PlaneGeometry(WIDTH, WIDTH * PH / PW), new THREE.MeshBasicMaterial({ map: texture, transparent: true, toneMapped: false, depthTest: false })); board.renderOrder = 60; board.visible = false;
const dot = new THREE.Mesh(new THREE.CircleGeometry(0.003, 16), new THREE.MeshBasicMaterial({ color: 0x12171b, depthTest: false, toneMapped: false, transparent: true })); dot.renderOrder = 61; dot.visible = false; player.add(board, dot);

let act = {}, page = 'models', scroll = 0, items = [], hot = null, sliding = null, dirty = true, anchored = false;
export function init(actions) {
  act = actions; const redraw = () => { dirty = true; };
  S.on(['mode', 'hour', 'north', 'ao', 'exposure', 'clay', 'ground', 'lock', 'placing', 'lamp', 'lamps', 'model', 'busy', 'error', 'elevation', 'presenting'], redraw);
  let shown = ''; S.on('playerScale', () => { const t = status(); if (t !== shown) { shown = t; dirty = true; } }); W.events.addEventListener('list', () => { dirty = true; }); W.events.addEventListener('built', redraw);
}
const num = (v, d = 1) => v.toFixed(d).replace('.', ','), hour = (h) => `${Math.floor(h)}:${String(Math.round(h % 1 * 60)).padStart(2, '0')}`;
function status() { const s = S.get('playerScale'), y = S.get('elevation'), k = s > 1.02 ? `Maqueta 1:${s < 10 ? num(s) : Math.round(s)}` : s < 0.98 ? `Ampliado ${num(1 / s)} veces` : 'Tamaño real'; return k + (Math.abs(y) >= 0.1 ? `, ${y > 0 ? '+' : ''}${num(y)} m` : ''); }

// ---------- Contenido ----------
function layout() {
  const r = [], full = PW - PAD * 2; let y = 182;
  const row = (list, h = 72) => { const g = 10, bw = (full - g * (list.length - 1)) / list.length; list.forEach((b, i) => r.push({ h, w: bw, x: PAD + i * (bw + g), y, ...b })); y += h + 12; };
  const slide = (label, key, min, max, step, text, value, set) => { r.push({ kind: 'slide', id: key, label, min, max, step, text, value: value ?? S.get(key), set: set || ((v) => S.set({ [key]: v })), x: PAD, y, w: full, h: 72 }); y += 80; };
  const title = (label) => { r.push({ kind: 'title', label, x: PAD, y, w: full, h: 34 }); y += 42; };
  [['models', 'Modelos'], ['light', 'Luz'], ['view', 'Vista']].forEach(([id, label], i, l) => { const bw = full / l.length; r.push({ kind: 'tab', id: 'tab-' + id, label, on: page === id, x: PAD + i * bw, y: 104, w: bw, h: 58, run: () => { page = id; } }); });
  if (page === 'models') {
    const { trail, listing, error } = act.catalog(), rows = [];
    if (trail.length > 1) { const up = trail.at(-2); rows.push({ id: 'up', label: `Volver a ${up.name}`, run: () => { scroll = 0; act.go(up.id); } }); }
    for (const f of listing?.folders || []) rows.push({ id: f.id, label: f.name, sub: 'Carpeta', run: () => { scroll = 0; act.go(f.id, f.name); } });
    for (const m of listing?.models || []) rows.push({ id: m.id, label: m.name, on: S.get('model') === m.id, run: () => act.openModel(m, listing) });
    if (error || !listing || !rows.length) r.push({ kind: 'title', label: error || (listing ? 'Esta carpeta no tiene modelos' : 'Leyendo la carpeta de Drive…'), x: PAD, y, w: full, h: 40 });
    scroll = Math.max(0, Math.min(scroll, rows.length - ROWS)); const more = rows.length > ROWS;
    rows.slice(scroll, scroll + ROWS).forEach((o) => { r.push({ kind: 'item', x: PAD, y, w: full, h: 78, ...o }); y += 86; });
    if (more) { y = PH - 100; row([{ id: 'prev', label: 'Anteriores', off: scroll <= 0, run: () => { scroll -= ROWS; } }, { id: 'next', label: 'Siguientes', off: scroll + ROWS >= rows.length, run: () => { scroll += ROWS; } }], 66); }
  } else if (page === 'light') {
    row([{ id: 'sky', label: 'Exterior', on: S.get('mode') === 'sky', run: () => S.set({ mode: 'sky' }) }, { id: 'studio', label: 'Estudio', on: S.get('mode') === 'studio', run: () => S.set({ mode: 'studio' }) }], 62);
    slide('Hora', 'hour', 0, 23.75, 0.25, hour); slide('Orientación', 'north', -180, 180, 5, (v) => v + '°'); slide('Oclusión ambiental', 'ao', 0, 1, 0.05, (v) => Math.round(v * 100) + ' %'); slide('Exposición', 'exposure', -3, 3, 0.1, (v) => (v > 0 ? '+' : '') + num(v));
    const l = W.lamps[S.get('lamp')];
    if (l) {
      slide('Lámpara: intensidad', 'power', -4, 4, 0.1, (v) => Math.round(2 ** v * 100) + ' %', Math.log2(l.power / W.lampBase()), (v) => { l.power = W.lampBase() * 2 ** v; lamps.changed(true); dirty = true; });
      slide('Lámpara: temperatura', 'kelvin', 1800, 8000, 100, (v) => v + ' K', l.kelvin, (v) => { l.kelvin = v; W.kelvin(v, l.color); lamps.sync(); lamps.changed(true); dirty = true; });
    }
    y = PH - 92; row([{ id: 'lamp', label: S.get('placing') ? 'Señala un sitio' : 'Poner lámpara', on: S.get('placing'), off: !W.model || W.lamps.length >= 12, run: () => S.set({ placing: !S.get('placing') }) }, ...(l ? [{ id: 'del', label: 'Quitar', run: () => lamps.remove(S.get('lamp')) }] : [])], 64);
  } else {
    row([{ id: 'home', label: 'Volver al inicio, a tamaño real', off: !W.model, run: act.home }]);
    row([{ id: 'lock', label: 'Mundo fijo', on: S.get('lock'), run: () => S.set({ lock: !S.get('lock') }) }]);
    row([{ id: 'clay', label: 'Arcilla', on: S.get('clay'), run: () => S.set({ clay: !S.get('clay') }) }, { id: 'ground', label: 'Suelo', on: S.get('ground'), run: () => S.set({ ground: !S.get('ground') }) }]);
    title('Girar el modelo 90°'); row(['x', 'y', 'z'].map(a => ({ id: 'r' + a, label: a.toUpperCase(), off: !W.model, run: () => act.turn(a) })));
    y = PH - 100; row([{ id: 'exit', label: 'Salir de VR', run: act.leave }]);
  }
  items = r;
}
const box = (x, y, w, h, q) => { c.beginPath(); c.roundRect(x, y, w, h, q); };
function fit(t, w) { if (c.measureText(t).width <= w) return t; while (t.length > 1 && c.measureText(t + '…').width > w) t = t.slice(0, -1); return t + '…'; }
function wrap(t, x, y, w, lh, max) { const out = ['']; for (const q of t.split(' ')) { if (c.measureText(out.at(-1) + ' ' + q).width > w && out.at(-1)) out.push(q); else out[out.length - 1] += (out.at(-1) ? ' ' : '') + q; } out.slice(0, max).forEach((l, i) => c.fillText(l, x, y + i * lh)); }
function draw() {
  layout(); c.clearRect(0, 0, PW, PH); c.fillStyle = PAPER; box(0, 0, PW, PH, 30); c.fill(); c.textBaseline = 'middle'; c.textAlign = 'left';
  c.fillStyle = INK; c.font = `600 30px ${FONT}`; c.fillText(fit(W.model?.name || 'VR Model Viewer', PW - PAD * 2), PAD, 42); c.fillStyle = MUTE; c.font = `400 24px ${FONT}`;
  const busy = S.get('busy'); c.fillText(fit(busy ? busy.text + (busy.f ? ` ${Math.round(busy.f * 100)} %` : '') : status(), PW - PAD * 2), PAD, 78);
  for (const i of items) {
    const h = hot === i.id && !i.off, my = i.y + i.h / 2; c.globalAlpha = i.off ? 0.4 : 1;
    if (i.kind === 'title') { c.fillStyle = MUTE; c.font = `400 25px ${FONT}`; wrap(i.label, i.x, my, i.w, 34, 6); }
    else if (i.kind === 'tab') { c.fillStyle = i.on ? INK : h ? INK : MUTE; c.font = `600 27px ${FONT}`; c.textAlign = 'center'; c.fillText(i.label, i.x + i.w / 2, my); c.textAlign = 'left'; c.fillStyle = i.on ? INK : WELL; c.fillRect(i.x, i.y + i.h - 4, i.w, i.on ? 4 : 2); }
    else if (i.kind === 'slide') {
      c.fillStyle = INK; c.font = `400 25px ${FONT}`; c.fillText(i.label, i.x, i.y + 18); c.textAlign = 'right'; c.fillStyle = MUTE; c.fillText(i.text(i.value), i.x + i.w, i.y + 18); c.textAlign = 'left';
      const k = (i.value - i.min) / (i.max - i.min), kx = i.x + 14 + k * (i.w - 28); c.fillStyle = '#c3cdd3'; box(i.x, i.y + 50, i.w, 7, 4); c.fill(); c.fillStyle = i.id === 'hour' ? SUN : INK; c.beginPath(); c.arc(kx, i.y + 53.5, h ? 17 : 14, 0, 7); c.fill();
    } else {
      c.fillStyle = i.on ? INK : h ? '#d3dde2' : WELL; box(i.x, i.y, i.w, i.h, 14); c.fill(); c.fillStyle = i.on ? '#fff' : INK; c.font = `500 26px ${FONT}`;
      if (i.kind === 'item') { c.fillText(fit(i.label, i.w - 36), i.x + 18, i.sub ? my - 14 : my); if (i.sub) { c.fillStyle = i.on ? '#b9c4cb' : MUTE; c.font = `400 21px ${FONT}`; c.fillText(i.sub, i.x + 18, my + 17); } }
      else { c.textAlign = 'center'; c.fillText(fit(i.label, i.w - 20), i.x + i.w / 2, my + 1); c.textAlign = 'left'; }
    }
    c.globalAlpha = 1;
  }
  const e = S.get('error'); if (e && !busy) { c.fillStyle = INK; box(PAD - 8, PH - 250, PW - PAD * 2 + 16, 226, 16); c.fill(); c.fillStyle = '#fff'; c.font = `400 24px ${FONT}`; wrap(e, PAD + 14, PH - 218, PW - PAD * 2 - 28, 34, 6); items = [{ id: 'close', x: 0, y: 0, w: PW, h: PH, run: () => S.set({ error: '' }) }]; }
  texture.needsUpdate = true;
}

// ---------- Muñeca y puntero ----------
const m = new THREE.Matrix4(), o = new THREE.Matrix4(), n = new THREE.Vector3(), t = new THREE.Vector3(), q = new THREE.Quaternion(), ray = new THREE.Raycaster();
function hit(origin, dir) { if (!anchored) return null; ray.set(origin, dir); ray.far = 3 * player.scale.x; const was = board.visible; board.visible = true; const h = ray.intersectObject(board, false)[0]; board.visible = was; if (!h) return null; const x = h.uv.x * PW, y = (1 - h.uv.y) * PH; return { x, y, h, item: items.find(i => !i.off && i.kind !== 'title' && x >= i.x && x <= i.x + i.w && y >= i.y - 4 && y <= i.y + i.h + 4) }; }
const slideTo = (i, x) => { const k = Math.max(0, Math.min(1, (x - i.x - 14) / (i.w - 28))), v = Math.round((i.min + k * (i.max - i.min)) / i.step) * i.step; if (v !== i.last) { i.last = v; i.set(+v.toFixed(3)); } };
export function press(origin, dir) { const h = hit(origin, dir); if (!h) return false; const i = h.item; if (!i) return true; if (i.kind === 'slide') { sliding = i; slideTo(i, h.x); } else { i.run(); } dirty = true; return true; }
export function lift() { sliding = null; }
/** Devuelve a qué distancia corta el rayo el panel, o 0. */
export function update(left, rayIn) {
  const anchor = left && (left.isHand ? left.hand.joints?.wrist : left.grip); anchored = !!anchor; if (!anchor) { board.visible = dot.visible = false; return 0; }
  const k = left.isHand ? HAND : HOLD; o.makeRotationX(k.tilt).setPosition(...k.pos); anchor.updateWorldMatrix(true, false);
  m.copy(player.matrixWorld).invert().multiply(anchor.matrixWorld).multiply(o).decompose(board.position, board.quaternion, t); board.updateMatrixWorld();
  n.set(0, 0, 1).applyQuaternion(board.getWorldQuaternion(q)); board.getWorldPosition(t); const facing = camera.getWorldPosition(new THREE.Vector3()).sub(t).normalize().dot(n) > 0.15;
  const h = rayIn && hit(...rayIn); board.visible = facing || !!h || !!sliding; const id = h?.item?.id ?? null; if (id !== hot) { hot = id; dirty = true; }
  if (sliding && h) slideTo(sliding, h.x);
  dot.visible = !!h && board.visible; if (h) { dot.position.copy(player.worldToLocal(h.h.point.clone())); dot.quaternion.copy(board.quaternion); }
  if (dirty) { dirty = false; draw(); } return h ? h.h.distance : 0;
}
