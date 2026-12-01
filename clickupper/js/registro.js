// Panel de registro: lo que he ido haciendo en el día. Se rellena arrastrando una tarea o con +.
import { h, fmtMin, toHHMM, hoyISO, addDays, fechaCorta, hexDeColor, GRIS, capital } from './util.js';
import { state, guardar } from './store.js';
import * as m from './model.js';
import { aviso, error, selectorHora, popover, cerrarPopover, buscador, tareaPorId, bordeAncho, limitarAncho } from './ui.js';
import { TIPO_ARRASTRE, alRegistrar } from './board.js';
import { ficha } from './ficha.js';

let fecha = hoyISO();
let redibujar = () => {};
const diasLeidos = new Set();
const ANCHO = { min: 300, max: 720, inicial: 400 };

export function iniciar(alCambiar) {
    redibujar = alCambiar;
    alRegistrar(id => añadirTarea(id));
    const panel = document.getElementById('registro');
    panel.addEventListener('dragover', e => {
        if (!e.dataTransfer.types.includes(TIPO_ARRASTRE)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'copy';
        // Al entrar, se ve el hueco del final, que es donde cae.
        if (!panel.classList.contains('soltar')) { const l = panel.querySelector('.reg-lista'); if (l) l.scrollTop = l.scrollHeight; }
        panel.classList.add('soltar');
    });
    panel.addEventListener('dragleave', e => { if (!panel.contains(e.relatedTarget)) panel.classList.remove('soltar'); });
    panel.addEventListener('drop', e => {
        panel.classList.remove('soltar');
        const id = e.dataTransfer.getData(TIPO_ARRASTRE);
        if (id) { e.preventDefault(); añadirTarea(id); }
    });
}

export function añadirTarea(id) {
    const hallada = m.buscarTarea(id);
    // Una favorita sirve aunque su proyecto no esté en el tablero.
    const datos = hallada ? m.datosTarea(hallada.t, hallada.lista) : state.prefs.favoritas.find(f => f.taskId === id);
    if (!datos) { aviso('Esa tarea ya no está en el tablero.', 'mal'); return; }
    try {
        const e = m.añadirEntrada(fecha, datos);
        aviso(`${e.start} · ${e.taskName}`, 'bien');
        redibujar();
        document.querySelector(`[data-entrada="${CSS.escape(e.id)}"]`)?.scrollIntoView({ block: 'center' });
        return;
    } catch (err) { error(err); }
    redibujar();
}

/** Tarea para una entrada desde el buscador: si no está en el tablero, se piden sus datos a ClickUp. */
async function datosDesdeBuscador(f) {
    const hallada = m.buscarTarea(f.id);
    if (hallada) return m.datosTarea(hallada.t, hallada.lista);
    const r = await tareaPorId(f.id);
    return { taskId: r.id, taskName: r.name, ruta: r.name, listId: r.list?.id || '', listName: r.list?.name || '' };
}

function elegirTarea(ancla, alElegir) {
    popover(ancla, buscador({
        proyectos: false, placeholder: 'Busca una tarea, ID o enlace',
        alElegir: async f => {
            cerrarPopover();
            try { alElegir(await datosDesdeBuscador(f)); } catch (err) { error(err); }
            redibujar();
        },
    }), 'pop-buscador');
}

/** Borrar es solo en la app: nunca toca ClickUp. */
export async function quitar(e) {
    try {
        await m.borrarEntrada(e);
        aviso(e.cuId ? 'Borrada de la app. Sigue imputada en ClickUp, por eso se ve atenuada en Horas.' : 'Entrada borrada');
    } catch (err) { error(err); }
    redibujar();
}

function fila(e, dia) {
    const color = e.taskId ? hexDeColor(e.color) : GRIS;
    const cambiada = m.estaCambiada(e);
    return h('div', { class: `reg-fila ${e.cuId ? 'imputada' : ''}`, style: `--c:${color}`, 'data-entrada': e.id },
        h('div', { class: 'reg-horas' },
            h('button', {
                class: 'reg-hora', title: 'Cambiar la hora de entrada',
                onclick: ev => selectorHora(ev.currentTarget, e.start, v => {
                    try { m.cambiarInicio(e, v); } catch (err) { error(err); }
                    redibujar();
                }),
            }, e.start),
            h('span', { class: 'reg-flecha' }, '↓'),
            h('button', {
                class: 'reg-salida', title: 'Cambiar la hora de salida',
                onclick: ev => selectorHora(ev.currentTarget, toHHMM(m.finDe(e, dia)), v => {
                    try { m.cambiarSalida(e, v); } catch (err) { error(err); }
                    redibujar();
                }),
            }, toHHMM(m.finDe(e, dia))),
        ),
        h('div', { class: 'reg-cuerpo' },
            e.taskId
                ? h('button', { class: 'reg-abrir', title: 'Color, descripción y estado', onclick: ev => popover(ev.currentTarget, ficha({ e }, redibujar)) },
                    h('div', { class: 'reg-proyecto' }, e.listName), h('div', { class: 'reg-tarea', title: e.ruta }, e.ruta || e.taskName))
                : h('button', { class: 'accion aviso', onclick: ev => elegirTarea(ev.currentTarget, d => m.cambiarEntrada(e, d)) }, 'Elegir tarea'),
            h('input', {
                class: 'reg-nota', value: e.nota, placeholder: 'Descripción', spellcheck: 'false',
                oninput: ev => { e.nota = ev.target.value; },
                onchange: ev => {
                    guardar('entradas');
                    const marca = ev.target.closest('.reg-fila').querySelector('.reg-marca');
                    if (marca) { const c = m.estaCambiada(e); marca.classList.toggle('cambiada', c); marca.textContent = c ? '◐' : '●'; }
                },
            }),
        ),
        h('div', { class: 'reg-lado' },
            h('span', { class: 'reg-dur' }, fmtMin(m.duracion(e, dia))),
            e.cuId && h('span', { class: `reg-marca ${cambiada ? 'cambiada' : ''}`, title: cambiada ? 'Cambiada después de imputar: toca volver a imputar' : 'Imputada en ClickUp' }, cambiada ? '◐' : '●'),
            h('button', { class: 'icono', title: 'Borrar', onclick: () => quitar(e) }, '×'),
        ),
    );
}

export function pintar() {
    if (document.activeElement?.classList.contains('reg-nota')) return;
    // Lo imputado fuera también cuenta como ocupado al cambiar horas aquí.
    if (state.user && !state.remotas[fecha] && !diasLeidos.has(fecha)) {
        diasLeidos.add(fecha);
        m.cargarRemotas(fecha, fecha).catch(() => {});
    }
    const dia = m.delDia(fecha);
    const total = dia.reduce((s, e) => s + m.duracion(e, dia), 0);
    const panel = document.getElementById('registro');
    const antes = panel.querySelector('.reg-lista')?.scrollTop || 0;
    panel.style.width = `${limitarAncho(state.prefs.anchoRegistro || ANCHO.inicial, ANCHO)}px`;
    panel.replaceChildren(
        h('header', { class: 'reg-cab' },
            h('button', {
                class: `icono ala-boton ${state.prefs.alaFavoritas ? 'on' : ''}`, 'aria-pressed': String(state.prefs.alaFavoritas),
                title: state.prefs.alaFavoritas ? 'Recoger las favoritas' : 'Desplegar las tareas favoritas',
                onclick: () => { state.prefs.alaFavoritas = !state.prefs.alaFavoritas; guardar('prefs'); redibujar(); },
            }, '★'),
            h('span', { class: 'panel-titulo' }, 'Registro'),
            h('button', { class: 'icono', title: 'Día anterior', onclick: () => { fecha = addDays(fecha, -1); redibujar(); } }, '‹'),
            h('button', { class: 'reg-fecha', title: 'Ir a hoy', onclick: () => { fecha = hoyISO(); redibujar(); } }, fecha === hoyISO() ? `Hoy · ${fechaCorta(fecha)}` : capital(fechaCorta(fecha))),
            h('button', { class: 'icono', title: 'Día siguiente', onclick: () => { fecha = addDays(fecha, 1); redibujar(); } }, '›'),
            h('span', { class: 'hueco' }),
            total > 0 && h('span', { class: 'reg-total' }, fmtMin(total)),
        ),
        h('div', { class: 'reg-lista' },
            dia.length ? dia.map(e => fila(e, dia)) : h('p', { class: 'reg-vacio' }, 'Arrastra aquí una tarea para apuntar que estás con ella.'),
            // Siempre queda sitio para una entrada más: el hueco donde soltar la siguiente tarea.
            h('div', { class: 'reg-hueco', 'aria-hidden': 'true' })),
        h('footer', { class: 'reg-pie' },
            h('button', { class: 'btn', onclick: ev => elegirTarea(ev.currentTarget, d => { try { m.añadirEntrada(fecha, d); } catch (err) { error(err); } }) }, '+ Buscar tarea'),
            h('button', { class: 'btn', onclick: () => { try { m.añadirEntrada(fecha); } catch (err) { error(err); } redibujar(); } }, '+ Sin tarea'),
        ),
        // Ancho: se cambia arrastrando el borde izquierdo.
        bordeAncho(panel, ANCHO, 'anchoRegistro', 'izq'),
    );
    panel.querySelector('.reg-lista').scrollTop = antes;
}

