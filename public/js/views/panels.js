// Paneles: what each part of the school did over a period, with an Excel download, and the live board.
//   * Service (Enfermería, Trabajo Social…): whoever attends it (only theirs) and the dirección (permission
//     "reports"), with the reasons and never the teachers' notes. At the end of the school year the service
//     downloads its history and closes it, so the names don't carry over to the next year.
//   * Mantenimiento: Mantenimiento, the dirección and the secretaría.
//   * Conference room: Secretaría and the dirección (permission "calendar").
//   * En vivo: the dirección and Secretaría (permission "live"), with each turn's reason; it refreshes by itself.
//     A grade or group can be chosen, it can ring when a student doesn't arrive, it shows who is out of their room,
//     each service's peak hours, and a big screen for a TV. Each turn opens with everything about it, also the
//     teacher's note.
import {
  bookingsBetween,
  dayTurns,
  closeServiceYear,
  downloadXlsx,
  getLiveTurn,
  turnEvents,
  listClosures,
  liveBoard,
  liveHours,
  liveTurns,
  maintenanceBetween,
  servicesOverview,
  serviceTurns,
  serviceDataPeople,
  requestServiceData,
  answerServiceData,
  endServiceData,
} from '../backend.js';
import {
  $,
  WEEKDAYS,
  addDays,
  busy,
  can,
  dialog,
  fmtDate,
  fmtDateTime,
  fmtLongDate,
  fmtTime,
  html,
  isoWeekday,
  schoolCalendar,
  schoolYearStart,
  timeAgo,
  toast,
  todayStr,
} from '../lib.js';
import { icon } from '../icons.js';
import { ringOnce, soundReady } from '../alarm.js';
import { appIcon } from '../branding.js';
import { go, state } from '../store.js';
import { xDate, xDateTime } from '../xlsx.js';
import { empty } from './common.js';
import { KINDS, URGENCY } from './maintenance.js';
import { fact, keepFresh } from './students.js';
import {
  OUTCOMES,
  reasonText,
  SEVERITY,
  STAFF_STATUS,
  absentNow,
  SUPPORT_OUTCOMES,
  TIMED,
  countdown,
  isLate,
  changesSection,
  cancelReasonText,
  closedText,
  outcomeLabel,
  placeText,
  statusTag,
  tickCountdowns,
  tripBar,
} from './turns.js';

// ---- Shared ----------------------------------------------------------------------------------

const minutesBetween = (a, b) => (a && b ? (new Date(b) - new Date(a)) / 60000 : null);
const average = (list) => {
  const xs = list.filter((x) => x !== null && x >= 0);
  return xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : null;
};
const round1 = (n) => Math.round(n * 10) / 10;
const toMin = (t) => {
  const [h, m] = String(t).split(':').map(Number);
  return h * 60 + m;
};
const plain = (s) => String(s).replace(/ /g, ' ');
/** The local time of a timestamp, for Excel ("1:05 p. m."). */
export const clock = (iso) => (iso ? plain(fmtTime(new Date(iso))) : '');
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
export const slug = (s) =>
  s.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');

/** "45 min", "1 h 20 min"; "—" when there is nothing to measure. */
export function fmtMinutes(m) {
  if (m === null || m === undefined) return '—';
  const n = Math.round(m);
  if (n < 60) return `${n} min`;
  return `${Math.floor(n / 60)} h${n % 60 ? ` ${n % 60} min` : ''}`;
}

/** [{ label, value }] counting by key, biggest first. */
export function countBy(list, keyOf) {
  const counts = new Map();
  for (const x of list) {
    const key = keyOf(x);
    if (key === null || key === undefined || key === '') continue;
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  return [...counts]
    .map(([label, value]) => ({ label, value }))
    .sort((a, b) => b.value - a.value || String(a.label).localeCompare(String(b.label), 'es'));
}

/** The school days of the week, with a value each (zero included, so the pattern shows). */
export function byWeekday(list, dayOf, valueOf = () => 1) {
  const days = schoolCalendar(state.me.school).school_days;
  const sums = new Map(days.map((d) => [d, 0]));
  for (const x of list) {
    const d = isoWeekday(dayOf(x));
    if (sums.has(d)) sums.set(d, sums.get(d) + valueOf(x));
  }
  return WEEKDAYS.filter((w) => sums.has(w.n)).map((w) => ({ label: cap(w.name), value: sums.get(w.n) }));
}

export const localDay = (iso) => todayStr(new Date(iso));
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

function presets(today) {
  const thisMonth = `${today.slice(0, 8)}01`;
  const lastMonthEnd = addDays(thisMonth, -1);
  const year = schoolYearStart(today);
  return {
    today: { label: 'Hoy', from: today, to: today },
    week: { label: 'Esta semana', from: addDays(today, 1 - isoWeekday(today)), to: today },
    month: { label: 'Este mes', from: thisMonth, to: today },
    last: { label: 'Mes pasado', from: `${lastMonthEnd.slice(0, 8)}01`, to: lastMonthEnd },
    year: { label: 'Año escolar', from: year, to: today },
    prev: { label: 'Año escolar pasado', from: schoolYearStart(addDays(year, -1)), to: addDays(year, -1) },
  };
}

/** The period picker of every panel; returns a function that gives the current period. */
export function rangePicker(slot, initial, onChange) {
  const list = presets(todayStr());
  // A preset's key, or a period of its own ({ from, to }, e.g. the day a notice opens).
  let range = typeof initial === 'string' ? { ...list[initial] } : { ...initial };
  slot.innerHTML = String(html`<section class="card stack">
    <div class="quick">${Object.entries(list).map(
      ([key, p]) => html`<button type="button" class="chip-btn ${key === initial ? 'active' : ''}" data-preset="${key}">${p.label}</button>`,
    )}</div>
    <div class="grid2">
      <label class="field"><span>Desde</span><input type="date" data-from value="${range.from}"></label>
      <label class="field"><span>Hasta</span><input type="date" data-to value="${range.to}"></label>
    </div>
  </section>`);
  const fromInput = $('[data-from]', slot);
  const toInput = $('[data-to]', slot);
  for (const btn of slot.querySelectorAll('[data-preset]')) {
    btn.addEventListener('click', () => {
      range = { ...list[btn.dataset.preset] };
      fromInput.value = range.from;
      toInput.value = range.to;
      for (const b of slot.querySelectorAll('[data-preset]')) b.classList.toggle('active', b === btn);
      onChange();
    });
  }
  for (const input of [fromInput, toInput]) {
    input.addEventListener('change', () => {
      if (!fromInput.value || !toInput.value) return;
      if (fromInput.value > toInput.value) {
        toast('La fecha inicial debe ser antes de la final.', 'error');
        return;
      }
      range = { from: fromInput.value, to: toInput.value };
      for (const b of slot.querySelectorAll('[data-preset]')) b.classList.remove('active');
      onChange();
    });
  }
  return () => range;
}

export const tile = (value, label, cls = '') => html`<div class="stat ${cls}"><strong>${value}</strong><span>${label}</span></div>`;

/** The rows of a bar chart, one hue; the value is written next to each bar. */
function barRows(rows, format = (v) => v) {
  const max = Math.max(...rows.map((r) => r.value));
  return html`<div class="bars">${rows.map(
    (r) => html`<div class="bar-row"><span>${r.label}${r.sub ? html`<small>${r.sub}</small>` : ''}</span>
      <span class="bar"><i data-w="${(r.value / max) * 100}"></i></span><b>${format(r.value)}</b></div>`,
  )}</div>`;
}

/** A ranked list of bars. */
export function bars(title, iconName, rows, { format = (v) => v, note = '' } = {}) {
  if (!rows.length || rows.every((r) => !r.value)) return '';
  return html`<section class="card stack">
    <h2 class="card-title">${icon(iconName)} ${title}</h2>
    ${barRows(rows, format)}
    ${note ? html`<p class="hint">${note}</p>` : ''}
  </section>`;
}

/** How many turns were asked at each hour of the day. */
export function countByHour(turns) {
  const counts = new Map();
  for (const t of turns) {
    const h = new Date(t.created_at).getHours();
    counts.set(h, (counts.get(h) || 0) + 1);
  }
  return counts;
}

/** One row per hour of the school day (and any hour outside it that has something): "8:00 a. m.". */
export function hourRows(counts) {
  const cal = schoolCalendar(state.me.school);
  const first = Math.floor(toMin(cal.day_start) / 60);
  const last = Math.floor((toMin(cal.day_end) - 1) / 60);
  const from = Math.min(first, ...counts.keys());
  const to = Math.max(last, ...counts.keys());
  const out = [];
  for (let h = from; h <= to; h++) out.push({ label: plain(fmtTime(`${h}:00`)), value: counts.get(h) || 0 });
  return out;
}

export function sizeBars(root) {
  for (const bar of root.querySelectorAll('.bar i')) {
    const w = Number(bar.dataset.w);
    bar.style.width = `${w ? Math.max(3, w) : 0}%`;
  }
}

const loading = () => html`<div class="loading"><span class="spinner"></span></div>`;

/** Shows a panel's body, or the error, in its slot. */
async function fill(slot, isCurrent, build) {
  slot.innerHTML = String(loading());
  try {
    const content = await build();
    if (!isCurrent()) return;
    slot.innerHTML = String(content);
    sizeBars(slot);
  } catch (err) {
    if (isCurrent()) slot.innerHTML = String(html`<p class="status-note danger">${err.message}</p>`);
  }
}

// ---- Service ---------------------------------------------------------------------------------

/**
 * «Buscar»: for whoever attends services, a search of their own turns (by student) or tickets (by number, problem,
 * person or any word), one box per service. It opens the search with what was typed.
 */
export function serviceSearchCard(services) {
  const mine = services.filter((s) => s.serves && s.active !== false);
  if (!mine.length) return '';
  return html`<section class="card stack" data-service-search>
    <h2 class="card-title">${icon('search')} Buscar en tu servicio</h2>
    ${mine.map((s) => html`<form class="search-row" data-search-service="${s.id}" data-mode="${s.mode}">
      <label class="field"><span>${s.mode === 'support' ? `Tickets de ${s.name}` : `Turnos de ${s.name}`}</span>
        <input type="search" name="q" autocomplete="off" spellcheck="false"
          placeholder="${s.mode === 'support' ? 'Número, problema o persona' : 'Nombre del estudiante'}"></label>
      <button class="btn btn-primary" type="submit" aria-label="Buscar">${icon('search', 18)}</button>
    </form>`)}
    <p class="hint">Busca en todo el año escolar. Ahí mismo puedes cambiar las fechas y los filtros.</p>
  </section>`;
}

export function bindServiceSearch(el) {
  for (const form of el.querySelectorAll('[data-search-service]')) {
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const q = form.q.value.trim();
      const id = form.dataset.searchService;
      const base = form.dataset.mode === 'support' ? `/turns/tickets/${id}` : `/turns/panel/${id}/students`;
      go(q ? `${base}?q=${encodeURIComponent(q)}` : base);
    });
  }
}

export async function servicePanelView(ctx) {
  const { el, params, isCurrent, setTitle } = ctx;
  const id = Number(params[0]);
  const service = (await servicesOverview()).find((s) => s.id === id);
  if (!service) throw new Error('No se encontró el servicio.');
  if (!service.serves && !can(state.me.user, 'reports')) throw new Error('Solo quien atiende este servicio y la dirección ven su panel.');
  setTitle(`Panel de ${service.name}`);
  // «Decide quien atiende» counts like Enfermería; each turn's own time comes from the way it went.
  const visit = ['visit', 'either'].includes(service.mode);
  // Soporte IT and other help for the staff: no students; who asked, where, and what was done.
  const support = service.mode === 'support';
  const today = todayStr();
  let all = [];
  let rows = [];
  let downloaded = false;
  // From «📊 Tu día en …»: that day.
  const day = /^\d{4}-\d{2}-\d{2}$/.test(ctx.query?.get('day') || '') ? ctx.query.get('day') : null;
  const people = await serviceDataPeople(id).catch(() => ({ all: true, colleagues: [] }));
  const filters = { from: '', to: '', grade: '', who: '' };
  const groups = schoolCalendar(state.me.school).groups;

  el.innerHTML = String(html`<div class="stack">
    ${service.serves ? serviceSearchCard([service]) : ''}
    <div data-range></div>
    <section class="card stack panel-filters" data-filters>
      <div class="grid2">
        <label class="field"><span>Desde la hora <em class="optional">opcional</em></span><input type="time" data-hour-from></label>
        <label class="field"><span>Hasta la hora <em class="optional">opcional</em></span><input type="time" data-hour-to></label>
      </div>
      ${support || !groups.length ? '' : html`<label class="field"><span>Grado o grupo</span><select data-grade>
        <option value="">Todos</option>${gradeOptions(groups)}
      </select></label>`}
      <label class="field" data-who-field hidden><span>Quién atendió</span><select data-who></select></label>
      <p class="hint" data-filter-sum hidden></p>
    </section>
    ${support ? '' : html`<a class="btn btn-secondary btn-block" href="#/turns/panel/${id}/students">${icon('search', 18)} Buscar estudiantes atendidos</a>`}
    ${service.medication ? html`<a class="btn btn-secondary btn-block" href="#/medication/${id}">${icon('pill', 18)} Medicamentos diarios</a>` : ''}
    <div class="stack" data-body></div>
    <div data-people></div>
    <p class="hint">${people.all
      ? `Ves todos los turnos de ${service.name}. Ni el panel ni el Excel incluyen las notas de los maestros, salvo lo que escriben como motivo cuando eligen «Otro».`
      : `Ves los turnos que atendiste tú${people.colleagues.some((c) => c.mine?.status === 'approved') ? ' y los de quien te dio permiso' : ''}. Ni el panel ni el Excel incluyen las notas de los maestros, salvo lo que escriben como motivo cuando eligen «Otro».`}</p>
  </div>`);
  const body = $('[data-body]', el);
  bindServiceSearch(el);
  const range = rangePicker($('[data-range]', el), day ? { from: day, to: day } : 'month', () => load());

  /** The period's turns, with the hours, the grade or group and who attended chosen here. */
  // The school's clock (Puerto Rico), like the rest of the panel, whatever the device's time zone.
  const minutesOfDay = (iso) => {
    const [h, m] = new Date(iso).toLocaleTimeString('en-GB', { timeZone: 'America/Puerto_Rico', hour: '2-digit', minute: '2-digit', hour12: false }).split(':');
    return (Number(h) % 24) * 60 + Number(m);
  };
  const hhmm = (v) => (v ? Number(v.slice(0, 2)) * 60 + Number(v.slice(3, 5)) : null);
  const applyFilters = () => {
    const a = hhmm(filters.from);
    const b = hhmm(filters.to);
    rows = all.filter((t) => {
      const m = minutesOfDay(t.created_at);
      if (a !== null && m < a) return false;
      if (b !== null && m > b) return false;
      if (filters.grade && !inFilter(filters.grade, t.group_name)) return false;
      if (filters.who && (t.handled_by || '') !== filters.who) return false;
      return true;
    });
    const sum = $('[data-filter-sum]', el);
    const on = filters.from || filters.to || filters.grade || filters.who;
    sum.hidden = !on;
    if (on) {
      const done = rows.filter((t) => t.status !== 'cancelled');
      const students = new Set(done.map((t) => t.student_key)).size;
      sum.textContent = [
        filters.from || filters.to ? `${filters.from ? `De ${fmtTime(filters.from)}` : 'Hasta'}${filters.from && filters.to ? ' a ' : ' '}${filters.to ? fmtTime(filters.to) : ''}`.trim() : null,
        filters.grade ? filterLabel(filters.grade) : null,
        filters.who ? all.find((t) => t.handled_by === filters.who)?.handled_by_name : null,
      ].filter(Boolean).join(' · ') + `: ${support ? plural(done.length, 'pedido', 'pedidos') : `${plural(students, 'estudiante atendido', 'estudiantes atendidos')} (${plural(done.length, 'turno', 'turnos')})`}.`;
    }
  };
  const fillWho = () => {
    const names = new Map(all.filter((t) => t.handled_by).map((t) => [t.handled_by, t.handled_by_name]));
    $('[data-who-field]', el).hidden = names.size < 2;
    const select = $('[data-who]', el);
    if (!names.has(filters.who)) filters.who = '';
    select.innerHTML = String(html`<option value="">Todos</option>${[...names].sort((x, y) => x[1].localeCompare(y[1], 'es'))
      .map(([uid, name]) => html`<option value="${uid}" ${uid === filters.who ? 'selected' : ''}>${uid === state.me.user.id ? `${name} (yo)` : name}</option>`)}`);
  };
  const refilter = () => {
    applyFilters();
    downloaded = false;
    body.innerHTML = String(render());
    sizeBars(body);
    bind();
  };
  $('[data-hour-from]', el).addEventListener('change', (e) => { filters.from = e.target.value; refilter(); });
  $('[data-hour-to]', el).addEventListener('change', (e) => { filters.to = e.target.value; refilter(); });
  $('[data-grade]', el)?.addEventListener('change', (e) => { filters.grade = e.target.value; refilter(); });
  $('[data-who]', el).addEventListener('change', (e) => { filters.who = e.target.value; refilter(); });

  const walkIn = (t) => visit && !t.called_at && !t.sent_at && !!t.arrived_at;
  const waitOf = (t) => (walkIn(t) ? null : minutesBetween(t.created_at, t.called_at || t.on_the_way_at || t.arrived_at));
  const careOf = (t) => (visit && !t.on_the_way_at ? minutesBetween(t.arrived_at, t.returning_at || t.closed_at) : minutesBetween(t.on_the_way_at, t.closed_at));
  const resultOf = (t) =>
    t.status === 'cancelled' ? closedText(t) : (support && SUPPORT_OUTCOMES[t.outcome]) || OUTCOMES[t.outcome] || 'En curso';
  const totalOf = (t) => minutesBetween(t.created_at, t.closed_at);
  const whole = (m) => (m === null ? null : Math.round(m));
  const isOpen = (t) => t.status !== 'done' && t.status !== 'cancelled';

  /** Soporte IT: a summary, every request (who, where, what, what was done, times) and by reason, room and person. */
  function exportSupportExcel() {
    const r = range();
    const turns = rows.filter((t) => t.status !== 'cancelled');
    const count = (pred) => turns.filter(pred).length;
    const byRoom = new Map();
    for (const t of turns) {
      const x = byRoom.get(t.room || '—') || { count: 0, reasons: new Set() };
      x.count++;
      if (t.reason) x.reasons.add(reasonText(t));
      byRoom.set(t.room || '—', x);
    }
    const byPerson = new Map();
    for (const t of turns) {
      const x = byPerson.get(t.created_by_name) || { count: 0, last: null };
      x.count++;
      if (!x.last || t.created_at > x.last) x.last = t.created_at;
      byPerson.set(t.created_by_name, x);
    }
    const avg = (f) => whole(average(turns.map(f)));
    return downloadXlsx(`${slug(service.name)}_${r.from}_${r.to}.xlsx`, [
      {
        name: 'Resumen',
        columns: [{ header: 'Dato', width: 34 }, { header: 'Valor', width: 14 }],
        rows: [
          ['Desde', xDate(r.from)], ['Hasta', xDate(r.to)],
          ['Pedidos', turns.length],
          ['Resueltos', count((t) => t.outcome === 'attended')],
          ['Necesitan seguimiento', count((t) => t.outcome === 'referred')],
          ['Abiertos', count(isOpen)],
          ['Cancelados', rows.length - turns.length],
          ['Urgentes', count((t) => t.severity === 4)],
          ['Personas que pidieron ayuda', byPerson.size],
          ['Espera promedio (min)', avg(waitOf)],
          ['Atención promedio (min)', avg(careOf)],
          ['Tiempo total promedio (min)', avg(totalOf)],
        ],
      },
      {
        name: 'Pedidos',
        columns: [
          { header: 'Fecha', width: 11 }, { header: 'Hora', width: 11 }, { header: 'Pidió', width: 24 },
          { header: 'Dónde', width: 14 }, { header: 'Motivo', width: 22 }, { header: 'Gravedad', width: 10 },
          { header: 'Resultado', width: 24 }, { header: 'Por qué se canceló', width: 30, wrap: true },
          { header: 'Qué se hizo', width: 40, wrap: true }, { header: 'Espera (min)', width: 12 },
          { header: 'Atención (min)', width: 13 }, { header: 'Total (min)', width: 11 }, { header: 'Atendió', width: 22 },
        ],
        rows: rows.map((t) => [
          xDate(localDay(t.created_at)), clock(t.created_at), t.created_by_name, t.room, reasonText(t), SEVERITY[t.severity]?.label,
          resultOf(t), cancelReasonText(t), t.resolution, whole(waitOf(t)), whole(careOf(t)), whole(totalOf(t)), t.handled_by_name,
        ]),
      },
      {
        name: 'Por motivo',
        columns: [{ header: 'Motivo', width: 28 }, { header: 'Pedidos', width: 9 }, { header: 'Resueltos', width: 10 }, { header: 'Seguimiento', width: 12 }],
        rows: countBy(turns, (t) => t.reason || 'Sin motivo').map((x) => [
          x.label, x.value,
          turns.filter((t) => (t.reason || 'Sin motivo') === x.label && t.outcome === 'attended').length,
          turns.filter((t) => (t.reason || 'Sin motivo') === x.label && t.outcome === 'referred').length,
        ]),
      },
      {
        name: 'Por salón',
        columns: [{ header: 'Dónde', width: 16 }, { header: 'Pedidos', width: 9 }, { header: 'Motivos', width: 40, wrap: true }],
        rows: [...byRoom].sort((a, b) => b[1].count - a[1].count || a[0].localeCompare(b[0], 'es'))
          .map(([room, x]) => [room, x.count, [...x.reasons].join(', ')]),
      },
      {
        name: 'Por persona',
        columns: [{ header: 'Persona', width: 26 }, { header: 'Pedidos', width: 9 }, { header: 'Último pedido', width: 13 }],
        rows: [...byPerson].sort((a, b) => b[1].count - a[1].count || a[0].localeCompare(b[0], 'es'))
          .map(([name, x]) => [name, x.count, xDate(localDay(x.last))]),
      },
    ]);
  }

  function exportExcel() {
    if (support) return exportSupportExcel();
    const r = range();
    const turns = rows.filter((t) => t.status !== 'cancelled');
    const byStudent = new Map();
    for (const t of turns) {
      const s = byStudent.get(t.student_key) || { name: t.student_name, group: t.group_name, visits: 0, last: null, reasons: new Set() };
      s.visits++;
      s.group = t.group_name;
      if (!s.last || t.created_at > s.last) s.last = t.created_at;
      if (t.reason) s.reasons.add(reasonText(t));
      byStudent.set(t.student_key, s);
    }
    return downloadXlsx(`${slug(service.name)}_${r.from}_${r.to}.xlsx`, [
      {
        name: 'Visitas',
        columns: [
          { header: 'Fecha', width: 11 }, { header: 'Hora', width: 11 }, { header: 'Estudiante', width: 26 },
          { header: 'Grupo', width: 8 }, { header: 'Motivo', width: 30, wrap: true }, { header: 'Gravedad', width: 10 },
          { header: 'Resultado', width: 24 }, { header: 'Por qué se canceló', width: 30, wrap: true },
          { header: 'Espera (min)', width: 12 }, { header: 'Atención (min)', width: 13 },
          { header: 'Llegó tarde', width: 11 }, { header: 'Sin turno', width: 10 }, { header: 'Pidió', width: 22 },
          { header: 'Atendió', width: 22 },
        ],
        rows: rows.map((t) => {
          const wait = waitOf(t);
          const care = careOf(t);
          return [
            xDate(localDay(t.created_at)), clock(t.created_at), t.student_name, t.group_name, reasonText(t),
            SEVERITY[t.severity]?.label, resultOf(t), cancelReasonText(t), wait === null ? null : Math.round(wait), care === null ? null : Math.round(care),
            t.late_at ? 'Sí' : 'No', walkIn(t) ? 'Sí' : 'No', t.created_by_name, t.handled_by_name,
          ];
        }),
      },
      {
        name: 'Por estudiante',
        columns: [
          { header: 'Estudiante', width: 26 }, { header: 'Grupo', width: 8 }, { header: 'Visitas', width: 8 },
          { header: 'Última visita', width: 13 }, { header: 'Motivos', width: 40, wrap: true },
        ],
        rows: [...byStudent.values()]
          .sort((a, b) => b.visits - a.visits || a.name.localeCompare(b.name, 'es'))
          .map((s) => [s.name, s.group, s.visits, xDate(localDay(s.last)), [...s.reasons].join(', ')]),
      },
      {
        name: 'Por motivo',
        columns: [{ header: 'Motivo', width: 28 }, { header: 'Visitas', width: 8 }],
        rows: countBy(turns, (t) => t.reason || 'Sin motivo').map((x) => [x.label, x.value]),
      },
    ]);
  }

  function render() {
    const r = range();
    const turns = rows.filter((t) => t.status !== 'cancelled');
    const closable = rows.filter((t) => t.status === 'done' || t.status === 'cancelled').length;
    if (!rows.length) {
      return html`<div class="card">${empty('chart', support ? 'Sin pedidos en este período' : 'Sin turnos en este período', 'Elige otras fechas.')}</div>`;
    }
    const students = new Set(turns.map((t) => t.student_key)).size;
    const count = (pred) => turns.filter(pred).length;
    const closeCard = service.serves && r.to < today && closable
      ? html`<section class="card stack" data-close-card>
          <h2 class="card-title">${icon('archive')} Cerrar este período</h2>
          <p class="muted">Al terminar el año escolar, descarga el Excel y después borra de la app los ${support ? 'pedidos terminados' : 'turnos terminados'} de este
            período, para que el historial con nombres no pase al año siguiente. Los que siguen abiertos se quedan.</p>
          <button type="button" class="btn btn-ghost-danger btn-block" data-close ${downloaded ? '' : 'disabled'}>${icon('trash', 18)} ${closable === 1 ? `Borrar este ${support ? 'pedido' : 'turno'}` : `Borrar estos ${closable} ${support ? 'pedidos' : 'turnos'}`}</button>
          ${downloaded ? '' : html`<p class="hint">Primero descarga el Excel de este período.</p>`}
        </section>`
      : '';
    const hours = hourRows(countByHour(turns));
    if (support) {
      const referred = count((t) => t.outcome === 'referred');
      return html`
        <div class="stats">
          ${tile(turns.length, 'Pedidos')}
          ${tile(new Set(turns.map((t) => t.created_by_name)).size, 'Personas')}
          ${tile(fmtMinutes(average(turns.map(waitOf))), 'Espera promedio')}
          ${tile(fmtMinutes(average(turns.map(careOf))), 'Atención promedio')}
        </div>
        <div class="stats">
          ${tile(count((t) => t.outcome === 'attended'), 'Resueltos')}
          ${tile(referred, 'Necesitan seguimiento', referred ? 'stat-warn' : '')}
          ${tile(count(isOpen), 'Abiertos')}
          ${tile(rows.length - turns.length, 'Cancelados')}
        </div>
        <section class="card stack">
          <h2 class="card-title">${icon('download')} Descargar</h2>
          <p class="muted">Un Excel con el resumen del período, cada pedido (fecha, hora, quién lo pidió, dónde, motivo, gravedad,
            resultado, qué se hizo y tiempos) y los pedidos por motivo, por salón y por persona.</p>
          <button type="button" class="btn btn-secondary btn-block" data-export>${icon('download', 18)} Descargar (Excel o PDF)</button>
        </section>
        ${bars('Motivos', 'list', countBy(turns, (t) => t.reason || 'Sin motivo'))}
        ${bars('Resultado', 'check', countBy(rows, resultOf))}
        ${bars('Salones con más pedidos', 'school', countBy(turns, (t) => t.room).slice(0, 10))}
        ${bars('Quién pide más', 'users', countBy(turns, (t) => t.created_by_name).slice(0, 10))}
        ${bars('Por día de la semana', 'calendar', byWeekday(turns, (t) => localDay(t.created_at)))}
        ${bars('Por hora', 'clock', hours, { note: 'Hora en que se pidió la ayuda.' })}
        ${bars('Gravedad', 'alert', [1, 2, 3, 4].map((n) => ({ label: SEVERITY[n].label, value: count((t) => t.severity === n) })))}
        ${closeCard}`;
    }
    const topStudents = (() => {
      const m = new Map();
      for (const t of turns) {
        const s = m.get(t.student_key) || { label: t.student_name, sub: t.group_name, value: 0 };
        s.value++;
        m.set(t.student_key, s);
      }
      return [...m.values()].sort((a, b) => b.value - a.value || a.label.localeCompare(b.label, 'es')).slice(0, 10);
    })();
    return html`
      <div class="stats">
        ${tile(turns.length, 'Turnos')}
        ${tile(students, 'Estudiantes')}
        ${tile(fmtMinutes(average(turns.map(waitOf))), 'Espera promedio')}
        ${tile(fmtMinutes(average(turns.map(careOf))), visit ? 'Atención promedio' : 'Duración promedio')}
      </div>
      <div class="stats">
        ${visit ? tile(count((t) => t.outcome === 'picked_up'), 'Los recogieron') : tile(count((t) => t.outcome === 'attended'), 'Atendidos')}
        ${tile(count((t) => t.outcome === 'referred'), 'Referidos')}
        ${visit ? tile(count((t) => !!t.late_at), 'Llegaron tarde', count((t) => !!t.late_at) ? 'stat-warn' : '') : ''}
        ${visit ? tile(count(walkIn), 'Sin turno') : tile(rows.length - turns.length, 'Cancelados')}
      </div>
      <section class="card stack">
        <h2 class="card-title">${icon('download')} Descargar</h2>
        <p class="muted">Un Excel con cada turno (fecha, hora, estudiante, grupo, motivo, gravedad, resultado y tiempos), las visitas por estudiante y por motivo.</p>
        <button type="button" class="btn btn-secondary btn-block" data-export>${icon('download', 18)} Descargar (Excel o PDF)</button>
      </section>
      ${bars('Motivos', 'list', countBy(turns, (t) => t.reason || 'Sin motivo'))}
      ${bars('Resultado', 'check', countBy(rows, resultOf))}
      ${bars('Estudiantes con más turnos', 'users', topStudents)}
      ${bars('Por día de la semana', 'calendar', byWeekday(turns, (t) => localDay(t.created_at)))}
      ${bars('Por hora', 'clock', hours, { note: 'Hora en que se pidió el turno.' })}
      ${bars('Por grado', 'school', countBy(turns, (t) => (t.group_name ? gradeName(gradeOf(t.group_name)) : 'Sin grupo')))}
      ${bars('Por grupo', 'grid', countBy(turns, (t) => t.group_name).slice(0, 12))}
      ${new Set(turns.map((t) => t.handled_by).filter(Boolean)).size > 1 ? bars('Quién atendió', 'user', countBy(turns, (t) => t.handled_by_name || 'Nadie')) : ''}
      ${bars('Gravedad', 'alert', [1, 2, 3, 4].map((n) => ({ label: SEVERITY[n].label, value: count((t) => t.severity === n) })))}
      ${closeCard}`;
  }

  function bind() {
    $('[data-export]', body)?.addEventListener('click', (e) =>
      busy(e.currentTarget, async () => {
        if ((await exportExcel()) && !downloaded) {
          downloaded = true;
          body.innerHTML = String(render());
          sizeBars(body);
          bind();
        }
      }),
    );
    $('[data-close]', body)?.addEventListener('click', async () => {
      const r = range();
      const result = await dialog({
        title: '¿Borrar los turnos de este período?',
        message: `Se borran de la app los turnos terminados de ${service.name} entre ${r.from} y ${r.to}. No se puede deshacer.`,
        body: html`<label class="field"><span>Escribe BORRAR para confirmar</span>
          <input name="confirm" autocomplete="off" autocapitalize="characters"></label>`,
        confirmText: 'Borrar',
        danger: true,
        onSubmit: (v) => {
          if ((v.confirm || '').trim().toUpperCase() !== 'BORRAR') throw new Error('Escribe BORRAR para confirmar.');
          return closeServiceYear(id, r.from, r.to);
        },
      });
      if (!result) return;
      toast(`Se ${result.removed === 1 ? 'borró 1 turno' : `borraron ${result.removed} turnos`}.`, 'ok');
      await load();
    });
  }

  async function load() {
    const r = range();
    downloaded = false;
    await fill(body, isCurrent, async () => {
      all = await serviceTurns(id, r.from, r.to);
      fillWho();
      applyFilters();
      return render();
    });
    bind();
  }

  await load();
  peopleCard($('[data-people]', el), service, people, async () => {
    Object.assign(people, await serviceDataPeople(id));
    await load();
  });
}

// ---- Compañeros: who sees whose data in a service ---------------------------------------------------------------

/** Ask a colleague to see the turns they attended, answer them, or end a permission. */
function peopleCard(slot, service, people, reload) {
  if (people.all || !people.serves || !people.colleagues.length) {
    slot.innerHTML = '';
    return;
  }
  const row = (c) => {
    const asked = c.theirs?.status === 'pending';
    const theySee = c.theirs?.status === 'approved';
    const mine = c.mine?.status;
    return html`<li class="colleague-row" data-person="${c.id}">
      <div class="colleague-main">
        <strong>${c.name}</strong>
        <small>${mine === 'approved' ? 'Ves sus datos' : mine === 'pending' ? 'Le pediste ver sus datos' : 'No ves sus datos'}${theySee ? ' · Ve tus datos' : ''}</small>
      </div>
      ${asked
        ? html`<div class="colleague-ask">
            <p><strong>${c.name}</strong> pide ver tus datos${c.theirs.reason ? html`: «${c.theirs.reason}»` : ''}.</p>
            <div class="quick"><button type="button" class="btn btn-primary btn-sm" data-allow="${c.theirs.id}">Permitir</button>
              <button type="button" class="btn btn-secondary btn-sm" data-deny="${c.theirs.id}">No permitir</button></div>
          </div>`
        : ''}
      <div class="quick">
        ${mine === 'approved' ? html`<button type="button" class="btn btn-ghost btn-sm" data-end="${c.mine.id}">Dejar de ver</button>` : ''}
        ${mine === 'pending' ? html`<button type="button" class="btn btn-ghost btn-sm" data-end="${c.mine.id}">Retirar la solicitud</button>` : ''}
        ${!mine ? html`<button type="button" class="btn btn-secondary btn-sm" data-ask="${c.id}">${icon('shield', 16)} Pedir ver sus datos</button>` : ''}
        ${theySee ? html`<button type="button" class="btn btn-ghost-danger btn-sm" data-end="${c.theirs.id}">Quitarle el permiso</button>` : ''}
      </div>
    </li>`;
  };
  slot.innerHTML = String(html`<section class="card stack colleague-card">
    <h2 class="card-title">${icon('users')} Compañeros de ${service.name}</h2>
    <p class="hint">Cada quien ve los turnos que atendió. Si necesitas los de un compañero, pídeselo: le llega un aviso y él decide.
      Cualquiera de los dos puede terminarlo cuando quiera.</p>
    <ul class="colleague-list">${people.colleagues.map(row)}</ul>
  </section>`);
  const act = (sel, fn) => {
    for (const b of slot.querySelectorAll(sel)) b.addEventListener('click', (e) => busy(e.currentTarget, () => fn(b)));
  };
  act('[data-ask]', async (b) => {
    const c = people.colleagues.find((x) => x.id === b.dataset.ask);
    const v = await dialog({
      title: `¿Pedirle a ${c.name} ver sus datos?`,
      message: `Verías los turnos de ${service.name} que atendió ${c.name}. Le llega un aviso y decide.`,
      body: html`<label class="field"><span>¿Para qué lo necesitas?</span>
        <textarea name="reason" rows="2" maxlength="300" placeholder="Ej. Darle seguimiento a un estudiante que atendió ayer"></textarea></label>`,
      confirmText: 'Pedir',
      collect: true,
      onSubmit: (x) => {
        if (!x.reason.trim()) throw new Error('Escribe para qué lo necesitas.');
        return requestServiceData(service.id, c.id, x.reason.trim());
      },
    });
    if (!v) return;
    toast(`Le avisamos a ${c.name}.`, 'ok');
    await reload();
  });
  act('[data-allow]', async (b) => {
    await answerServiceData(Number(b.dataset.allow), true);
    toast('Permitido. Puedes quitarlo cuando quieras.', 'ok');
    await reload();
  });
  act('[data-deny]', async (b) => {
    await answerServiceData(Number(b.dataset.deny), false);
    toast('No permitido.', 'ok');
    await reload();
  });
  act('[data-end]', async (b) => {
    await endServiceData(Number(b.dataset.end));
    toast('Listo.', 'ok');
    await reload();
  });
}

// ---- Buscar estudiantes atendidos: who came, when and how many times ------------------------------------------

/** Accents and letter case don't matter when searching a name. */
const fold = (x) => String(x || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/**
 * #/turns/panel/:id/students: the students a service attended in a period, found by name, grade or group and how
 * many times they came; each one with every visit (day, time, reason, how it ended, who attended). The same turns as
 * the panel: each person sees what they attended (and what a colleague let them see), the dirección sees everything.
 */
export async function serviceStudentsView(ctx) {
  const { el, params, setTitle } = ctx;
  const id = Number(params[0]);
  const service = (await servicesOverview()).find((s) => s.id === id);
  if (!service) throw new Error('No se encontró el servicio.');
  if (!service.serves && !can(state.me.user, 'reports')) throw new Error('Solo quien atiende este servicio y la dirección ven su panel.');
  if (service.mode === 'support') throw new Error(`${service.name} no atiende estudiantes.`);
  setTitle(`Buscar en ${service.name}`);
  const people = await serviceDataPeople(id).catch(() => ({ all: true, colleagues: [] }));
  const groups = schoolCalendar(state.me.school).groups;
  let all = [];
  let students = [];
  let shown = 50;
  const open = new Set();

  el.innerHTML = String(html`<div class="stack">
    <div data-range></div>
    <section class="card stack">
      <label class="field"><span>Nombre del estudiante</span>
        <input type="search" data-q placeholder="Ej. Carlos" autocomplete="off" spellcheck="false"></label>
      <div class="grid2">
        ${groups.length ? html`<label class="field"><span>Grado o grupo</span><select data-grade>
          <option value="">Todos</option>${gradeOptions(groups)}</select></label>` : ''}
        <label class="field"><span>Veces atendido</span><select data-min>
          <option value="1">Todas</option><option value="2">2 o más</option><option value="3">3 o más</option>
          <option value="5">5 o más</option><option value="10">10 o más</option></select></label>
      </div>
      <label class="field"><span>Ordenar por</span><select data-sort>
        <option value="visits">Más veces atendido</option><option value="recent">Visita más reciente</option>
        <option value="name">Nombre</option></select></label>
    </section>
    <div class="stack" data-results></div>
    <p class="hint">${people.all
      ? `Ves todos los estudiantes que atendió ${service.name}.`
      : `Ves los estudiantes que atendiste tú${people.colleagues.some((c) => c.mine?.status === 'approved') ? ' y los de quien te dio permiso' : ''}.`}
      Los turnos cancelados no cuentan como visitas.</p>
  </div>`);
  const results = $('[data-results]', el);
  const range = rangePicker($('[data-range]', el), 'year', () => load());
  const q = $('[data-q]', el);
  // From «Buscar en tu servicio».
  q.value = ctx.query?.get('q') || '';
  const grade = $('[data-grade]', el);
  const min = $('[data-min]', el);
  const sort = $('[data-sort]', el);

  /** The period's students: their visits (not cancelled), newest first. */
  const group = () => {
    const by = new Map();
    for (const t of all) {
      if (t.status === 'cancelled') continue;
      const key = `${t.student_key}|${t.group_name}`;
      const x = by.get(key) || { key, name: t.student_name, group: t.group_name, visits: [] };
      x.visits.push(t);
      by.set(key, x);
    }
    for (const x of by.values()) {
      x.visits.sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
      x.last = x.visits[0].created_at;
      x.first = x.visits[x.visits.length - 1].created_at;
      x.reasons = countBy(x.visits, (t) => t.reason || null);
    }
    return [...by.values()];
  };

  const visitRow = (t) => html`<li><a class="visit-row" href="#/turns/${t.id}">
    <span class="visit-when"><strong>${fmtDate(localDay(t.created_at))}</strong><small>${clock(t.created_at)}</small></span>
    <span class="visit-what">${reasonText(t) || 'Sin motivo'}<small>${[resultLabel(service, t), t.handled_by_name].filter(Boolean).join(' · ')}</small></span>
    ${icon('chevron', 16)}</a></li>`;

  const render = () => {
    const words = fold(q.value).split(/\s+/).filter(Boolean);
    const least = Number(min.value) || 1;
    const list = students
      .filter((x) => words.every((w) => fold(x.name).includes(w)))
      .filter((x) => !grade?.value || inFilter(grade.value, x.group))
      .filter((x) => x.visits.length >= least)
      .sort(sort.value === 'name'
        ? (a, b) => a.name.localeCompare(b.name, 'es')
        : sort.value === 'recent'
          ? (a, b) => (a.last < b.last ? 1 : -1)
          : (a, b) => b.visits.length - a.visits.length || a.name.localeCompare(b.name, 'es'));
    const visits = list.reduce((n, x) => n + x.visits.length, 0);
    results.innerHTML = String(list.length
      ? html`<div class="stats">
          ${tile(list.length, list.length === 1 ? 'Estudiante' : 'Estudiantes')}
          ${tile(visits, visits === 1 ? 'Visita' : 'Visitas')}
          ${tile(round1(visits / list.length).toLocaleString('es'), 'Visitas por estudiante')}
          ${tile(list.filter((x) => x.visits.length >= 3).length, 'Vinieron 3 veces o más')}
        </div>
        <button type="button" class="btn btn-secondary btn-block" data-export>${icon('download', 18)} Descargar (Excel o PDF)</button>
        <ul class="student-hits">${list.slice(0, shown).map((x) => html`<li class="card student-hit ${open.has(x.key) ? 'is-open' : ''}">
          <button type="button" class="student-hit-head" data-open="${x.key}" aria-expanded="${open.has(x.key)}">
            <span class="student-hit-main"><strong>${x.name}</strong>
              <small>${x.group} · ${x.visits.length === 1 ? 'Vino 1 vez' : `Vino ${x.visits.length} veces`} · última: ${fmtDate(localDay(x.last))}</small>
              <span class="student-hit-tags">${x.reasons.slice(0, 3).map((r) => html`<span class="tag">${r.label}${r.value > 1 ? ` ×${r.value}` : ''}</span>`)}</span>
            </span>
            <span class="student-hit-count">${x.visits.length}</span>
          </button>
          ${open.has(x.key) ? html`<ol class="visit-list">${x.visits.map(visitRow)}</ol>` : ''}
        </li>`)}</ul>
        ${list.length > shown ? html`<button type="button" class="btn btn-ghost btn-block" data-more>Ver ${Math.min(50, list.length - shown)} más</button>` : ''}`
      : empty('search', all.length ? 'Nadie con esa búsqueda' : 'Sin visitas en este período',
        all.length ? 'Prueba con otro nombre, otro grupo o menos visitas.' : 'Elige otro período arriba.'));
    for (const b of results.querySelectorAll('[data-open]')) {
      b.addEventListener('click', () => {
        if (open.has(b.dataset.open)) open.delete(b.dataset.open);
        else open.add(b.dataset.open);
        render();
      });
    }
    $('[data-more]', results)?.addEventListener('click', () => {
      shown += 50;
      render();
    });
    $('[data-export]', results)?.addEventListener('click', (e) => busy(e.currentTarget, () => exportList(list)));
  };

  function exportList(list) {
    const r = range();
    const filters = [q.value.trim() ? `Nombre: ${q.value.trim()}` : null, grade?.value ? filterLabel(grade.value) : null,
      Number(min.value) > 1 ? `${min.value} visitas o más` : null].filter(Boolean).join(' · ');
    return downloadXlsx(`${slug(service.name)}_estudiantes_${r.from}_${r.to}.xlsx`, [
      {
        name: 'Estudiantes',
        columns: [
          { header: 'Estudiante', width: 26 }, { header: 'Grupo', width: 8 }, { header: 'Visitas', width: 8 },
          { header: 'Primera visita', width: 13 }, { header: 'Última visita', width: 13 }, { header: 'Motivos', width: 44, wrap: true },
        ],
        rows: list.map((x) => [x.name, x.group, x.visits.length, xDate(localDay(x.first)), xDate(localDay(x.last)),
          x.reasons.map((m) => (m.value > 1 ? `${m.label} (${m.value})` : m.label)).join(', ')]),
      },
      {
        name: 'Visitas',
        columns: [
          { header: 'Estudiante', width: 26 }, { header: 'Grupo', width: 8 }, { header: 'Fecha', width: 11 },
          { header: 'Hora', width: 11 }, { header: 'Motivo', width: 30, wrap: true }, { header: 'Resultado', width: 20 },
          { header: 'Atendió', width: 22 },
        ],
        rows: list.flatMap((x) => x.visits.map((t) => [x.name, x.group, xDate(localDay(t.created_at)), clock(t.created_at),
          reasonText(t), resultLabel(service, t), t.handled_by_name])),
      },
    ], { title: `Estudiantes atendidos en ${service.name}`, details: [`${fmtLongDate(r.from)} – ${fmtLongDate(r.to)}`, filters].filter(Boolean).join(' · ') });
  }

  async function load() {
    const r = range();
    results.innerHTML = String(html`<div class="loading">${icon('search', 28)}</div>`);
    all = await serviceTurns(id, r.from, r.to);
    students = group();
    shown = 50;
    render();
  }
  let typing;
  q.addEventListener('input', () => {
    clearTimeout(typing);
    typing = setTimeout(() => {
      shown = 50;
      render();
    }, 150);
  });
  for (const x of [grade, min, sort]) x?.addEventListener('change', () => {
    shown = 50;
    render();
  });
  await load();
}

/** How a turn ended, short: «Regresó al salón», «Referido»… */
const resultLabel = (_service, t) => (t.status === 'cancelled' ? closedText(t) : OUTCOMES[t.outcome] || (t.status === 'done' ? 'Terminado' : 'En curso'));

// ---- Mantenimiento ---------------------------------------------------------------------------

export async function maintenancePanelView({ el, isCurrent }) {
  let rows = [];
  el.innerHTML = String(html`<div class="stack">
    <div data-range></div>
    <div class="stack" data-body></div>
  </div>`);
  const body = $('[data-body]', el);
  const range = rangePicker($('[data-range]', el), 'month', () => load());
  const kindOf = (m) => (KINDS[m.kind] || KINDS.other).label;
  const takerOf = (m) => m.taken_by_name || m.closed_by_name;
  const statusOf = (m) => ({ pending: 'Pendiente', on_the_way: 'En camino', done: 'Listo', cancelled: 'Cancelada' })[m.status] || m.status;

  function exportExcel() {
    const r = range();
    const places = new Map();
    for (const m of rows) {
      const key = m.place.toLowerCase();
      const p = places.get(key) || { place: m.place, total: 0, done: 0, times: [] };
      p.total++;
      if (m.status === 'done') {
        p.done++;
        p.times.push(minutesBetween(m.created_at, m.done_at));
      }
      places.set(key, p);
    }
    downloadXlsx(`mantenimiento_${r.from}_${r.to}.xlsx`, [
      {
        name: 'Solicitudes',
        columns: [
          { header: 'Fecha', width: 11 }, { header: 'Hora', width: 11 }, { header: 'Tipo', width: 16 },
          { header: 'Lugar', width: 20 }, { header: 'Urgencia', width: 13 }, { header: 'Nota', width: 30, wrap: true },
          { header: 'Estado', width: 11 }, { header: 'Pidió', width: 22 }, { header: 'Atendió', width: 22 },
          { header: 'Hasta en camino (min)', width: 12 }, { header: 'Hasta listo (min)', width: 12 },
          { header: 'Qué se hizo / por qué se canceló', width: 30, wrap: true }, { header: 'Foto', width: 6 },
        ],
        rows: rows.map((m) => {
          const go = minutesBetween(m.created_at, m.on_the_way_at);
          const fixed = minutesBetween(m.created_at, m.done_at);
          return [
            xDate(localDay(m.created_at)), clock(m.created_at), kindOf(m), m.place, URGENCY[m.urgency]?.label, m.note, statusOf(m),
            m.created_by_name, takerOf(m), go === null ? null : Math.round(go), fixed === null ? null : Math.round(fixed),
            m.close_note, m.photo_path ? 'Sí' : 'No',
          ];
        }),
      },
      {
        name: 'Por lugar',
        columns: [
          { header: 'Lugar', width: 24 }, { header: 'Solicitudes', width: 11 }, { header: 'Resueltas', width: 10 },
          { header: 'Resolución promedio (min)', width: 14 },
        ],
        rows: [...places.values()]
          .sort((a, b) => b.total - a.total)
          .map((p) => [p.place, p.total, p.done, p.times.length ? Math.round(average(p.times)) : null]),
      },
    ]);
  }

  function render() {
    if (!rows.length) return html`<div class="card">${empty('wrench', 'Sin solicitudes en este período', 'Elige otras fechas.')}</div>`;
    const done = rows.filter((m) => m.status === 'done');
    const open = rows.filter((m) => m.status === 'pending' || m.status === 'on_the_way');
    const places = new Map();
    for (const m of rows) {
      const key = m.place.toLowerCase();
      const p = places.get(key) || { label: m.place, value: 0 };
      p.value++;
      places.set(key, p);
    }
    return html`
      <div class="stats">
        ${tile(rows.length, 'Solicitudes')}
        ${tile(done.length, 'Resueltas')}
        ${tile(fmtMinutes(average(rows.map((m) => minutesBetween(m.created_at, m.on_the_way_at)))), 'Hasta «en camino»')}
        ${tile(fmtMinutes(average(done.map((m) => minutesBetween(m.created_at, m.done_at)))), 'Hasta «listo»')}
      </div>
      <div class="stats">
        ${tile(rows.filter((m) => m.urgency === 3).length, 'Urgentes')}
        ${tile(open.length, 'Abiertas', open.length ? 'stat-warn' : '')}
        ${tile(rows.filter((m) => m.status === 'cancelled').length, 'Canceladas')}
      </div>
      <section class="card stack">
        <h2 class="card-title">${icon('download')} Descargar</h2>
        <p class="muted">Un Excel con cada solicitud (tipo, lugar, urgencia, quién la pidió y la atendió, y cuánto tardó) y un resumen por lugar.</p>
        <button type="button" class="btn btn-secondary btn-block" data-export>${icon('download', 18)} Descargar (Excel o PDF)</button>
      </section>
      ${bars('Por tipo', 'wrench', countBy(rows, kindOf))}
      ${bars('Lugares con más solicitudes', 'door', [...places.values()].sort((a, b) => b.value - a.value || a.label.localeCompare(b.label, 'es')).slice(0, 10))}
      ${bars('Urgencia', 'alert', [3, 2, 1].map((n) => ({ label: URGENCY[n].label, value: rows.filter((m) => m.urgency === n).length })))}
      ${bars('Por día de la semana', 'calendar', byWeekday(rows, (m) => localDay(m.created_at)))}
      ${bars('Quién las resolvió', 'users', countBy(done, takerOf))}`;
  }

  async function load() {
    const r = range();
    await fill(body, isCurrent, async () => {
      rows = await maintenanceBetween(r.from, r.to);
      return render();
    });
    $('[data-export]', body)?.addEventListener('click', (e) => busy(e.currentTarget, async () => exportExcel()));
  }

  await load();
}

// ---- Salón de conferencias -------------------------------------------------------------------

export async function roomsPanelView({ el, isCurrent }) {
  let rows = [];
  let closures = [];
  const cal = schoolCalendar(state.me.school);
  el.innerHTML = String(html`<div class="stack">
    <div data-range></div>
    <div class="stack" data-body></div>
  </div>`);
  const body = $('[data-body]', el);
  const range = rangePicker($('[data-range]', el), 'month', () => load());
  const hoursOf = (b) => (toMin(b.end_time) - toMin(b.start_time)) / 60;
  const today = todayStr();
  const statusOf = (b) => ({
    approved: 'Aprobada',
    pending: b.day < today ? 'Sin respuesta' : 'Esperando aprobación',
    rejected: 'No aprobada',
    replaced: 'Reemplazada',
    cancelled: 'Cancelada',
  })[b.status] || b.status;

  /** Hours the room can be reserved in the period: its hours on school days, minus days without classes. */
  function schoolHours(r) {
    const perDay = (toMin(cal.room_end) - toMin(cal.room_start)) / 60;
    let days = 0;
    for (let d = r.from; d <= r.to; d = addDays(d, 1)) {
      if (!cal.school_days.includes(isoWeekday(d))) continue;
      if (closures.some((c) => c.start_date <= d && c.end_date >= d)) continue;
      days++;
    }
    return days * perDay;
  }

  function exportExcel() {
    const r = range();
    downloadXlsx(`salon_de_conferencias_${r.from}_${r.to}.xlsx`, [{
      name: 'Reservas',
      columns: [
        { header: 'Día', width: 11 }, { header: 'Desde', width: 11 }, { header: 'Hasta', width: 11 }, { header: 'Horas', width: 7 },
        { header: 'Para qué', width: 30, wrap: true }, { header: 'Estado', width: 18 }, { header: 'Pidió', width: 22 },
        { header: 'Aprobó', width: 22 }, { header: 'Rechazó, canceló o reemplazó', width: 22 }, { header: 'Motivo', width: 28, wrap: true },
        { header: 'Pedida', width: 17 },
      ],
      rows: rows.map((b) => [
        xDate(b.day), plain(fmtTime(b.start_time)), plain(fmtTime(b.end_time)), round1(hoursOf(b)), b.purpose, statusOf(b),
        b.created_by_name, b.approved_by_name, b.closed_by_name, b.close_note, xDateTime(b.created_at),
      ]),
    }]);
  }

  function render() {
    if (!rows.length) return html`<div class="card">${empty('room', 'Sin reservas en este período', 'Elige otras fechas.')}</div>`;
    const approved = rows.filter((b) => b.status === 'approved');
    const hours = approved.reduce((s, b) => s + hoursOf(b), 0);
    const capacity = schoolHours(range());
    const hoursFmt = (h) => `${round1(h)} h`;
    const byPerson = new Map();
    for (const b of approved) byPerson.set(b.created_by_name, (byPerson.get(b.created_by_name) || 0) + hoursOf(b));
    return html`
      <div class="stats">
        ${tile(approved.length, 'Reservas aprobadas')}
        ${tile(hoursFmt(hours), 'Horas reservadas')}
        ${tile(capacity ? `${Math.round((hours / capacity) * 100)} %` : '—', 'Del horario de reservas')}
        ${tile(rows.filter((b) => b.status === 'rejected').length, 'No aprobadas')}
      </div>
      <section class="card stack">
        <h2 class="card-title">${icon('download')} Descargar</h2>
        <p class="muted">Un Excel con cada reserva del período: día, horas, para qué, estado y quién la pidió y la aprobó.</p>
        <button type="button" class="btn btn-secondary btn-block" data-export>${icon('download', 18)} Descargar (Excel o PDF)</button>
      </section>
      ${bars('Horas por persona', 'users', [...byPerson].map(([label, value]) => ({ label, value }))
        .sort((a, b) => b.value - a.value || a.label.localeCompare(b.label, 'es')).slice(0, 10), { format: hoursFmt })}
      ${bars('Horas por día de la semana', 'calendar', byWeekday(approved, (b) => b.day, hoursOf), { format: hoursFmt })}
      ${bars('Estado de las reservas', 'list', countBy(rows, statusOf))}
      <p class="hint">«Del horario de reservas»: horas aprobadas entre las horas que se puede reservar en el período (su horario en días de clases, sin los días sin clases).</p>`;
  }

  async function load() {
    const r = range();
    await fill(body, isCurrent, async () => {
      [rows, closures] = await Promise.all([bookingsBetween(r.from, r.to), listClosures({ from: r.from }).catch(() => [])]);
      return render();
    });
    $('[data-export]', body)?.addEventListener('click', (e) => busy(e.currentTarget, async () => exportExcel()));
  }

  await load();
}

// ---- En vivo ---------------------------------------------------------------------------------

const TURN_STATUS = {
  waiting: () => 'En fila',
  called: () => 'Lo llamaron',
  sent: (s) => `Va a ${s.name}`,
  arrived: (s) => `En ${s.name}`,
  on_the_way: (s) => `${s.name} va al salón`,
  returning: () => 'Regresa al salón',
};
const PICKUP_STATUS = { scheduled: 'Por llegar el encargado', arrived: 'Llegó el encargado', on_the_way: 'Seguridad va al salón' };
const who = (name, group) => html`${name || 'Estudiante'} <span class="nowrap">(${group})</span>`;

/** "12 min" since then, short, for the counters on the right. */
const since = (ts) => minutesText(minutesBetween(ts, new Date().toISOString())) || '';

function liveTurn(t, service, place = null) {
  const support = service.mode === 'support';
  const status = t.late ? 'No ha llegado' : support && t.status === 'on_the_way' ? `${service.name} va en camino` : TURN_STATUS[t.status]?.(service) || t.status;
  const sev = SEVERITY[t.level] || SEVERITY[1];
  return html`<a class="item live-turn ${t.late ? 'alert-item is-urgent' : `sev-${t.level || 1}`}" href="#/live/turn/${t.id}" data-live-turn="${t.id}">
    ${place
      ? html`<span class="live-place" aria-label="Turno ${place}">${place}</span>`
      : html`<span class="item-icon ${t.late ? 'is-danger' : 'is-ok'}">${icon(t.late ? 'alert' : support ? 'wrench' : 'pulse')}</span>`}
    <span class="item-main">
      <strong>${support ? html`${t.created_by_name}${t.room ? html` <span class="nowrap">(${t.room})</span>` : ''}` : who(t.student, t.group)}</strong>
      ${t.reason ? html`<span class="item-sub" data-reason>${t.reason}</span>` : ''}
      <span class="item-sub">${[status, t.handled_by_name && t.status !== 'waiting' ? t.handled_by_name : null].filter(Boolean).join(' · ')}</span>
    </span>
    <span class="live-side">
      <span class="live-mins ${t.late ? 'is-danger' : ''}">${since(t.since)}</span>
      <span class="tag ${sev.cls}">${sev.label}</span>
    </span>
  </a>`;
}

/** Who attends a service and how they are now (Disponible, En reunión hasta…), with a dot of its color. */
const staffTags = (s) => html`<div class="staff-chips">${s.staff.length
  ? s.staff.map((p) => {
    // An absence reported for now wins over the status the person set.
    const out = absentNow(p);
    const [cls, text] = out
      ? ['st-out', `Ausente ${out.until}`]
      : p.busy && p.status === 'available'
        ? ['st-busy', 'Atendiendo un turno']
        : [p.status === 'available' ? 'st-ok' : 'st-busy',
          `${STAFF_STATUS[p.status] || p.status}${p.until ? ` hasta ${fmtTime(new Date(p.until))}` : ''}`];
    return html`<span class="staff-chip ${cls}"><i aria-hidden="true"></i><strong>${p.name}</strong><small>${text}</small></span>`;
  })
  : html`<span class="muted">Nadie tiene un rol que atienda este servicio.</span>`}</div>`;

/** The services, to open one's turns of today; the one open is marked. */
const serviceChips = (services, current = null) => html`<div class="quick live-services" data-live-services>${services.map(
  (x) => html`<a class="chip-btn ${x.id === current ? 'active' : ''}" href="#/live/service/${x.id}">${x.name}</a>`,
)}</div>`;

/** filtered: only a grade's or group's turns show (the day's numbers are the whole service's); link: to its day. */
function liveService(s, { filtered = false, link = true, card = false } = {}) {
  const support = s.mode === 'support';
  // With them now (whoever didn't arrive first), then the line: most serious first, then who asked first.
  const withThem = s.active.filter((t) => t.status !== 'waiting').sort((a, b) => (b.late ? 1 : 0) - (a.late ? 1 : 0));
  const line = s.active.filter((t) => t.status === 'waiting')
    .sort((a, b) => b.level - a.level || String(a.since).localeCompare(String(b.since)));
  const d = s.today;
  const summary = [
    `${d.requested} ${d.requested === 1 ? 'pedido' : 'pedidos'}`,
    `${d.done} ${d.done === 1 ? 'terminado' : 'terminados'}`,
    !support && d.picked_up ? `${d.picked_up} ${d.picked_up === 1 ? 'recogido' : 'recogidos'}` : null,
    d.referred ? (support ? `${d.referred} con seguimiento` : `${d.referred} referido${d.referred === 1 ? '' : 's'}`) : null,
    d.late ? `${d.late} no ${d.late === 1 ? 'llegó' : 'llegaron'} a tiempo` : null,
    // Like the Resumen del día: every turn of the day is counted somewhere.
    d.cancelled ? `${d.cancelled} ${d.cancelled === 1 ? 'cancelado' : 'cancelados'}` : null,
    d.expired ? `${d.expired} sin tomar (${d.expired === 1 ? 'lo cerró' : 'los cerró'} el sistema al terminar el horario escolar)` : null,
  ].filter(Boolean).join(' · ');
  const late = s.active.some((t) => t.late);
  const body = html`${!s.active.length ? html`<p class="live-empty">${icon('check', 18)} Nadie en fila ni en atención.</p>` : ''}
    ${withThem.length ? html`<div class="live-group">
      <h3 class="live-group-title">${support ? 'Atendiendo ahora' : 'Con ellos ahora'} <span>${withThem.length}</span></h3>
      <div class="list flat">${withThem.map((t) => liveTurn(t, s))}</div>
    </div>` : ''}
    ${line.length ? html`<div class="live-group">
      <h3 class="live-group-title">En fila <span>${line.length}</span></h3>
      <div class="list flat">${line.map((t, i) => liveTurn(t, s, i + 1))}</div>
    </div>` : ''}
    ${link ? html`<a class="btn btn-secondary btn-sm btn-block" href="#/live/service/${s.id}">${icon('list', 16)} Ver todos los turnos de hoy</a>` : ''}`;
  const today = html`<span class="hint">${filtered && !support ? 'Hoy, en todo el servicio' : 'Hoy'}: ${summary}.</span>`;
  if (card) {
    // En vivo: closed it says the most important (how many in line, with them, who attends); open, everything.
    return liveCard({
      key: `service-${s.id}`,
      cls: `live-service ${support ? 'is-support' : ''} ${late ? 'has-late' : ''}`,
      id: `live-service-${s.id}`,
      icon: html`<span class="live-service-icon" aria-hidden="true">${icon(support ? 'wrench' : 'pulse', 22)}</span>`,
      title: s.name,
      meta: staffDots(s),
      nums: [
        late ? liveNum(s.active.filter((t) => t.late).length, 'no llegó', 'is-danger') : '',
        liveNum(line.length, 'en fila', line.length ? 'is-warn' : ''),
        liveNum(withThem.length, support ? 'atendiendo' : 'con ellos', withThem.length ? 'is-ok' : ''),
      ],
      body: html`${today}${staffTags(s)}${body}`,
    });
  }
  return html`<section class="card stack live-service ${support ? 'is-support' : ''} ${late ? 'has-late' : ''}" data-live-service="${s.id}" id="live-service-${s.id}">
    <div class="live-service-head">
      <span class="live-service-icon" aria-hidden="true">${icon(support ? 'wrench' : 'pulse', 22)}</span>
      <div class="live-service-name">
        <h2 class="card-title">${s.name}</h2>
        ${today}
      </div>
      <span class="live-queue ${line.length ? 'is-on' : ''}"><strong>${line.length}</strong><small>en fila</small></span>
    </div>
    ${staffTags(s)}
    ${body}
  </section>`;
}

// ---- En vivo › cards that open: closed, the most important; open, the details ------------------------------------

/** Which cards are open on this screen, so the update every few seconds doesn't close them. */
const openCards = new Set();

/** A big number with its word, for a closed card. */
const liveNum = (value, label, cls = '') => html`<span class="live-num ${cls}"><strong>${value}</strong><small>${label}</small></span>`;

/** Who attends, in a line of dots of their color (the names show when the card opens). */
function staffDots(s) {
  if (!s.staff.length) return html`<span class="muted">Nadie lo atiende</span>`;
  const state = (p) => (absentNow(p) ? 'st-out' : p.busy || p.status !== 'available' ? 'st-busy' : 'st-ok');
  const free = s.staff.filter((p) => state(p) === 'st-ok').length;
  return html`<span class="staff-dots">${s.staff.map((p) => html`<i class="${state(p)}" title="${p.name}"></i>`)}</span>
    <span>${free === s.staff.length ? (free === 1 ? 'Disponible' : 'Todos disponibles') : free ? `${free} de ${s.staff.length} ${free === 1 ? 'disponible' : 'disponibles'}` : 'Nadie disponible'}</span>`;
}

/** A card of En vivo: a header that says the most important, and the details when it's tapped. */
function liveCard({ key, cls = '', id = '', icon: iconHtml, title, meta = '', nums = [], body }) {
  return html`<details class="card live-card ${cls}" data-card="${key}" id="${id || `live-${key}`}" ${openCards.has(key) ? 'open' : ''}>
    <summary class="live-card-head">
      ${iconHtml}
      <span class="live-card-title"><strong>${title}</strong>${meta ? html`<span class="live-card-meta">${meta}</span>` : ''}</span>
      <span class="live-card-nums">${nums}</span>
      <span class="live-card-chevron" aria-hidden="true">${icon('chevron', 18)}</span>
    </summary>
    <div class="live-card-body stack">${body}</div>
  </details>`;
}

const cardIcon = (name, cls = '') => html`<span class="live-card-icon ${cls}" aria-hidden="true">${icon(name, 22)}</span>`;

/**
 * «Necesita atención ahora»: what someone has to look at, most serious first — a student who didn't arrive, a
 * teacher asking for relief, an urgent turn waiting in line for 5 minutes or more, urgent maintenance nobody took.
 */
function attentionNow(b) {
  const now = Date.now();
  const list = [
    ...b.alerts.map((a) => ({
      key: `alert-${a.id}`, rank: 0, icon: 'alert', title: who(a.student, a.group), since: a.created_at,
      what: 'No ha llegado', sub: [a.place ? `venía de ${a.place}` : null, `avisó ${a.created_by_name}`], link: `#/alerts/missing/${a.id}`,
    })),
    ...b.services.flatMap((s) => s.active.filter((t) => t.late).map((t) => ({
      key: `late-${t.id}`, rank: 0, icon: 'alert', title: who(t.student, t.group), since: t.out_since || t.since,
      what: `No ha llegado a ${s.name}`, sub: [t.reason], link: `#/live/turn/${t.id}`,
    }))),
    ...b.relief.map((x) => ({
      key: `relief-${x.id}`, rank: 1, icon: 'users', title: x.name, since: x.created_at,
      what: 'Pide relevo', sub: [x.room ? `Salón ${x.room}` : null], link: `#/alerts/relief/${x.id}`,
    })),
    ...b.services.flatMap((s) => s.active
      .filter((t) => t.status === 'waiting' && t.level >= 4 && (now - new Date(t.since)) / 60000 >= URGENT_WAIT_MIN)
      .map((t) => ({
        key: `urgent-${t.id}`, rank: 2, icon: s.mode === 'support' ? 'wrench' : 'pulse',
        title: s.mode === 'support' ? t.created_by_name : who(t.student, t.group), since: t.since,
        what: `Urgente en fila de ${s.name}`, sub: [t.reason], link: `#/live/turn/${t.id}`,
      }))),
    ...b.maintenance.filter((m) => m.urgency === 3 && m.status === 'pending').map((m) => ({
      key: `maint-${m.id}`, rank: 3, icon: (KINDS[m.kind] || KINDS.other).icon,
      title: `${(KINDS[m.kind] || KINDS.other).label} · ${m.place}`, since: m.created_at,
      what: 'Mantenimiento urgente', sub: ['nadie lo ha tomado'], link: `#/maintenance/${m.id}`,
    })),
  ];
  return list.sort((x, y) => x.rank - y.rank || String(x.since).localeCompare(String(y.since)));
}

const attentionItem = (x) => html`<a class="item attn-item ${x.rank < 2 ? 'is-urgent' : 'is-warn'}" href="${x.link}" data-attention="${x.key}">
    <span class="item-icon ${x.rank < 2 ? 'is-danger' : ''}">${icon(x.icon)}</span>
    <span class="item-main">
      <span class="attn-what">${x.what}</span>
      <strong>${x.title}</strong>
      ${x.sub.filter(Boolean).length ? html`<span class="item-sub">${x.sub.filter(Boolean).join(' · ')}</span>` : ''}
    </span>
    <span class="live-mins ${x.rank < 2 ? 'is-danger' : ''}">${since(x.since)}</span>
  </a>`;

/** The banner on top: red when something needs someone, green when all is calm. */
function liveHero(attention, active) {
  const n = attention.length;
  const kinds = [...new Set(attention.map((x) => x.what.replace(/ (a|de) .+$/, '')))];
  const [cls, ico, title, sub] = n
    ? ['is-alert', 'alert', `${n} ${n === 1 ? 'cosa necesita' : 'cosas necesitan'} atención`, kinds.join(' · ')]
    : active
      ? ['is-moving', 'pulse', 'Todo en orden', `${active} ${active === 1 ? 'turno en curso' : 'turnos en curso'}, nada urgente.`]
      : ['is-calm', 'check', 'Todo tranquilo', 'No hay movimiento en este momento.'];
  const inner = html`<span class="live-hero-icon" aria-hidden="true">${icon(ico, 26)}</span>
    <span class="live-hero-text">
      <strong>${title}</strong>
      <span>${sub}</span>
      ${n ? html`<em class="live-hero-cta">${openCards.has('attention') ? 'Toca para cerrar' : 'Toca para ver cuáles'}</em>` : ''}
    </span>
    <span class="live-hero-stamp"><span class="live-dot" aria-hidden="true"></span>${fmtTime(new Date())}</span>`;
  // With something to look at, the banner opens the list of what needs attention right under it.
  return n
    ? html`<button type="button" class="live-hero ${cls} ${openCards.has('attention') ? 'is-open' : ''}" data-live-hero
        aria-expanded="${openCards.has('attention')}" aria-controls="live-attention">${inner}</button>`
    : html`<section class="live-hero ${cls}" data-live-hero>${inner}</section>`;
}

/** A number that takes you to its part of the page. */
const jumpTile = (value, label, iconName, target, cls = '') => html`<button type="button" class="stat live-stat ${cls}" data-jump="${target}">
    <span class="live-stat-icon" aria-hidden="true">${icon(iconName, 18)}</span>
    <strong>${value}</strong><span>${label}</span>
  </button>`;

function liveSection(title, items, renderItem, { danger = false, note = '' } = {}) {
  if (!items.length && !note) return '';
  return html`<section class="section">
    <h3 class="section-title">${title} <span class="count ${danger && items.length ? 'danger' : ''}">${items.length}</span></h3>
    ${items.length ? html`<div class="list">${items.map(renderItem)}</div>` : ''}
    ${note ? html`<p class="hint pad">${note}</p>` : ''}
  </section>`;
}

const pickupItem = (k) => html`<a class="item" href="#/alerts/pickup/${k.id}">
    <span class="item-icon">${icon('user')}</span>
    <span class="item-main"><strong>${who(k.student, k.group)}</strong>
      <span class="item-sub">${[PICKUP_STATUS[k.status], k.expected_time ? `hacia las ${fmtTime(k.expected_time)}` : null].filter(Boolean).join(' · ')}</span></span>
  </a>`;
const reliefItem = (x) => html`<a class="item" href="#/alerts/relief/${x.id}">
    <span class="item-icon is-danger">${icon('users')}</span>
    <span class="item-main"><strong>${x.name}</strong>
      <span class="item-sub">${[x.room ? `Salón ${x.room}` : null, timeAgo(x.created_at)].filter(Boolean).join(' · ')}</span></span>
  </a>`;

// ---- En vivo › a grade or group, the sound and «Fuera del salón ahora» -------------------------

const FILTER_KEY = 'lah:live-filter';
const SOUND_KEY = 'lah:live-sound';
/** Minutes an urgent turn waits in line before the board rings. */
const URGENT_WAIT_MIN = 5;
/** A student out of their room: on the way to the service, in it, or going back. */
const OUT = ['sent', 'arrived', 'returning'];

/** This device's choices. A private window may not keep them: then they last while the app is open. */
const memory = new Map();
function stored(key) {
  if (memory.has(key)) return memory.get(key);
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function store(key, value) {
  memory.set(key, value || null);
  try {
    if (value) localStorage.setItem(key, value);
    else localStorage.removeItem(key);
  } catch {
    /* only for now */
  }
}

/** "9" from "9-B", "Pre-K" from "Pre-K-A"; a group without a dash is a grade of its own. */
const gradeOf = (g) => (g.includes('-') ? g.slice(0, g.lastIndexOf('-')) : g);
/** "9.º grado", "Kínder", "Pre-kínder". */
const gradeName = (g) => (/^\d+$/.test(g) ? `${g}.º grado` : { K: 'Kínder', 'Pre-K': 'Pre-kínder' }[g] || g);

/** Each grade («Todo 9.º grado») with its groups, as <option>s; a grade of one group is just the group. */
const gradeOptions = (groups) => html`${[...new Set(groups.map(gradeOf))].map((g) => {
  const list = groups.filter((x) => gradeOf(x) === g);
  return list.length === 1
    ? html`<option value="group:${list[0]}">${list[0]}</option>`
    : html`<optgroup label="${gradeName(g)}"><option value="grade:${g}">Todo ${gradeName(g)}</option>${list.map((x) => html`<option value="group:${x}">${x}</option>`)}</optgroup>`;
})}`;

/** The grade ("grade:9") or group ("group:9-B") chosen on this device, if the school still has it; '' is everyone. */
function liveFilter() {
  const value = stored(FILTER_KEY) || '';
  const { groups } = schoolCalendar(state.me.school);
  const name = value.slice(6);
  if (value.startsWith('group:') && groups.includes(name)) return value;
  if (value.startsWith('grade:') && groups.some((g) => gradeOf(g) === name)) return value;
  return '';
}
const filterLabel = (f) => (f.startsWith('grade:') ? gradeName(f.slice(6)) : f.slice(6));
/** Whether a student of that group is in the grade or group chosen. */
const inFilter = (f, group) =>
  !f || (!!group && (f.startsWith('grade:') ? gradeOf(group) === f.slice(6) : group === f.slice(6)));

/**
 * The board for a grade or group: its students' turns, «No ha llegado» and pickups. Soporte IT, relief requests,
 * maintenance and the conference room are the whole school's.
 */
function forFilter(b, f) {
  const mine = (x) => inFilter(f, x.group);
  const services = b.services.map((s) => (s.mode === 'support' ? s : { ...s, active: s.active.filter(mine) }));
  return { ...b, services, alerts: b.alerts.filter(mine), pickups: b.pickups.filter(mine), active: services.flatMap((s) => s.active) };
}

/** «Toda la escuela», then each grade («Todo 9.º grado») with its groups; a grade of one group is just the group. */
function filterField(f) {
  const { groups } = schoolCalendar(state.me.school);
  if (!groups.length) return '';
  const option = (value, label) => html`<option value="${value}" ${value === f ? 'selected' : ''}>${label}</option>`;
  return html`<label class="field"><span>Grado o grupo</span>
    <select data-live-filter>
      ${option('', 'Toda la escuela')}
      ${[...new Set(groups.map(gradeOf))].map((g) => {
        const list = groups.filter((x) => gradeOf(x) === g);
        return list.length === 1
          ? option(`group:${list[0]}`, list[0])
          : html`<optgroup label="${gradeName(g)}">${option(`grade:${g}`, `Todo ${gradeName(g)}`)}${list.map((x) => option(`group:${x}`, x))}</optgroup>`;
      })}
    </select></label>`;
}

/** What already rang on this device while the app is open: each thing rings once. */
const heard = new Set();
const soundOn = () => stored(SOUND_KEY) === '1';

/** What rings: a student who didn't arrive, and an urgent turn waiting in line for 5 minutes or more. */
function alarmKeys(v) {
  const now = Date.now();
  return [
    ...v.alerts.map((a) => `alert-${a.id}`),
    ...v.active.flatMap((t) => {
      if (t.late) return [`late-${t.id}`];
      const waited = (now - new Date(t.since)) / 60000;
      return t.status === 'waiting' && t.level >= 4 && waited >= URGENT_WAIT_MIN ? [`urgent-${t.id}`] : [];
    }),
  ];
}

/** Rings once when something new needs looking at, if the sound is on here and can play. */
function ringFor(keys) {
  if (!soundOn() || !soundReady()) return;
  const fresh = keys.filter((k) => !heard.has(k));
  if (!fresh.length) return;
  for (const k of fresh) heard.add(k);
  ringOnce();
}

function soundButton() {
  const on = soundOn();
  return html`<button type="button" class="chip-btn ${on ? 'active' : ''}" data-live-sound aria-pressed="${on}">${icon('bell', 16)} Sonido ${on ? 'encendido' : 'apagado'}</button>`;
}

function soundHint() {
  if (!soundOn()) return '';
  return soundReady()
    ? html`<p class="hint" data-sound-hint>Suena cuando un estudiante no llega o un turno urgente lleva ${URGENT_WAIT_MIN} minutos en fila. Solo en este dispositivo, mientras En vivo está abierto.</p>`
    : html`<p class="hint" data-sound-hint>El teléfono no deja sonar hasta que tocas la pantalla. <button type="button" class="link-btn" data-sound-unlock>Activar el sonido</button></p>`;
}

/** The grade or group and the sound, after each render; rerender shows the change. keysNow: what would ring now. */
function bindTools(root, rerender, keysNow) {
  $('[data-live-filter]', root)?.addEventListener('change', (e) => {
    store(FILTER_KEY, e.target.value);
    rerender();
  });
  $('[data-live-sound]', root)?.addEventListener('click', () => {
    const on = !soundOn();
    store(SOUND_KEY, on ? '1' : '');
    if (on) {
      // It rings now, so the person hears how it sounds; what is already on the board counts as heard.
      for (const k of keysNow()) heard.add(k);
      ringOnce();
    }
    rerender();
  });
  $('[data-sound-unlock]', root)?.addEventListener('click', () => {
    for (const k of keysNow()) heard.add(k);
    ringOnce();
    setTimeout(rerender, 300);
  });
}

/**
 * The students out of their room now, by group in the school's order: whoever didn't arrive first, then whoever
 * has been out the longest. The «No ha llegado» alerts count as out.
 */
function outNow(v) {
  const list = [
    ...v.alerts.map((a) => ({
      key: `alert-${a.id}`, student: a.student, group: a.group, late: true, since: a.created_at,
      where: a.place ? `No ha llegado · venía de ${a.place}` : 'No ha llegado', link: `#/alerts/missing/${a.id}`,
    })),
    ...v.services.filter((s) => s.mode !== 'support').flatMap((s) => s.active.filter((t) => OUT.includes(t.status)).map((t) => ({
      key: `turn-${t.id}`, student: t.student, group: t.group, late: t.late, since: t.out_since || t.since,
      where: t.late ? `No ha llegado a ${s.name}` : TURN_STATUS[t.status](s), link: `#/live/turn/${t.id}`,
    }))),
  ];
  const order = schoolCalendar(state.me.school).groups;
  const rank = (g) => (order.includes(g) ? order.indexOf(g) : order.length);
  const groups = [...new Set(list.map((x) => x.group || ''))].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b, 'es'));
  return groups.map((g) => ({
    group: g,
    students: list.filter((x) => (x.group || '') === g).sort((a, b) => b.late - a.late || String(a.since).localeCompare(String(b.since))),
  }));
}

function outItem(x) {
  const minutes = minutesText(minutesBetween(x.since, new Date().toISOString()));
  const inner = html`<span class="item-icon ${x.late ? 'is-danger' : 'is-ok'}">${icon(x.late ? 'alert' : 'door')}</span>
    <span class="item-main"><strong>${x.student || 'Estudiante'}</strong>
      <span class="item-sub">${[x.where, minutes ? `${minutes} fuera del salón` : null].filter(Boolean).join(' · ')}</span></span>`;
  const cls = `item ${x.late ? 'alert-item is-urgent' : ''}`;
  return x.link
    ? html`<a class="${cls}" href="${x.link}" data-out="${x.key}">${inner}</a>`
    : html`<div class="${cls}" data-out="${x.key}">${inner}</div>`;
}

/** «Fuera del salón ahora», by group. */
function outSection(out) {
  const count = out.reduce((n, g) => n + g.students.length, 0);
  if (!count) return '';
  const late = out.some((g) => g.students.some((x) => x.late));
  return html`<section class="section" data-out-now id="live-out">
    <h3 class="section-title">Fuera del salón ahora <span class="count ${late ? 'danger' : 'warn'}">${count}</span></h3>
    <div class="out-groups">${out.map((g) => html`<div class="out-group" data-out-group="${g.group}">
      <h4 class="out-group-title">${g.group || 'Sin grupo'} <span>${g.students.length}</span></h4>
      <div class="list">${g.students.map(outItem)}</div>
    </div>`)}</div>
  </section>`;
}

// ---- En vivo › one service: today's turns, now and attended ----------------------------------

const LIVE_OPEN = ['waiting', 'called', 'sent', 'arrived', 'on_the_way', 'returning'];
const isLiveOpen = (t) => LIVE_OPEN.includes(t.status);
/** "8:05 a. m." */
const at = (ts) => fmtTime(new Date(ts));
/** "6 min", "1 h 10 min", "menos de 1 min" */
function minutesText(m) {
  if (m === null || m < 0) return null;
  if (m < 1) return 'menos de 1 min';
  const n = Math.round(m);
  return n < 60 ? `${n} min` : `${Math.floor(n / 60)} h${n % 60 ? ` ${n % 60} min` : ''}`;
}
/** How it ended: «Regresó al salón», «Resuelto», «Cancelado»… */
const endText = (t, s) =>
  t.status === 'cancelled' ? closedText(t) : (s.mode === 'support' ? SUPPORT_OUTCOMES[t.outcome] : null) || OUTCOMES[t.outcome] || 'Terminado';
/** Minutes waiting (until it was called or someone went) and being attended (until it ended). */
function turnMinutes(t) {
  const start = t.called_at || t.on_the_way_at || t.arrived_at;
  return {
    wait: minutesBetween(t.created_at, start),
    care: t.status === 'done' ? minutesBetween(t.arrived_at || t.on_the_way_at || t.called_at, t.closed_at) : null,
  };
}

/** Every step of a turn with its time: "Pedido 8:02 · Lo llamaron 8:05 · Llegó a Enfermería 8:09 · …". */
function turnSteps(t, s) {
  return [
    ['Pedido', t.created_at],
    ['Lo llamaron', t.called_at],
    ['Salió del salón', t.sent_at],
    [s.mode === 'support' ? 'Va en camino' : 'Va al salón', t.on_the_way_at],
    [`Llegó a ${s.name}`, t.arrived_at],
    ['Regresa al salón', t.returning_at],
    [isLiveOpen(t) ? null : endText(t, s), t.closed_at],
  ]
    .filter(([label, ts]) => label && ts)
    .map(([label, ts]) => `${label} ${at(ts)}`)
    .join(' · ');
}

/** A turn of the day with what happened to it (the teacher's note only when it's opened). */
function dayTurn(t, s) {
  const support = s.mode === 'support';
  const open = isLiveOpen(t);
  const missing = open && t.late_at && !t.arrived_at;
  const sev = SEVERITY[t.level] || SEVERITY[1];
  const { wait, care } = turnMinutes(t);
  const status = missing
    ? 'No ha llegado'
    : open
      ? support && t.status === 'on_the_way' ? `${s.name} va en camino` : TURN_STATUS[t.status]?.(s) || t.status
      : endText(t, s);
  const statusCls = missing ? 'tag-danger' : open ? (t.status === 'waiting' ? 'tag-warn' : 'tag-info') : t.status === 'cancelled' ? '' : 'tag-ok';
  const place = t.room ? (/^\d/.test(t.room) ? `Salón ${t.room}` : t.room) : null;
  const people = [
    `Pidió ${t.created_by_name}`,
    !support && t.teacher_name && t.teacher_name !== t.created_by_name ? `lo tiene ${t.teacher_name}` : null,
    t.handled_by_name ? `${open ? 'atiende' : 'atendió'} ${t.handled_by_name}` : null,
    t.status === 'cancelled' && t.closed_by_name ? `lo canceló ${t.closed_by_name}` : null,
  ].filter(Boolean).join(' · ');
  const times = open
    ? t.status === 'waiting' ? `En fila hace ${minutesText(minutesBetween(t.created_at, new Date().toISOString()))}` : null
    : [wait !== null ? `Esperó ${minutesText(wait)}` : null, care !== null ? `atención ${minutesText(care)}` : null].filter(Boolean).join(' · ');
  const flags = [
    t.late_at && t.arrived_at ? `Tardó en llegar a ${s.name}` : null,
    t.return_late_at ? 'Tardó en regresar al salón' : null,
    t.out_of_order ? 'Se atendió antes de su turno' : null,
  ].filter(Boolean);
  return html`<a class="item day-turn ${missing ? 'alert-item is-urgent' : ''}" href="#/live/turn/${t.id}" data-turn="${t.id}">
    <span class="item-icon ${missing ? 'is-danger' : open && t.status !== 'waiting' ? 'is-ok' : ''}">${icon(support ? 'wrench' : 'pulse')}</span>
    <span class="item-main">
      <strong>${support ? html`${t.reason || 'Pedido de ayuda'}${place ? html` <span class="nowrap">(${place})</span>` : ''}` : who(t.student_name, t.group_name)}</strong>
      <span class="item-sub" data-reason>${[support ? null : t.reason, sev.label].filter(Boolean).join(' · ')}</span>
      <span class="item-sub" data-people>${people}</span>
      <span class="item-sub" data-steps>${turnSteps(t, s)}</span>
      ${times ? html`<span class="item-sub" data-times>${times}</span>` : ''}
      ${flags.length ? html`<span class="item-sub" data-flags>${icon('alert', 13)} ${flags.join(' · ')}</span>` : ''}
      ${support && t.resolution ? html`<span class="item-sub">Qué se hizo: «${t.resolution}»</span>` : ''}
    </span>
    <span class="tag ${statusCls}">${status}</span>
    ${icon('chevron', 18)}
  </a>`;
}

/**
 * «Horas pico»: today's turns by hour (of the grade or group chosen), or an average day of the 4 weeks before today
 * (the whole service; it doesn't know groups). history: null when it couldn't be read.
 */
function peakCard(today, history, which, f) {
  const weeks = which === 'weeks' && !!history;
  const counts = weeks ? new Map(history.hours.map((h) => [h.hour, h.turns / history.days])) : countByHour(today);
  const rows = hourRows(counts).map((r) => ({ ...r, value: round1(r.value) }));
  const top = rows.reduce((a, r) => (r.value > a.value ? r : a), rows[0]);
  const any = !!top?.value;
  let note;
  if (weeks) {
    note = history.days
      ? `Un día promedio de las 4 semanas antes de hoy (${history.days} ${history.days === 1 ? 'día' : 'días'} con pedidos). La hora más llena: ${top.label}, con ${top.value} por día.${f ? ' Cuenta todos los grupos.' : ''}`
      : 'No hubo pedidos en las 4 semanas antes de hoy.';
  } else {
    note = any ? `La hora con más pedidos hoy: ${top.label} (${top.value}).` : 'Todavía no hay pedidos hoy.';
  }
  return html`<section class="card stack" data-peak>
    <h2 class="card-title">${icon('clock')} Horas pico</h2>
    ${history ? html`<div class="quick">
      <button type="button" class="chip-btn ${weeks ? '' : 'active'}" data-peak-show="today">Hoy</button>
      <button type="button" class="chip-btn ${weeks ? 'active' : ''}" data-peak-show="weeks">Últimas 4 semanas</button>
    </div>` : ''}
    ${any ? barRows(rows) : ''}
    <p class="hint" data-peak-note>${note}</p>
  </section>`;
}

/** En vivo › Enfermería: the day of one service — who is in line or being attended now, and everyone attended today. */
export async function liveServiceView(ctx) {
  const { el, params, isCurrent, setTitle } = ctx;
  const id = Number(params[0]);
  let board = null;
  let all = [];
  // The 4 weeks before today, asked once.
  let history;
  let peak = 'today';

  function render() {
    const s = board.services.find((x) => x.id === id);
    if (!s) {
      el.innerHTML = String(html`<div class="card">${empty('pulse', 'Ese servicio no está activo', 'Vuelve a En vivo para ver los demás.')}</div>`);
      return;
    }
    setTitle(`En vivo · ${s.name}`);
    // Soporte IT helps the staff, not students: no grade or group.
    const support = s.mode === 'support';
    const f = support ? '' : liveFilter();
    const turns = all.filter((t) => inFilter(f, t.group_name));
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    const today = turns.filter((t) => new Date(t.created_at) >= start);
    // Late first, then whoever is out of the room, then the line by level.
    const rank = (t) => (t.late_at && !t.arrived_at ? 0 : t.status === 'waiting' ? 2 : 1);
    const now = turns.filter(isLiveOpen).sort((a, b) => rank(a) - rank(b) || (rank(a) === 2 ? b.level - a.level : 0));
    const done = turns.filter((t) => !isLiveOpen(t)).sort((a, b) => String(b.closed_at).localeCompare(String(a.closed_at)));
    const finished = done.filter((t) => t.status === 'done');
    const avgWait = average(today.map((t) => turnMinutes(t).wait));
    const avgCare = average(finished.map((t) => turnMinutes(t).care));
    const rings = () => alarmKeys(forFilter(board, liveFilter()));
    el.innerHTML = String(html`<div class="stack">
      ${serviceChips(board.services, id)}
      <p class="hint live-stamp"><span class="live-dot" aria-hidden="true"></span> Se actualiza solo. Última vez: ${fmtTime(new Date())}</p>
      <div class="stack-sm" data-live-tools>
        ${support ? '' : filterField(f)}
        <div class="quick">${soundButton()}</div>
        ${soundHint()}
      </div>
      ${f ? html`<p class="hint" data-filter-note>Solo los turnos de ${filterLabel(f)}.</p>` : ''}
      <div class="stats">
        ${tile(today.length, 'Pedidos hoy')}
        ${tile(now.filter((t) => t.status === 'waiting').length, 'En fila')}
        ${tile(now.filter((t) => t.status !== 'waiting').length, 'En atención o en camino')}
        ${tile(finished.length, 'Atendidos')}
        ${tile(avgWait === null ? '—' : minutesText(avgWait), 'Espera promedio')}
        ${tile(avgCare === null ? '—' : minutesText(avgCare), 'Atención promedio')}
      </div>
      ${staffTags(s)}
      <section class="section" data-now>
        <h3 class="section-title">Ahora <span class="count ${now.length ? 'warn' : ''}">${now.length}</span></h3>
        ${now.length ? html`<div class="list">${now.map((t) => dayTurn(t, s))}</div>` : html`<p class="muted pad">Nadie en fila ni en atención.</p>`}
      </section>
      <section class="section" data-done>
        <h3 class="section-title">Atendidos hoy <span class="count">${done.length}</span></h3>
        ${done.length ? html`<div class="list">${done.map((t) => dayTurn(t, s))}</div>` : html`<p class="muted pad">Todavía no se ha atendido a nadie hoy.</p>`}
      </section>
      ${peakCard(today, history, peak, f)}
      <p class="hint">Cada turno dice su motivo, quién lo pidió, quién lo atendió y la hora de cada paso. Toca uno para ver todo, también la nota del maestro.</p>
      <a class="btn btn-ghost btn-block" href="#/live">${icon('back', 18)} Todo En vivo</a>
    </div>`);
    sizeBars(el);
    bindTools(el, render, rings);
    for (const b of el.querySelectorAll('[data-peak-show]')) {
      b.addEventListener('click', () => {
        peak = b.dataset.peakShow;
        render();
      });
    }
    ringFor(rings());
  }

  async function load() {
    const [b, turns, hours] = await Promise.all([
      liveBoard(),
      liveTurns(id),
      history === undefined ? liveHours(id).catch(() => null) : history,
    ]);
    if (!isCurrent()) return;
    [board, all, history] = [b, turns, hours || null];
    render();
  }

  await load();
  keepFresh(ctx, load);
}

/** «Necesita atención ahora»: opened from the red banner (or the «No han llegado» number), everything in it. */
function attentionBlock(attention) {
  if (!attention.length || !openCards.has('attention')) return '';
  return html`<section class="section live-attention" id="live-attention" data-attention-now>
    <h3 class="section-title">Necesita atención ahora <span class="count danger">${attention.length}</span></h3>
    <div class="list">${attention.map(attentionItem)}</div>
  </section>`;
}

/** «Fuera del salón ahora» as a card: closed, how many and from which groups; open, each student. */
function outCard(out) {
  const count = out.reduce((n, g) => n + g.students.length, 0);
  if (!count) return '';
  const late = out.reduce((n, g) => n + g.students.filter((x) => x.late).length, 0);
  return liveCard({
    key: 'out', id: 'live-out', cls: late ? 'has-late' : '', icon: cardIcon('door', 'is-warn'), title: 'Fuera del salón',
    meta: out.map((g) => `${g.group || 'Sin grupo'} (${g.students.length})`).join(' · '),
    nums: [late ? liveNum(late, 'no llegó', 'is-danger') : '', liveNum(count, count === 1 ? 'estudiante' : 'estudiantes', 'is-warn')],
    body: html`<div class="out-groups">${out.map((g) => html`<div class="out-group" data-out-group="${g.group}">
      <h4 class="out-group-title">${g.group || 'Sin grupo'} <span>${g.students.length}</span></h4>
      <div class="list flat">${g.students.map(outItem)}</div>
    </div>`)}</div>`,
  });
}

export async function liveView(ctx) {
  const { el, isCurrent } = ctx;
  let board = null;

  function render() {
    const f = liveFilter();
    const b = forFilter(board, f);
    const { active } = b;
    const attention = attentionNow(b);
    const late = active.filter((t) => t.late).length + b.alerts.length;
    const outCount = outNow(b).reduce((n, g) => n + g.students.length, 0);
    // «En fila» and «En atención» take you to the first service with someone in it.
    const busyService = b.services.find((s) => s.active.length) || b.services[0];
    const firstService = busyService ? `live-service-${busyService.id}` : '';
    el.innerHTML = String(html`<div class="live-board">
      <div class="live-col-side stack">
      ${liveHero(attention, active.length)}
      <div class="live-toolbar" data-live-tools>
        ${filterField(f)}
        <div class="quick">${soundButton()}<a class="chip-btn" href="#/live/tv" data-live-tv>${icon('live', 16)} Pantalla grande</a></div>
        ${soundHint()}
      </div>
      ${f ? html`<p class="hint" data-filter-note>Solo ${filterLabel(f)}: sus turnos, «No ha llegado», las salidas y quién está fuera del salón. Soporte IT, los relevos, el mantenimiento y las reservas son de toda la escuela.</p>` : ''}
      <div class="stats live-stats">
        ${jumpTile(active.filter((t) => t.status === 'waiting').length, 'En fila', 'clock', firstService)}
        ${jumpTile(active.filter((t) => t.status !== 'waiting').length, 'En atención', 'pulse', firstService, 'stat-ok')}
        ${jumpTile(outCount, 'Fuera del salón', 'door', 'live-out', outCount ? 'stat-warn' : '')}
        ${jumpTile(late, 'No han llegado', 'alert', 'live-attention', late ? 'stat-danger' : '')}
      </div>
      ${attentionBlock(attention)}
      </div>
      <div class="live-col-main stack">
      <div class="live-grid">
        ${b.services.map((s) => liveService(s, { filtered: !!f, card: true }))}
        ${outCard(outNow(b))}
        ${b.pickups.length || (!f && b.pickups_done) ? liveCard({
          key: 'pickups', icon: cardIcon('user'), title: 'Salidas de hoy',
          meta: !f && b.pickups_done ? `${b.pickups_done} ya ${b.pickups_done === 1 ? 'se entregó' : 'se entregaron'}` : '',
          nums: [liveNum(b.pickups.length, b.pickups.length === 1 ? 'pendiente' : 'pendientes', b.pickups.length ? 'is-warn' : '')],
          body: b.pickups.length ? html`<div class="list flat">${b.pickups.map(pickupItem)}</div>` : html`<p class="muted">No queda ninguna por entregar.</p>`,
        }) : ''}
        ${b.maintenance.length || b.maintenance_done ? liveCard({
          key: 'maintenance', cls: b.maintenance.some((m) => m.urgency === 3) ? 'has-late' : '', icon: cardIcon('wrench', 'is-warn'), title: 'Mantenimiento',
          meta: b.maintenance_done ? `${b.maintenance_done} ${b.maintenance_done === 1 ? 'resuelta' : 'resueltas'} hoy` : '',
          nums: [
            b.maintenance.some((m) => m.urgency === 3) ? liveNum(b.maintenance.filter((m) => m.urgency === 3).length, b.maintenance.filter((m) => m.urgency === 3).length === 1 ? 'urgente' : 'urgentes', 'is-danger') : '',
            liveNum(b.maintenance.length, b.maintenance.length === 1 ? 'abierta' : 'abiertas', b.maintenance.length ? 'is-warn' : ''),
          ],
          body: b.maintenance.length ? html`<div class="list flat">${b.maintenance.map((m) => html`<a class="item ${m.urgency === 3 ? 'alert-item is-urgent' : ''}" href="#/maintenance/${m.id}">
            <span class="item-icon ${m.urgency === 3 ? 'is-danger' : ''}">${icon((KINDS[m.kind] || KINDS.other).icon)}</span>
            <span class="item-main"><strong>${(KINDS[m.kind] || KINDS.other).label} · ${m.place}</strong>
              <span class="item-sub">${[m.status === 'on_the_way' ? `Va ${m.taken_by_name}` : 'Pendiente', timeAgo(m.created_at)].join(' · ')}</span></span>
            <span class="tag ${URGENCY[m.urgency]?.cls || ''}">${URGENCY[m.urgency]?.label}</span>
          </a>`)}</div>` : html`<p class="muted">No hay solicitudes abiertas.</p>`,
        }) : ''}
        ${b.rooms.length || b.rooms_pending ? liveCard({
          key: 'rooms', icon: cardIcon('room', 'is-rooms'), title: 'Reservas de hoy',
          meta: b.rooms_pending ? `${b.rooms_pending} ${b.rooms_pending === 1 ? 'espera' : 'esperan'} aprobación` : '',
          nums: [liveNum(b.rooms.length, 'hoy')],
          body: b.rooms.length ? html`<div class="list flat">${b.rooms.map((r) => html`<a class="item" href="#/rooms/${r.id}">
            <span class="item-icon">${icon('room')}</span>
            <span class="item-main"><strong>${r.purpose}</strong>
              <span class="item-sub">${fmtTime(r.start_time)} – ${fmtTime(r.end_time)} · ${r.created_by_name}</span></span>
          </a>`)}</div>` : html`<p class="muted">No hay reservas hoy.</p>`,
        }) : ''}
      </div>
      <p class="hint">Toca una tarjeta para ver sus detalles; se actualiza sola y se queda abierta.</p>
      </div>
    </div>`);
    el.querySelector('.live-board').addEventListener('toggle', (e) => {
      const key = e.target.dataset?.card;
      if (!key) return;
      if (e.target.open) openCards.add(key);
      else openCards.delete(key);
    }, true);
    // The banner opens or closes what needs attention.
    const showAttention = (open) => {
      if (open) openCards.add('attention');
      else openCards.delete('attention');
      render();
      if (open) document.getElementById('live-attention')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    };
    $('[data-live-hero]', el)?.addEventListener('click', () => showAttention(!openCards.has('attention')));
    for (const t of el.querySelectorAll('[data-jump]')) {
      t.addEventListener('click', () => {
        if (t.dataset.jump === 'live-attention') {
          if (attention.length) showAttention(true);
          return;
        }
        const target = document.getElementById(t.dataset.jump);
        if (!target) return;
        if (target.tagName === 'DETAILS') target.open = true;
        target.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    }
    bindTools(el, render, () => alarmKeys(b));
    ringFor(alarmKeys(b));
  }

  async function load() {
    const b = await liveBoard();
    if (!isCurrent()) return;
    board = b;
    render();
  }

  await load();
  keepFresh(ctx, load);
}

// ---- En vivo › one turn: everything about it --------------------------------------------------

/** "las 9:05 a. m." or "la 1:05 p. m." */
const hourText = (ts) => {
  const t = at(ts);
  return `${/^1:/.test(t) ? 'la' : 'las'} ${t}`;
};

/** A sentence ends with one period, also after "p. m.". */
const sentence = (parts) => parts.filter(Boolean).map((x) => (x.endsWith('.') ? x : `${x}.`)).join(' ');

/** What is happening now, in a sentence or two. */
function liveNow(t) {
  const s = t.service_name;
  switch (t.status) {
    case 'waiting':
      return sentence([`En fila desde ${hourText(t.created_at)}${t.position ? `: es el turno ${t.position}` : ''}`]);
    case 'called':
      return sentence([`Lo llamaron a ${hourText(t.called_at)}`, 'Falta que el maestro lo envíe']);
    case 'sent':
      return sentence([`Salió del salón a ${hourText(t.sent_at)} hacia ${s}`]);
    case 'arrived':
      return sentence([`Está en ${s} desde ${hourText(t.arrived_at)}`, t.handled_by_name && `Lo atiende ${t.handled_by_name}`]);
    case 'on_the_way':
      return sentence([`${t.handled_by_name || s} va ${t.service_mode === 'support' ? 'en camino' : 'al salón'} desde ${hourText(t.on_the_way_at)}`]);
    case 'returning':
      return sentence([`Va de regreso al salón desde ${hourText(t.returning_at)}`]);
    case 'done':
      return sentence([`Terminó a ${hourText(t.closed_at)}: ${outcomeLabel(t).toLowerCase()}`]);
    case 'cancelled':
      return sentence([`Se canceló a ${hourText(t.closed_at)}${t.closed_by_name ? ` (lo canceló ${t.closed_by_name})` : ''}`]);
    default:
      return '';
  }
}

/** How long it waited in line, was attended and (a student) was out of the room; until now while it lasts. */
function liveTimes(t) {
  const visit = t.service_mode === 'visit';
  const end = t.closed_at || new Date().toISOString();
  const started = t.called_at || t.on_the_way_at || t.arrived_at;
  const careFrom = visit ? t.arrived_at : t.on_the_way_at;
  const out = visit ? t.sent_at || t.arrived_at : null;
  return [
    [minutesBetween(t.created_at, started || end), t.status === 'waiting' ? 'En fila' : 'Esperó en fila'],
    careFrom ? [minutesBetween(careFrom, (visit && t.returning_at) || end), visit ? `En ${t.service_name}` : 'Atención'] : null,
    out ? [minutesBetween(out, end), 'Fuera del salón'] : null,
  ]
    .filter(Boolean)
    .map(([m, label]) => [minutesText(m), label])
    .filter(([value]) => value);
}

/** Everything about the turn, the teacher's note too. */
function liveFacts(t) {
  const support = t.service_mode === 'support';
  const open = isLiveOpen(t);
  const level = t.level > t.severity ? ` · subió a ${SEVERITY[t.level].label} por la espera` : '';
  return html`<div class="facts" data-facts>
    ${t.details_hidden
      ? html`<p class="status-note info">${icon('shield', 16)} <span>El motivo, la nota y cómo terminó solo los ven quien atiende el servicio, quien pidió el turno y quien tiene «Ver el detalle de los turnos».</span></p>`
      : html`${support ? '' : fact('Motivo', t.reason)}
        ${support ? fact('Detalle', t.note) : fact('Nota del maestro', t.note || 'No dejó nota')}`}
    ${fact('Gravedad', `${(SEVERITY[t.severity] || SEVERITY[1]).label}${level}`)}
    ${support ? fact('Dónde', placeText(t.room)) : fact('Salón', t.room)}
    ${fact('Pidió', `${t.created_by_name} · ${fmtDateTime(t.created_at)}`)}
    ${!support && t.teacher_name && t.teacher_name !== t.created_by_name ? fact(open ? 'Ahora está con' : 'Estaba con', t.teacher_name) : ''}
    ${fact(open ? 'Atiende' : 'Atendió', t.handled_by_name)}
    ${t.status === 'done' ? fact('Cómo terminó', outcomeLabel(t)) : ''}
    ${t.status === 'cancelled' ? fact('Lo canceló', t.closed_by_name) : ''}
    ${fact('Qué se hizo', t.resolution)}
    ${t.out_of_order ? fact('Orden', 'Se atendió antes que otros turnos de la fila') : ''}
  </div>`;
}

/**
 * Every step, in order, with who did it and when. While the turn is open, the steps still to come are grey; not
 * getting there (or back) in time is a red step.
 */
function liveSteps(t) {
  const s = t.service_name;
  const steps = t.service_mode === 'visit'
    ? [
        ['Pedido', t.created_by_name, t.created_at],
        ['Lo llamaron', t.called_at && t.handled_by_name, t.called_at],
        ['Salió del salón', t.sent_at && t.teacher_name, t.sent_at],
        [`No llegó a tiempo a ${s}`, null, t.late_at, 'is-late'],
        [`Llegó a ${s}`, null, t.arrived_at],
        ['Regresa al salón', null, t.returning_at],
        ['No llegó a tiempo al salón', null, t.return_late_at, 'is-late'],
      ]
    : [
        ['Pedido', t.created_by_name, t.created_at],
        [`${s} va ${t.service_mode === 'support' ? 'en camino' : 'al salón'}`, t.on_the_way_at && t.handled_by_name, t.on_the_way_at],
      ];
  const open = isLiveOpen(t);
  const last = steps.reduce((n, step, i) => (step[2] ? i : n), 0);
  const shown = steps.filter((step, i) => step[2] || (open && !step[3] && i > last));
  if (t.status === 'done') shown.push([outcomeLabel(t), t.closed_by_name, t.closed_at]);
  if (t.status === 'cancelled') shown.push(t.outcome === 'expired' ? ['Lo cerró el sistema: terminó el horario escolar y no se tomó el turno', null, t.closed_at, 'is-cancelled'] : ['Cancelado', t.closed_by_name, t.closed_at, 'is-cancelled']);
  return html`<ol class="timeline steps" data-steps>
    ${shown.map(([label, name, ts, cls = '']) => html`<li class="${ts ? 'is-done' : ''} ${cls}"><strong>${label}</strong>${name ? ` · ${name}` : ''}
      ${ts ? html`<small>${at(ts)} · ${timeAgo(ts)}</small>` : ''}</li>`)}
  </ol>`;
}

/**
 * En vivo › a turn (tapping it on the board, in «Fuera del salón ahora» or in a service's day): who, what is happening
 * now, how long it took, every detail (also the teacher's note) and every step with its time. It refreshes by itself.
 */
// ---- Resumen del día › a service's turns of that day ----------------------------------------------

/** #/summary/2026-11-03/service/3: each turn of that day, as in En vivo; each one opens with everything about it. */
export async function summaryServiceView({ el, params, setTitle }) {
  const [day, id] = [params[0], Number(params[1])];
  const [services, turns] = await Promise.all([servicesOverview(), dayTurns(id, day)]);
  const s = services.find((x) => x.id === id);
  if (!s) {
    el.innerHTML = String(html`<div class="card">${empty('pulse', 'No se encontró el servicio.', '')}</div>`);
    return;
  }
  setTitle(s.name);
  const open = turns.filter(isLiveOpen);
  const done = turns.filter((t) => !isLiveOpen(t));
  const finished = done.filter((t) => t.status === 'done');
  el.innerHTML = String(html`<div class="stack">
    <h2 class="capitalize summary-sub">${fmtLongDate(day)}</h2>
    <div class="stats">
      ${tile(turns.length, 'Pedidos')}
      ${tile(finished.length, s.mode === 'support' ? 'Resueltos' : 'Atendidos')}
      ${tile(done.length - finished.length, 'Cancelados o sin atender')}
    </div>
    ${open.length ? html`<section class="section">
        <h3 class="section-title">En curso <span class="count warn">${open.length}</span></h3>
        <div class="list">${open.map((t) => dayTurn(t, s))}</div>
      </section>` : ''}
    <section class="section">
      <h3 class="section-title">Turnos del día <span class="count">${done.length}</span></h3>
      ${done.length ? html`<div class="list">${done.map((t) => dayTurn(t, s))}</div>` : html`<p class="muted pad">No hubo turnos ese día.</p>`}
    </section>
    <p class="hint">Cada turno dice su motivo, quién lo pidió, quién lo atendió y la hora de cada paso. Toca uno para ver todo, también la nota del maestro.</p>
    <a class="btn btn-ghost btn-block" href="#/summary/${day}">${icon('back', 18)} Volver al resumen</a>
  </div>`);
}

export async function liveTurnView(ctx) {
  const { el, params, isCurrent } = ctx;
  const id = Number(params[0]);

  async function load() {
    const [t, events] = await Promise.all([getLiveTurn(id), turnEvents(id).catch(() => [])]);
    if (!isCurrent()) return;
    const support = t.service_mode === 'support';
    const open = isLiveOpen(t);
    const late = isLate(t);
    const status = statusTag(t);
    const sev = SEVERITY[t.level] || SEVERITY[t.severity] || SEVERITY[1];
    const timed = TIMED.includes(t.status) && t.due_at;
    const flags = [
      t.late_at && t.arrived_at ? `Tardó en llegar a ${t.service_name}.` : null,
      t.return_late_at && !late ? 'Tardó en regresar al salón.' : null,
    ].filter(Boolean);
    el.innerHTML = String(html`<div class="stack" data-live-turn-view="${t.id}">
      <section class="card stack alert-head ${late || (open && t.level === 4) ? 'is-urgent' : ''} ${t.status === 'done' ? 'is-ok' : ''}">
        <p class="alert-kind">${icon(support ? 'wrench' : 'pulse', 18)} ${t.service_name} · <span class="tag ${status.cls}" data-status>${status.label}</span></p>
        ${support
          ? html`<h2>${t.reason || 'Pedido de ayuda'}${t.room ? html` <span class="muted">· ${placeText(t.room)}</span>` : ''}</h2>`
          : html`<h2>${t.student_name} <span class="muted">· ${t.group_name}</span></h2>`}
        <p data-now>${liveNow(t)}</p>
        <div class="chips"><span class="tag ${sev.cls}" data-severity>${sev.label}</span>${open && t.level > t.severity ? html`<span class="tag">Sube por la espera</span>` : ''}</div>
        ${timed ? html`<p class="turn-timer ${late ? 'is-late' : ''}" data-due="${t.due_at}">${countdown(t.due_at)}</p>` : ''}
        ${tripBar(t)}
        ${late ? html`<p class="status-note danger">${icon('alert', 16)} ${support
          ? `No llegó a tiempo: se avisó a ${t.service_name} y a quien lo pidió.`
          : `No llegó a tiempo: se avisó a ${t.service_name}, al maestro y a Seguridad.`}</p>` : ''}
        ${flags.map((f) => html`<p class="status-note warn" data-flag>${icon('alert', 16)} ${f}</p>`)}
      </section>
      <div class="stats" data-times>${liveTimes(t).map(([value, label]) => tile(value, label))}</div>
      <section class="card stack">
        <h2 class="card-title">${icon('list')} Detalles</h2>
        ${liveFacts(t)}
      </section>
      <section class="card stack">
        <h2 class="card-title">${icon('clock')} Paso a paso</h2>
        ${liveSteps(t)}
      </section>
      ${changesSection(events)}
      <a class="btn btn-secondary btn-block" href="#/live/service/${t.service_id}">${icon('list', 18)} Todos los turnos de hoy de ${t.service_name}</a>
      <a class="btn btn-ghost btn-block" href="#/live">${icon('back', 18)} Todo En vivo</a>
      <p class="hint live-stamp"><span class="live-dot" aria-hidden="true"></span> Se actualiza solo. Última vez: ${fmtTime(new Date())}</p>
    </div>`);
  }

  await load();
  keepFresh(ctx, load);
  tickCountdowns(ctx);
}

// ---- En vivo › pantalla grande ----------------------------------------------------------------

const TV_PAGE_SECONDS = 15;

/** The first page of the big screen: who is out of their room, by group; relief requests and today's pickups. */
function tvSummary(v, out) {
  const quiet = !out.length && !v.relief.length && !v.pickups.length;
  return html`<div class="stack">
    ${quiet ? html`<div class="card">${empty('check', 'Todo tranquilo', 'Nadie está fuera del salón ahora.')}</div>` : ''}
    ${outSection(out)}
    ${liveSection('Piden relevo', v.relief, reliefItem, { danger: true })}
    ${liveSection('Salidas de hoy', v.pickups, pickupItem)}
  </div>`;
}

/**
 * En vivo for a TV in the office: big letters, without the app's bars. The summary, then each service, one after
 * the other by itself (it can be paused or a page chosen). The screen stays on while it's open.
 */
export async function liveTvView(ctx) {
  const { el, isCurrent, onLeave } = ctx;
  let board = null;
  let loadedAt = new Date();
  let page = 0;
  let paused = false;
  let lock = null;

  const stayAwake = async () => {
    try {
      lock = (await navigator.wakeLock?.request('screen')) || null;
    } catch {
      lock = null;
    }
  };
  const onVisible = () => {
    if (document.visibilityState === 'visible') stayAwake();
  };
  const turnPage = setInterval(() => {
    if (board && !paused && isCurrent()) {
      page += 1;
      render();
    }
  }, TV_PAGE_SECONDS * 1000);
  const clock = setInterval(() => {
    const c = $('[data-tv-clock]', el);
    if (c) c.textContent = fmtTime(new Date());
  }, 10000);
  document.body.classList.add('tv-mode');
  document.addEventListener('visibilitychange', onVisible);
  stayAwake();
  onLeave(() => {
    clearInterval(turnPage);
    clearInterval(clock);
    document.body.classList.remove('tv-mode');
    document.removeEventListener('visibilitychange', onVisible);
    if (lock) lock.release().catch(() => {});
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  });

  function render() {
    const f = liveFilter();
    const v = forFilter(board, f);
    const pages = [{ label: 'Resumen', key: 'summary' }, ...v.services.map((s) => ({ label: s.name, key: String(s.id), service: s }))];
    page %= pages.length;
    const current = pages[page];
    const out = outNow(v);
    const outCount = out.reduce((n, g) => n + g.students.length, 0);
    const late = v.active.filter((t) => t.late).length + v.alerts.length;
    el.innerHTML = String(html`<div class="tv" data-tv>
      <header class="tv-head">
        <img src="${appIcon()}" alt="" width="56" height="56">
        <div class="tv-title"><strong>En vivo</strong><small>${state.me.school.name}${f ? ` · Solo ${filterLabel(f)}` : ''}</small></div>
        <span class="tv-clock" data-tv-clock>${fmtTime(new Date())}</span>
      </header>
      <div class="stats">
        ${tile(v.active.filter((t) => t.status === 'waiting').length, 'En fila')}
        ${tile(v.active.filter((t) => t.status !== 'waiting').length, 'En atención o en camino')}
        ${tile(outCount, 'Fuera del salón')}
        ${tile(late, 'No han llegado', late ? 'stat-danger' : '')}
      </div>
      <div class="quick" data-tv-pages>${pages.map(
        (p, i) => html`<button type="button" class="chip-btn ${i === page ? 'active' : ''}" data-tv-go="${i}" aria-pressed="${i === page}">${p.label}</button>`,
      )}</div>
      <div class="tv-page" data-tv-page="${current.key}">
        ${current.service ? liveService(current.service, { filtered: !!f, link: false }) : tvSummary(v, out)}
      </div>
      <footer class="tv-foot">
        <p class="hint" data-tv-stamp>${paused ? 'En pausa.' : `Cambia cada ${TV_PAGE_SECONDS} segundos.`} Se actualiza solo. Última vez: ${fmtTime(loadedAt)}</p>
        <div class="quick">
          ${soundButton()}
          <button type="button" class="chip-btn" data-tv-pause aria-pressed="${paused}">${paused ? 'Seguir' : 'Pausar'}</button>
          ${document.fullscreenEnabled ? html`<button type="button" class="chip-btn" data-tv-full>${document.fullscreenElement ? 'Salir de pantalla completa' : 'Pantalla completa'}</button>` : ''}
          <a class="chip-btn" href="#/live" data-tv-exit>Salir</a>
        </div>
        ${soundHint()}
      </footer>
    </div>`);
    bindTools(el, render, () => alarmKeys(v));
    for (const b of el.querySelectorAll('[data-tv-go]')) {
      b.addEventListener('click', () => {
        page = Number(b.dataset.tvGo);
        render();
      });
    }
    $('[data-tv-pause]', el)?.addEventListener('click', () => {
      paused = !paused;
      render();
    });
    $('[data-tv-full]', el)?.addEventListener('click', async () => {
      try {
        if (document.fullscreenElement) await document.exitFullscreen();
        else await document.documentElement.requestFullscreen();
      } catch {
        /* the browser said no */
      }
      render();
    });
    ringFor(alarmKeys(v));
  }

  async function load() {
    const b = await liveBoard();
    if (!isCurrent()) return;
    board = b;
    loadedAt = new Date();
    render();
  }

  await load();
  keepFresh(ctx, load);
}
