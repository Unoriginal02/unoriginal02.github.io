// Ficha de una entrada (registro y Horas): color, descripción y estado de su tarea en ClickUp.
import { h, capital, COLORES } from './util.js';
import { guardar } from './store.js';
import * as m from './model.js';
import * as api from './api.js';
import { aviso, error } from './ui.js';

/** Tarea y estados posibles: del tablero si está; si no, se piden a ClickUp. */
async function tareaYEstados(taskId, listId) {
    const hallada = m.buscarTarea(taskId);
    if (hallada) return { t: hallada.t, estados: hallada.lista.statuses || [], delTablero: true };
    const t = await api.tarea(taskId);
    const lista = await api.lista(listId || t.list?.id);
    return { t, estados: lista.statuses || [], delTablero: false };
}

function zonaEstado(taskId, listId, redibujar) {
    const caja = h('div', { class: 'ficha-estados' }, h('span', { class: 'dim' }, 'Cargando…'));
    const pintar = async () => {
        try {
            const { t, estados, delTablero } = await tareaYEstados(taskId, listId);
            const ops = [...estados].sort((a, b) => a.orderindex - b.orderindex);
            caja.replaceChildren(...ops.map(s => h('button', {
                class: `ficha-estado ${s.status === t.status?.status ? 'on' : ''}`, style: `--c:${s.color}`,
                onclick: async () => {
                    if (s.status === t.status?.status) return;
                    try {
                        if (delTablero) await m.cambiarEstado(t, s);
                        else { await api.cambiarTarea(t.id, { status: s.status }); t.status = s; }
                        aviso(`Estado: ${capital(s.status)}`, 'bien');
                    } catch (err) { error(err); }
                    pintar();
                    redibujar();
                },
            }, h('i', { class: 'punto' }), capital(s.status))));
        } catch (err) { caja.replaceChildren(h('span', { class: 'dim' }, `No se ha podido leer: ${err.message}`)); }
    };
    pintar();
    return caja;
}

/** Color, descripción y estado. `e` es una entrada del registro (sin tarea, solo descripción: va en gris);
 *  `remota` un bloque imputado fuera (solo estado). */
export function ficha({ e, remota }, redibujar) {
    const taskId = e?.taskId || remota?.taskId;
    const listId = e?.listId || remota?.listId;
    return h('div', { class: 'ficha' },
        e?.taskId && [
            h('label', {}, 'Color'),
            h('div', { class: 'ficha-colores' }, Object.entries(COLORES).map(([nombre, hex]) => h('button', {
                class: `ficha-color ${e.color === nombre ? 'on' : ''}`, style: `--c:${hex}`, title: capital(nombre),
                onclick: ev => {
                    e.color = nombre;
                    guardar('entradas');
                    ev.currentTarget.parentNode.querySelectorAll('.ficha-color').forEach(b => b.classList.toggle('on', b === ev.currentTarget));
                    redibujar();
                },
            }))),
        ],
        e && [
            h('label', {}, 'Descripción'),
            h('textarea', {
                class: 'campo ficha-nota', rows: 2, placeholder: 'Descripción', spellcheck: 'false',
                oninput: ev => { e.nota = ev.target.value; },
                onkeydown: ev => { if (ev.key === 'Enter' && !ev.shiftKey) { ev.preventDefault(); ev.target.blur(); } },
                onchange: () => { guardar('entradas'); redibujar(); },
            }, e.nota || ''),
        ],
        taskId && [h('label', {}, 'Estado en ClickUp'), zonaEstado(taskId, listId, redibujar)],
    );
}
