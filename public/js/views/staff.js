import { dashboard, exportAbsencesXlsx, listClosures, listEmployees, myCoverages, pendingBookings, schoolAbsences } from '../backend.js';
import { $, busy, can, closuresIn, fmtLongDate, html, poll, reportsOwn, schoolCalendar, toDate, todayStr } from '../lib.js';
import { icon } from '../icons.js';
import { state } from '../store.js';
import { absenceList, empty, installHint } from './common.js';
import { approvesBookings, waitingCard } from './rooms.js';
import { coveringSection } from './absences.js';
import { guideHint } from './guide.js';

/** Why there are no classes on a day (the school's days and its closures), or null on a school day. */
function noClassesToday(day, closures) {
  const closed = closuresIn(closures, day)[0];
  if (closed) return closed.name || 'La escuela está cerrada hoy.';
  const weekday = toDate(day).getDay() || 7; // 1 = lunes … 7 = domingo, like school_days
  if (schoolCalendar(state.me.school).school_days.includes(weekday)) return null;
  return weekday === 6 ? 'Es sábado.' : weekday === 7 ? 'Es domingo.' : 'Hoy no es día de clases en esta escuela.';
}

export async function dashboardView({ el, onLeave, isCurrent }) {
  const me = state.me.user;
  const firstName = me.role === 'admin' ? '' : `, ${me.full_name.replace(/^(dra?|sra?|lcda?)\.?\s+/i, '').split(' ')[0]}`;

  const load = async () => {
    const [d, bookings, covering, closures] = await Promise.all([
      dashboard(todayStr()),
      approvesBookings(me) ? pendingBookings(todayStr()).catch(() => []) : [],
      myCoverages(todayStr()).catch(() => []),
      listClosures({ from: todayStr() }).catch(() => []),
    ]);
    if (!isCurrent()) return;
    const c = d.counts;
    const off = noClassesToday(d.today, closures);
    el.innerHTML = String(html`
      <div class="hello">
        <p class="muted capitalize">${fmtLongDate(d.today)}</p>
        <h2>Hola${firstName}</h2>
      </div>
      <div class="stats">
        <a class="stat" href="#today"><strong>${c.today}</strong><span>Ausentes hoy</span></a>
        <a class="stat ${c.uncovered_today ? 'stat-danger' : ''}" href="#today"><strong>${c.uncovered_today}</strong><span>Sin cubrir hoy</span></a>
        <a class="stat ${c.pending ? 'stat-warn' : ''}" href="#pending"><strong>${c.pending}</strong><span>Por confirmar</span></a>
        <a class="stat" href="#upcoming"><strong>${c.upcoming}</strong><span>Próximos 14 días</span></a>
      </div>
      <div data-guide-slot></div>
      <div data-install-slot></div>
      ${waitingCard(bookings)}
      ${coveringSection(covering)}

      <section class="section" id="today">
        <h3 class="section-title">Ausentes hoy</h3>
        ${d.today_list.length
          ? absenceList(d.today_list, { on: d.today })
          : off
            ? empty('calendar', 'Hoy no hay clases', off)
            : empty('check', '¡Todo el personal está presente hoy!', 'No hay ausencias reportadas para hoy.')}
      </section>

      ${d.pending.length
        ? html`<section class="section" id="pending">
            <h3 class="section-title">Por confirmar <span class="count warn">${d.pending.length}</span></h3>
            ${absenceList(d.pending)}
          </section>`
        : ''}

      <section class="section" id="upcoming">
        <h3 class="section-title">Próximas</h3>
        ${d.upcoming.length ? absenceList(d.upcoming) : html`<p class="muted pad">No hay ausencias en los próximos 14 días.</p>`}
      </section>

      <div class="button-row">
        ${reportsOwn(me) || can(me, 'register')
          ? html`<a class="btn btn-secondary" href="#/report">${icon('plus', 18)} ${!reportsOwn(me)
            ? 'Registrar ausencia de un empleado'
            : can(me, 'register') ? 'Registrar una ausencia' : 'Reportar mi ausencia'}</a>`
          : ''}
        <a class="btn btn-ghost" href="#/absences">${icon('list', 18)} Ver todas</a>
        ${can(me, 'summary') ? html`<a class="btn btn-ghost" href="#/summary" data-summary-link>${icon('chart', 18)} Resumen del día</a>` : ''}
      </div>`);

    // In-page anchors must not change the route.
    for (const a of el.querySelectorAll('a[href^="#"]:not([href^="#/"])')) {
      a.addEventListener('click', (e) => {
        e.preventDefault();
        document.getElementById(a.getAttribute('href').slice(1))?.scrollIntoView({ behavior: 'smooth' });
      });
    }
    guideHint($('[data-guide-slot]', el));
    installHint($('[data-install-slot]', el));
  };

  await load();
  const stop = poll(() => document.visibilityState !== 'visible' || load(), 60000);
  const onPush = () => load().catch(() => {});
  window.addEventListener('lah:push', onPush);
  onLeave(() => {
    stop();
    window.removeEventListener('lah:push', onPush);
  });
}

export async function absencesListView({ el, query, isCurrent }) {
  const me = state.me.user;
  const today = todayStr();
  const filters = {
    q: query.get('q') || '',
    status: query.get('status') || 'active',
    // Today first; change the dates to see others.
    from: query.has('from') ? query.get('from') : today,
    to: query.get('to') || '',
    user_id: query.get('user_id') || '',
  };
  const employees = await listEmployees();
  const selected = employees.find((e) => String(e.id) === filters.user_id);

  el.innerHTML = String(html`
    <form class="card filters" data-filters>
      <label class="search">
        ${icon('search', 18)}
        <input name="q" type="search" placeholder="Buscar empleado…" value="${filters.q}" autocomplete="off">
      </label>
      <div class="grid3">
        <label class="field"><span>Estado</span>
          <select name="status">
            ${[
              ['active', 'Activas'],
              ['pending', 'Por confirmar'],
              ['received', 'Recibidas'],
              ['cancelled', 'Canceladas'],
              ['all', 'Todas'],
            ].map(([v, l]) => html`<option value="${v}" ${filters.status === v ? 'selected' : ''}>${l}</option>`)}
          </select>
        </label>
        <label class="field"><span>Desde</span><input type="date" name="from" value="${filters.from}"></label>
        <label class="field"><span>Hasta</span><input type="date" name="to" value="${filters.to}"></label>
      </div>
      ${selected
        ? html`<div class="filter-chip">${icon('user', 16)} ${selected.full_name}
            <button type="button" class="icon-btn" data-clear-user aria-label="Quitar filtro">${icon('x', 16)}</button></div>`
        : ''}
    </form>
    <div class="list-head">
      <p class="muted" data-count></p>
      ${can(me, 'reports') ? html`<button type="button" class="btn btn-ghost btn-sm" data-export>${icon('download', 16)} Exportar (Excel o PDF)</button>` : ''}
    </div>
    <div data-results><div class="loading"><span class="spinner"></span></div></div>`);

  const form = $('[data-filters]', el);
  const results = $('[data-results]', el);
  const count = $('[data-count]', el);
  let seq = 0;

  $('[data-export]', el)?.addEventListener('click', (e) =>
    // What the list shows: the dates, the state, the name typed and the person chosen.
    busy(e.currentTarget, () => exportAbsencesXlsx(state.me.school.code, { ...filters, person: selected?.full_name })),
  );

  async function load() {
    const mySeq = ++seq;
    const url = new URLSearchParams(Object.entries(filters).filter(([, v]) => v !== ''));
    history.replaceState(null, '', `#/absences?${url}`);
    const absences = await schoolAbsences(filters);
    if (mySeq !== seq || !isCurrent()) return;
    count.textContent = `${absences.length} ausencia${absences.length === 1 ? '' : 's'}`;
    results.innerHTML = String(
      absences.length ? absenceList(absences) : empty('search', 'Sin resultados', 'Prueba con otras fechas o filtros.'),
    );
  }

  let debounce;
  form.q.addEventListener('input', () => {
    clearTimeout(debounce);
    debounce = setTimeout(() => {
      filters.q = form.q.value.trim();
      load();
    }, 250);
  });
  for (const name of ['status', 'from', 'to']) {
    form[name].addEventListener('change', () => {
      filters[name] = form[name].value;
      load();
    });
  }
  form.addEventListener('submit', (e) => e.preventDefault());
  $('[data-clear-user]', el)?.addEventListener('click', (e) => {
    filters.user_id = '';
    e.currentTarget.closest('.filter-chip').remove();
    load();
  });

  await load();
}
