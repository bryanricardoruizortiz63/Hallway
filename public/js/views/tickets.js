// Tickets de Soporte IT (see migration 097): every request of a support service is a ticket with its number.
//   * Buscar tickets y reporte: whoever attends the service (and the dirección) finds the tickets of any period by number,
//     problem, who asked, how it ended, who attended, how it came or any word, and downloads the report of what's
//     shown (Excel or PDF): every ticket with its times and what was done, and the totals by problem, person, place and
//     technician.
//   * Ticket manual: for whoever couldn't ask in the app, or something that came another way (an email from a parent,
//     a phone call…). It stays open in the line, or is entered already closed with what was done and how long it took.
//   * Mis tickets: every ticket a person asked for, with what was done.
import { createTicket, downloadXlsx, myTickets, newTeamsKey, saveTeamsLink, servicesOverview, serviceTickets, teamsLink, testTeamsLink, ticketFilesFor, ticketPeople } from '../backend.js';
import { $, busy, can, copyText, dialog, fmtDateTime, html, isAdmin, toast, todayStr } from '../lib.js';
import { SUPABASE_KEY, SUPABASE_URL } from '../config.js';
import { icon } from '../icons.js';
import { go, state } from '../store.js';
import { empty } from './common.js';
import { bars, countBy, fmtMinutes, localDay, rangePicker, sizeBars, slug, tile } from './panels.js';
import { CHANNELS, isOtherReason, MAX_MINUTES, MINUTES_ERROR, minutesText, ticketCard, OUTCOMES, placeText, SEVERITY, SUPPORT_OUTCOMES } from './turns.js';
import { xDate } from '../xlsx.js';

const OPEN = ['waiting', 'called', 'sent', 'arrived', 'on_the_way', 'returning'];
const isOpen = (t) => OPEN.includes(t.status);
const minutesBetween = (a, b) => (a && b ? Math.max(0, Math.round((new Date(b) - new Date(a)) / 60000)) : null);
const average = (xs) => {
  const list = xs.filter((x) => x !== null && x !== undefined);
  return list.length ? list.reduce((s, x) => s + x, 0) / list.length : null;
};
const sum = (xs) => xs.reduce((s, x) => s + (x || 0), 0);
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const clockOf = (iso) => (iso ? new Date(iso).toLocaleTimeString('es-PR', { hour: 'numeric', minute: '2-digit' }) : '');

/** Open, or how it ended. */
export function ticketState(t) {
  if (t.status === 'cancelled') return { key: 'cancelled', label: 'Cancelado', cls: '' };
  if (t.status === 'done') {
    return t.outcome === 'referred'
      ? { key: 'referred', label: SUPPORT_OUTCOMES.referred, cls: 'tag-warn' }
      : { key: 'attended', label: SUPPORT_OUTCOMES[t.outcome] || OUTCOMES[t.outcome] || 'Cerrado', cls: 'tag-ok' };
  }
  const label = {
    waiting: t.received_at ? 'Recibido · en fila' : 'En fila',
    called: 'Que venga a la oficina',
    arrived: 'En la oficina',
    on_the_way: 'Va al salón',
  }[t.status] || 'Abierto';
  return { key: 'open', label, cls: 'tag-warn' };
}

/** How it was attended: someone went, or they came to the office. */
const howAttended = (t) =>
  t.on_the_way_at ? 'Fue al salón'
    : t.called_at || t.arrived_at ? (t.visitor === 'student' ? 'Vino un estudiante a la oficina' : 'Vino a la oficina')
      : t.status === 'done' ? 'Sin visita' : '';

/** Minutes until the first answer (received, someone went, they were asked to come or arrived). */
const firstAnswer = (t) => {
  const firsts = [t.received_at, t.on_the_way_at, t.called_at, t.arrived_at].filter(Boolean).sort();
  return t.entered_by_name ? null : minutesBetween(t.created_at, firsts[0] || (t.status === 'done' ? t.closed_at : null));
};

/** A ticket in a list. */
function ticketItem(t, { requester = true } = {}) {
  const s = ticketState(t);
  return html`<a class="item ${isOpen(t) ? '' : 'is-muted'}" href="#/turns/${t.id}" data-ticket="${t.id}">
    <span class="item-icon ${s.key === 'attended' ? 'is-ok' : ''}">${icon('wrench')}</span>
    <span class="item-main">
      <strong>#${t.ticket_no ?? '—'} · ${t.reason || 'Pedido de ayuda'}</strong>
      <span class="item-sub">${[fmtDateTime(t.created_at), requester ? t.created_by_name : t.service_name, placeText(t.room),
        t.channel && t.channel !== 'app' ? CHANNELS[t.channel] : null].filter(Boolean).join(' · ')}</span>
      ${t.resolution ? html`<span class="item-sub">Se realizó: «${t.resolution}»</span>` : ''}
      <span class="item-tags"><span class="tag ${s.cls}">${s.label}</span>
        ${t.handled_by_name ? html`<span class="tag">${icon('user', 14)} ${t.handled_by_name}</span>` : ''}
        ${t.work_minutes ? html`<span class="tag">${icon('clock', 14)} ${minutesText(t.work_minutes)}</span>` : ''}</span>
    </span>
    ${icon('chevron', 18)}
  </a>`;
}

async function supportService(id) {
  const service = (await servicesOverview()).find((s) => s.id === id);
  if (!service || service.mode !== 'support') throw new Error('No se encontró el servicio.');
  return service;
}

// ---- Buscar tickets y reporte ---------------------------------------------------------------

export async function ticketsView(ctx) {
  const { el, params, isCurrent, setTitle } = ctx;
  const id = Number(params[0]);
  const service = await supportService(id);
  if (!service.serves && !can(state.me.user, 'reports')) throw new Error('Solo quien atiende este servicio y la dirección ven sus tickets.');
  setTitle(`Tickets de ${service.name}`);
  let all = [];
  const f = { text: '', reason: '', who: '', state: '', tech: '', channel: '' };
  const LIMIT = 200;
  // A PDF with every ticket in sections and its photos: more than this is a file too big for a phone.
  const PDF_TICKETS = 150;

  el.innerHTML = String(html`<div class="stack">
    ${service.serves ? html`<a class="btn btn-secondary btn-block" href="#/turns/tickets/${id}/new">${icon('plus', 18)} Registrar un ticket manual</a>` : ''}
    <div data-range></div>
    <section class="card stack" data-filters>
      <h2 class="card-title">${icon('search')} Buscar</h2>
      <label class="field"><span>Número o palabra</span>
        <input type="search" data-f="text" placeholder="Ej. 25, proyector, HDMI, 204…" autocomplete="off"></label>
      <div class="grid2">
        <label class="field"><span>Problema</span><select data-f="reason"></select></label>
        <label class="field"><span>Quién lo pidió</span><select data-f="who"></select></label>
        <label class="field"><span>Estado</span><select data-f="state">
          <option value="">Todos</option><option value="open">Abiertos</option><option value="attended">Resueltos</option>
          <option value="referred">Necesitan seguimiento</option><option value="cancelled">Cancelados</option></select></label>
        <label class="field"><span>Quién atendió</span><select data-f="tech"></select></label>
        <label class="field"><span>Cómo llegó</span><select data-f="channel">
          <option value="">Todos</option>${Object.entries(CHANNELS).map(([k, v]) => html`<option value="${k}">${v}</option>`)}</select></label>
      </div>
      <button type="button" class="btn btn-ghost btn-sm" data-clear hidden>${icon('x', 16)} Quitar los filtros</button>
    </section>
    <div class="stack" data-body></div>
  </div>`);
  const body = $('[data-body]', el);
  // From «Buscar en tu servicio» or the follow-up notice: the whole school year, with what was asked.
  const asked = { text: ctx.query?.get('q') || '', state: ctx.query?.get('state') || '' };
  if (!['', 'open', 'attended', 'referred', 'cancelled'].includes(asked.state)) asked.state = '';
  Object.assign(f, asked);
  $('[data-f="text"]', el).value = f.text;
  $('[data-f="state"]', el).value = f.state;
  const range = rangePicker($('[data-range]', el), f.text || f.state ? 'year' : 'month', () => load());

  const words = (t) => [t.ticket_no, t.reason, t.note, t.resolution, t.room, t.created_by_name, t.handled_by_name, t.entered_by_name]
    .filter((x) => x !== null && x !== undefined).join(' ').toLowerCase();
  const fold = (s) => String(s).normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  const filtered = () => all.filter((t) => {
    if (f.text) {
      const q = fold(f.text.trim().replace(/^#/, ''));
      if (/^\d+$/.test(q) ? !(String(t.ticket_no) === q || fold(words(t)).includes(q)) : !fold(words(t)).includes(q)) return false;
    }
    if (f.reason && (t.reason || 'Sin problema') !== f.reason) return false;
    if (f.who && t.created_by_name !== f.who) return false;
    if (f.state && ticketState(t).key !== f.state) return false;
    if (f.tech && (t.handled_by_name || '') !== f.tech) return false;
    if (f.channel && (t.channel || 'app') !== f.channel) return false;
    return true;
  });

  const options = (key, values, label = (v) => v) => {
    const select = $(`[data-f="${key}"]`, el);
    const list = [...new Set(values.filter(Boolean))].sort((a, b) => String(a).localeCompare(String(b), 'es'));
    if (f[key] && !list.includes(f[key])) f[key] = '';
    select.innerHTML = String(html`<option value="">Todos</option>${list.map((v) => html`<option value="${v}" ${v === f[key] ? 'selected' : ''}>${label(v)}</option>`)}`);
  };

  function summary(rows) {
    const live = rows.filter((t) => t.status !== 'cancelled');
    const closed = live.filter((t) => t.status === 'done');
    return {
      total: live.length,
      attended: closed.filter((t) => t.outcome !== 'referred').length,
      referred: closed.filter((t) => t.outcome === 'referred').length,
      open: live.filter(isOpen).length,
      cancelled: rows.length - live.length,
      minutes: sum(closed.map((t) => t.work_minutes)),
      avgWork: average(closed.map((t) => t.work_minutes)),
      avgAnswer: average(live.map(firstAnswer)),
      avgTotal: average(closed.map((t) => minutesBetween(t.created_at, t.closed_at))),
      people: new Set(live.map((t) => t.created_by_name)).size,
      manual: live.filter((t) => t.entered_by_name).length,
    };
  }

  function render() {
    const rows = filtered();
    const on = Object.values(f).some(Boolean);
    $('[data-clear]', el).hidden = !on;
    if (!all.length) {
      body.innerHTML = String(html`<div class="card">${empty('wrench', 'Sin tickets en este período', 'Elige otras fechas.')}</div>`);
      return;
    }
    const x = summary(rows);
    const live = rows.filter((t) => t.status !== 'cancelled');
    body.innerHTML = String(html`
      <div class="stats">
        ${tile(x.total, 'Tickets')}
        ${tile(x.attended, 'Resueltos')}
        ${tile(x.referred, 'Seguimiento', x.referred ? 'stat-warn' : '')}
        ${tile(x.open, 'Abiertos', x.open ? 'stat-warn' : '')}
      </div>
      <div class="stats">
        ${tile(fmtMinutes(x.minutes || null), 'Tiempo de trabajo')}
        ${tile(fmtMinutes(x.avgWork), 'Trabajo por ticket')}
        ${tile(fmtMinutes(x.avgAnswer), 'Primera respuesta')}
        ${tile(x.people, 'Personas')}
      </div>
      <section class="card stack">
        <h2 class="card-title">${icon('download')} Reporte</h2>
        <p class="muted">${on ? 'Con los filtros de arriba: ' : ''}${plural(rows.length, 'ticket', 'tickets')} del ${xDateText(range().from)} al ${xDateText(range().to)}.
          Cada ticket con su número, quién lo pidió, cómo llegó, el problema, quién atendió, a qué hora se trabajó, cuánto
          tomó y qué se realizó; y los totales por problema, persona, lugar y quién atendió.</p>
        <button type="button" class="btn btn-primary btn-block" data-export ${rows.length ? '' : 'disabled'}>${icon('download', 18)} Descargar el reporte (Excel o PDF)</button>
      </section>
      <section class="section" data-results>
        <h3 class="section-title">${on ? 'Resultados' : 'Tickets del período'} <span class="count">${rows.length}</span></h3>
        ${rows.length
          ? html`<div class="list">${[...rows].reverse().slice(0, LIMIT).map((t) => ticketItem(t))}</div>
            ${rows.length > LIMIT ? html`<p class="hint">Se ven los ${LIMIT} más recientes. El reporte trae los ${rows.length}.</p>` : ''}`
          : html`<div class="card">${empty('search', 'Ningún ticket coincide', 'Cambia o quita los filtros.')}</div>`}
      </section>
      ${bars('Problemas', 'list', countBy(live, (t) => t.reason || 'Sin problema'))}
      ${bars('Quién pide más', 'users', countBy(live, (t) => t.created_by_name).slice(0, 10))}
      ${bars('Lugares con más tickets', 'school', countBy(live, (t) => placeText(t.room)).slice(0, 10))}
      ${bars('Quién atendió', 'user', countBy(live, (t) => t.handled_by_name))}
      ${bars('Minutos de trabajo por problema', 'clock', sumBy(live, (t) => t.reason || 'Sin problema', (t) => t.work_minutes),
        { format: (v) => fmtMinutes(v) })}`);
    sizeBars(body);
    $('[data-export]', body)?.addEventListener('click', (e) => busy(e.currentTarget, () => exportReport(rows)));
  }

  function exportReport(rows) {
    const r = range();
    const x = summary(rows);
    const live = rows.filter((t) => t.status !== 'cancelled');
    const filters = [
      f.text && `Búsqueda: ${f.text}`, f.reason && `Problema: ${f.reason}`, f.who && `Pidió: ${f.who}`,
      f.state && `Estado: ${$('[data-f="state"]', el).selectedOptions[0].textContent}`, f.tech && `Atendió: ${f.tech}`,
      f.channel && `Llegó por: ${CHANNELS[f.channel]}`,
    ].filter(Boolean);
    const group = (keyOf) => {
      const m = new Map();
      for (const t of live) {
        const k = keyOf(t) || '—';
        const g = m.get(k) || { n: 0, done: 0, follow: 0, open: 0, minutes: 0, last: null };
        g.n++;
        if (t.status === 'done' && t.outcome !== 'referred') g.done++;
        if (t.outcome === 'referred') g.follow++;
        if (isOpen(t)) g.open++;
        g.minutes += t.work_minutes || 0;
        if (!g.last || t.created_at > g.last) g.last = t.created_at;
        m.set(k, g);
      }
      return [...m].sort((a, b) => b[1].n - a[1].n || String(a[0]).localeCompare(String(b[0]), 'es'));
    };
    const groupSheet = (name, header, keyOf) => ({
      name,
      columns: [{ header, width: 28 }, { header: 'Tickets', width: 9 }, { header: 'Resueltos', width: 10 },
        { header: 'Seguimiento', width: 12 }, { header: 'Abiertos', width: 9 }, { header: 'Minutos de trabajo', width: 12 },
        { header: 'Último', width: 12 }],
      rows: group(keyOf).map(([k, g]) => [k, g.n, g.done, g.follow, g.open, g.minutes, xDate(localDay(g.last))]),
    });
    const summarySheet = {
      name: 'Resumen',
        columns: [{ header: 'Dato', width: 36 }, { header: 'Valor', width: 30 }],
        rows: [
          ['Servicio', service.name], ['Desde', xDate(r.from)], ['Hasta', xDate(r.to)],
          ['Filtros', filters.join(' · ') || 'Ninguno'],
          ['Tickets', x.total], ['Resueltos', x.attended], ['Necesitan seguimiento', x.referred], ['Abiertos', x.open],
          ['Cancelados', x.cancelled], ['Registrados a mano', x.manual], ['Personas que pidieron ayuda', x.people],
          ['Tiempo de trabajo total (min)', x.minutes], ['Tiempo de trabajo por ticket (min)', round(x.avgWork)],
          ['Primera respuesta promedio (min)', round(x.avgAnswer)], ['De que se pidió a que se cerró, promedio (min)', round(x.avgTotal)],
        ],
    };
    const groupSheets = [
      groupSheet('Por problema', 'Problema', (t) => t.reason || 'Sin problema'),
      groupSheet('Por persona', 'Persona', (t) => t.created_by_name),
      groupSheet('Por lugar', 'Lugar', (t) => placeText(t.room)),
      groupSheet('Por quién atendió', 'Atendió', (t) => t.handled_by_name || 'Sin atender'),
    ];
    return downloadXlsx(`tickets_${slug(service.name)}_${r.from}_${r.to}.xlsx`, [
      summarySheet,
      {
        name: 'Tickets',
        columns: [
          { header: 'Ticket', width: 8 }, { header: 'Fecha', width: 11 }, { header: 'Hora', width: 10 },
          { header: 'Pidió', width: 24 }, { header: 'Cómo llegó', width: 16 }, { header: 'Lo registró', width: 20 },
          { header: 'Dónde', width: 14 }, { header: 'Problema', width: 22 }, { header: 'Detalle', width: 36, wrap: true },
          { header: 'Gravedad', width: 10 }, { header: 'Estado', width: 20 }, { header: 'Cómo se atendió', width: 22 },
          { header: 'Atendió', width: 22 }, { header: 'Primera respuesta (min)', width: 12 }, { header: 'Se trabajó', width: 18 },
          { header: 'Tiempo de trabajo (min)', width: 12 }, { header: 'Qué se realizó', width: 44, wrap: true },
          { header: 'Cerrado', width: 18 }, { header: 'Cerró', width: 22 }, { header: 'Por qué se canceló', width: 30, wrap: true },
        ],
        rows: rows.map((t) => [
          t.ticket_no, xDate(localDay(t.created_at)), clockOf(t.created_at), t.created_by_name, CHANNELS[t.channel || 'app'],
          t.entered_by_name, placeText(t.room), t.reason, t.note, SEVERITY[t.severity]?.label, ticketState(t).label,
          howAttended(t), t.handled_by_name, firstAnswer(t), t.started_at ? fmtDateTime(t.started_at) : null, t.work_minutes,
          t.resolution, t.closed_at ? fmtDateTime(t.closed_at) : null, t.closed_by_name,
          t.status === 'cancelled' ? t.cancel_reason : null,
        ]),
      },
      ...groupSheets,
    ], {
      title: `Tickets de ${service.name}`,
      details: [`Del ${xDateText(r.from)} al ${xDateText(r.to)}`, ...filters].join(' · '),
      from: r.from,
      to: r.to,
      items: rows.length,
    }, {
      // The PDF: the summary and the totals as tables, then each ticket in sections, with its photos.
      tables: [summarySheet, ...groupSheets],
      cardsHeading: 'Detalle de cada ticket',
      cards: async () => {
        if (rows.length > PDF_TICKETS) {
          throw new Error(`Son ${rows.length} tickets: demasiados para un PDF con fotos. Descárgalo en Excel, o elige menos fechas o un filtro.`);
        }
        const files = await ticketFilesFor(rows.map((t) => t.id));
        return [...rows].reverse().map((t) => ticketCard({ ...t, service_name: service.name }, files.get(t.id) || []));
      },
    });
  }

  for (const input of el.querySelectorAll('[data-f]')) {
    input.addEventListener(input.tagName === 'INPUT' ? 'input' : 'change', () => {
      f[input.dataset.f] = input.value;
      render();
    });
  }
  $('[data-clear]', el).addEventListener('click', () => {
    for (const k of Object.keys(f)) f[k] = '';
    for (const input of el.querySelectorAll('[data-f]')) input.value = '';
    render();
  });

  async function load() {
    const r = range();
    body.innerHTML = String(html`<div class="card"><p class="muted">Cargando…</p></div>`);
    const rows = await serviceTickets(id, r.from, r.to);
    if (!isCurrent()) return;
    all = rows;
    options('reason', all.map((t) => t.reason || 'Sin problema'));
    options('who', all.map((t) => t.created_by_name));
    options('tech', all.map((t) => t.handled_by_name));
    render();
  }
  await load();
}

const round = (n) => (n === null ? null : Math.round(n));
const xDateText = (d) => d.split('-').reverse().join('/');

/** [{ label, value }] adding up a value by key, biggest first. */
function sumBy(list, keyOf, valueOf) {
  const m = new Map();
  for (const x of list) {
    const v = valueOf(x) || 0;
    if (!v) continue;
    m.set(keyOf(x), (m.get(keyOf(x)) || 0) + v);
  }
  return [...m].map(([label, value]) => ({ label, value })).sort((a, b) => b.value - a.value);
}

// ---- Ticket manual --------------------------------------------------------------------------

/** «2026-11-30T09:05» of this phone's clock. */
function localInput(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${todayStr(d)}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

export async function manualTicketView(ctx) {
  const { el, params } = ctx;
  const id = Number(params[0]);
  const service = await supportService(id);
  if (!service.serves) throw new Error(`Solo quien atiende ${service.name} registra tickets a mano.`);
  const people = await ticketPeople(id);

  el.innerHTML = String(html`<form class="stack" data-form novalidate>
    <p class="hint">Para quien no pudo pedirlo en la app o algo que llegó de otra forma (un correo de un padre, una llamada…).
      Queda con su número, quién lo registró y cuándo, igual que los demás.</p>
    <section class="card stack">
      <h2 class="card-title">${icon('user')} ¿Para quién?</h2>
      <label class="field"><span>Persona</span><select name="requester" required>
        <option value="">Elige…</option>
        ${people.map((p) => html`<option value="${p.id}" data-room="${p.room || ''}">${p.name}${p.position ? ` · ${p.position}` : ''}</option>`)}
        <option value="other">Otra persona (padre, visitante…)</option>
      </select></label>
      <label class="field" data-name hidden><span>Nombre</span>
        <input name="name" maxlength="80" placeholder="Ej. Madre de Juan Pérez (5-2)" autocomplete="off"></label>
    </section>
    <section class="card stack">
      <h2 class="card-title">${icon('chat')} ¿Cómo llegó?</h2>
      <div class="chips" role="radiogroup" aria-label="Cómo llegó">
        ${['email', 'phone', 'in_person', 'other'].map((k) => html`<label class="chip"><input type="radio" name="channel" value="${k}"><span>${CHANNELS[k]}</span></label>`)}
      </div>
      <label class="field"><span>¿Cuándo pasó?</span>
        <input type="datetime-local" name="at" value="${localInput()}" max="${localInput()}"></label>
    </section>
    <section class="card stack">
      <h2 class="card-title">${icon('wrench')} ¿Qué pasa?</h2>
      ${service.reasons.length
        ? html`<div class="chips" role="radiogroup" aria-label="Problema">${service.reasons.map((r) => html`<label class="chip"><input type="radio" name="reason" value="${r}"><span>${r}</span></label>`)}</div>`
        : ''}
      <label class="field"><span data-note-label>Detalle <em class="optional">opcional</em></span>
        <textarea name="note" rows="3" maxlength="500" placeholder="Ej. Escribió que no puede entrar a la plataforma"></textarea></label>
      <label class="field"><span>¿Dónde? <em class="optional">opcional</em></span>
        <input name="room" maxlength="40" placeholder="Ej. 204, Biblioteca" autocomplete="off"></label>
      <div class="chips sev-chips" role="radiogroup" aria-label="Gravedad">
        ${[1, 2, 3, 4].map((n) => html`<label class="chip sev-${n}"><input type="radio" name="severity" value="${n}" ${n === 1 ? 'checked' : ''}><span>${SEVERITY[n].label}</span></label>`)}
      </div>
    </section>
    <section class="card stack">
      <h2 class="card-title">${icon('check')} ¿Cómo está?</h2>
      <div class="choices">
        <label class="choice"><input type="radio" name="outcome" value="" checked><span><strong>Sigue abierto</strong><small>Entra a la fila de ${service.name}</small></span></label>
        <label class="choice"><input type="radio" name="outcome" value="attended"><span><strong>Ya se resolvió</strong><small>Se registra cerrado, con lo que se realizó</small></span></label>
        <label class="choice"><input type="radio" name="outcome" value="referred"><span><strong>Necesita seguimiento</strong><small>Se registra cerrado como pendiente</small></span></label>
      </div>
      <div class="stack" data-closed hidden>
        <label class="field"><span>¿Qué se realizó?</span>
          <textarea name="resolution" rows="4" maxlength="1000" placeholder="Ej. Se restableció la contraseña y se le envió por correo"></textarea></label>
        <label class="field"><span>¿Cuánto tiempo tomó? (minutos)</span>
          <input name="minutes" type="number" inputmode="numeric" min="1" max="${MAX_MINUTES}" placeholder="Ej. 20"></label>
      </div>
    </section>
    <button class="btn btn-primary btn-block btn-lg" type="submit">${icon('send')} Registrar ticket</button>
  </form>`);

  const form = $('[data-form]', el);
  form.requester.addEventListener('change', () => {
    const other = form.requester.value === 'other';
    $('[data-name]', el).hidden = !other;
    const room = form.requester.selectedOptions[0]?.dataset.room;
    if (!other && room && !form.room.value) form.room.value = room;
  });
  for (const input of form.querySelectorAll('[name=reason]')) {
    input.addEventListener('change', () => {
      const other = isOtherReason(input.value);
      $('[data-note-label]', el).innerHTML = String(other ? html`¿Cuál es el problema?` : html`Detalle <em class="optional">opcional</em>`);
    });
  }
  for (const input of form.querySelectorAll('[name=outcome]')) {
    input.addEventListener('change', () => {
      $('[data-closed]', el).hidden = !form.querySelector('[name=outcome]:checked').value;
    });
  }
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    busy(form.querySelector('[type=submit]'), async () => {
      const requester = form.requester.value;
      if (!requester) throw new Error('Elige para quién es el ticket.');
      if (requester === 'other' && !form.name.value.trim()) throw new Error('Escribe el nombre de la persona.');
      const channel = form.querySelector('[name=channel]:checked')?.value;
      if (!channel) throw new Error('Elige cómo llegó el pedido.');
      const reason = form.querySelector('[name=reason]:checked')?.value || '';
      if (service.reasons.length && !reason) throw new Error('Elige qué pasa.');
      if (isOtherReason(reason) && !form.note.value.trim()) throw new Error('Escribe cuál es el problema.');
      const outcome = form.querySelector('[name=outcome]:checked').value;
      const minutes = Number(form.minutes.value);
      if (outcome) {
        if (!form.resolution.value.trim()) throw new Error('Escribe qué se realizó.');
        if (!Number.isInteger(minutes) || minutes < 1 || minutes > MAX_MINUTES) throw new Error(MINUTES_ERROR);
      }
      const at = form.at.value ? new Date(form.at.value) : new Date();
      if (Number.isNaN(at.getTime())) throw new Error('La fecha no es válida.');
      if (at > new Date(Date.now() + 5 * 60000)) throw new Error('La fecha no puede ser en el futuro.');
      const t = await createTicket({
        serviceId: id,
        requesterId: requester === 'other' ? null : requester,
        name: requester === 'other' ? form.name.value.trim() : null,
        channel,
        at: at.toISOString(),
        room: form.room.value.trim(),
        severity: Number(form.querySelector('[name=severity]:checked')?.value || 1),
        reason,
        note: form.note.value.trim(),
        outcome: outcome || null,
        resolution: outcome ? form.resolution.value.trim() : null,
        minutes: outcome ? minutes : null,
      });
      toast(`Ticket #${t.ticket_no} registrado`, 'ok');
      go(`/turns/${t.id}`, { replace: true });
    });
  });
}

// ---- Mis tickets ----------------------------------------------------------------------------

export async function myTicketsView({ el, isCurrent }) {
  const list = await myTickets();
  if (!isCurrent()) return;
  let q = '';
  const render = () => {
    const shown = q ? list.filter((t) => `${t.ticket_no} ${t.reason || ''} ${t.resolution || ''} ${t.room || ''}`.toLowerCase().includes(q)) : list;
    $('[data-list]', el).innerHTML = String(shown.length
      ? html`<div class="list">${shown.map((t) => ticketItem(t, { requester: false }))}</div>`
      : html`<div class="card">${empty('wrench', list.length ? 'Ningún ticket coincide' : 'Todavía no tienes tickets', list.length ? 'Prueba con otra palabra.' : 'Cuando generes un ticket para Soporte IT, aquí lo verás con lo que se realizó.')}</div>`);
  };
  el.innerHTML = String(html`<div class="stack">
    <p class="hint">Cada ticket que pediste, o que se registró a tu nombre, con su número, cómo terminó y lo que se realizó.</p>
    ${list.length > 5 ? html`<label class="field"><span>Buscar</span><input type="search" data-q placeholder="Número o palabra" autocomplete="off"></label>` : ''}
    <div data-list></div>
  </div>`);
  $('[data-q]', el)?.addEventListener('input', (e) => {
    q = e.target.value.trim().replace(/^#/, '').toLowerCase();
    render();
  });
  render();
}

// ---- Conectar con Teams (the IT support group chat) ------------------------------------------------------------------

/** What the first flow sends (Power Automate's HTTP action): the key, the sender's email and the whole message. */
const teamsBody = (key) => `{
  "p_key": "${key}",
  "p_email": "@{outputs('Perfil')?['body/mail']}",
  "p_message": @{outputs('Mensaje')?['body']}
}`;
const TEAMS_SCHEMA = '{"type":"object","properties":{"text":{"type":"string"},"html":{"type":"string"}}}';

/**
 * #/turns/tickets/:service/teams: the service's link with its Teams group chat, made with two Power Automate flows.
 * Teams → Hallway: each message of the chat becomes a ticket (or goes to the person's open one). Hallway → Teams:
 * the ticket's news and what is written in its chat in the app are posted there.
 */
export async function teamsLinkView(ctx) {
  const { el, params } = ctx;
  const id = Number(params[0]);
  const service = await supportService(id);
  const me = state.me.user;
  if (!service.serves && !isAdmin(me) && !can(me, 'services')) throw new Error(`Solo quien atiende ${service.name} lo conecta con Teams.`);
  const inUrl = `${SUPABASE_URL}/rest/v1/rpc/teams_incoming`;
  let key = null;

  const render = async () => {
    const link = await teamsLink(id);
    const when = (at) => (at ? fmtDateTime(at) : 'todavía no');
    const copyRow = (label, value, attr) => html`<div class="field"><span>${label}</span>
      <div class="code-box teams-copy"><code class="mono">${value}</code>
        <button type="button" class="btn btn-ghost btn-sm" data-copy="${attr}">${icon('copy', 16)} Copiar</button></div></div>`;
    el.innerHTML = String(html`<div class="stack">
      <p class="hint">Los pedidos que escriban en el chat de grupo de Teams de ${service.name} llegan aquí como tickets, y lo que contestes en
        la app (y los cambios del ticket) se publica en ese mismo chat. Se conecta con dos flujos de Power Automate (necesita Premium).</p>

      <section class="card stack">
        <h2 class="card-title">${icon('link')} Conexión</h2>
        <label class="toggle notify-row"><input type="checkbox" data-enabled ${link.enabled ? 'checked' : ''}>
          <span class="toggle-ui"></span><span class="notify-text"><span>Conectado con Teams</span>
          <small>Apágalo para dejar de crear tickets y de publicar en Teams, sin borrar los flujos.</small></span></label>
        <div class="facts">
          <div class="fact"><span>Último mensaje recibido de Teams</span><strong>${when(link.last_in_at)}</strong></div>
          <div class="fact"><span>Último aviso enviado a Teams</span><strong>${when(link.last_out_at)}</strong></div>
          ${link.updated_by_name ? html`<div class="fact"><span>Lo cambió</span><strong>${link.updated_by_name} · ${fmtDateTime(link.updated_at)}</strong></div>` : ''}
        </div>
      </section>

      <section class="card stack">
        <h2 class="card-title">${icon('key')} 1. La clave</h2>
        <p class="hint">El primer flujo la envía con cada mensaje: sin ella, nadie más puede crear tickets aquí. Se muestra una sola vez.</p>
        ${key
          ? html`${copyRow('Tu clave (guárdala en el flujo ahora)', key, 'key')}`
          : html`<p class="hint">${link.has_key ? 'Ya hay una clave. Si creas otra, la anterior deja de funcionar y tendrás que cambiarla en el flujo.' : 'Todavía no hay clave.'}</p>`}
        <button type="button" class="btn btn-secondary" data-new-key>${icon('key', 18)} ${link.has_key ? 'Crear una clave nueva' : 'Crear la clave'}</button>
      </section>

      <section class="card stack">
        <h2 class="card-title">${icon('download')} 2. Flujo «De Teams a Hallway»</h2>
        <ol class="teams-steps">
          <li>En Power Automate: <strong>Crear › Flujo de nube automatizado</strong>. Desencadenador de Microsoft Teams
            <strong>«Cuando se agrega un nuevo mensaje de chat»</strong>; elige el chat de grupo de ${service.name}.</li>
          <li>Acción de Microsoft Teams <strong>«Obtener detalles del mensaje»</strong>: el mensaje es el «Id. de mensaje» del desencadenador,
            tipo <strong>Chat</strong> y el mismo chat. Cámbiale el nombre a <strong>Mensaje</strong>.</li>
          <li>Acción de Office 365 Users <strong>«Obtener perfil de usuario (V2)»</strong>: en Usuario pon la expresión
            <code class="mono">outputs('Mensaje')?['body/from/user/id']</code>. Cámbiale el nombre a <strong>Perfil</strong>.
            Así el ticket queda a nombre de su cuenta de Hallway (por el correo).</li>
          <li>Acción <strong>HTTP</strong>: método <strong>POST</strong>, con esta dirección, estos encabezados y este cuerpo.
            En la acción HTTP, en <strong>Configurar ejecución posterior</strong>, marca también «ha fallado» en «Perfil»: si alguien no
            tiene correo, el ticket se crea igual con su nombre de Teams.</li>
        </ol>
        ${copyRow('URI', inUrl, 'in-url')}
        ${copyRow('Encabezado «apikey»', SUPABASE_KEY, 'apikey')}
        ${copyRow('Encabezado «Content-Type»', 'application/json', 'ctype')}
        <div class="field"><span>Cuerpo</span><pre class="teams-body mono">${teamsBody(key || 'PEGA AQUÍ TU CLAVE')}</pre>
          <button type="button" class="btn btn-ghost btn-sm" data-copy="body">${icon('copy', 16)} Copiar el cuerpo</button></div>
      </section>

      <section class="card stack">
        <h2 class="card-title">${icon('send')} 3. Flujo «De Hallway a Teams»</h2>
        <ol class="teams-steps">
          <li><strong>Crear › Flujo de nube instantáneo</strong> con el desencadenador <strong>«Cuando se recibe una solicitud HTTP»</strong>
            («Quién puede desencadenar el flujo»: cualquier usuario). En «Esquema JSON del cuerpo de la solicitud» pega este esquema.</li>
          <li>Acción de Microsoft Teams <strong>«Publicar un mensaje en un chat o canal»</strong>: publicar como <strong>Usuario</strong>,
            en <strong>Chat de grupo</strong>, el chat de ${service.name}; en Mensaje elige <strong>html</strong>.</li>
          <li>Guarda el flujo, copia la <strong>URL de HTTP POST</strong> del desencadenador y pégala aquí.</li>
        </ol>
        ${copyRow('Esquema JSON', TEAMS_SCHEMA, 'schema')}
        <label class="field"><span>URL de HTTP POST del flujo</span>
          <input data-post-url type="url" inputmode="url" autocomplete="off"
            placeholder="${link.has_url ? 'Ya está guardada (pega otra para cambiarla)' : 'https://…logic.azure.com/workflows/…'}"></label>
        <div class="button-row">
          <button type="button" class="btn btn-primary" data-save>${icon('check', 18)} Guardar</button>
          <button type="button" class="btn btn-secondary" data-test ${link.has_url && link.enabled ? '' : 'disabled'}>${icon('send', 18)} Enviar una prueba a Teams</button>
        </div>
      </section>

      <section class="card stack">
        <h2 class="card-title">${icon('chat')} Cómo se usa</h2>
        <ul class="teams-steps">
          <li>Quien escribe en el chat y no tiene un ticket abierto de Teams abre uno nuevo («Pedido por Teams»). Sus mensajes siguientes
            van al chat de ese ticket.</li>
          <li>Para contestar desde Teams, usa <strong>Responder</strong> sobre su mensaje, o escribe el número: <strong>#51</strong>.
            Tus otros mensajes del chat no pasan a Hallway.</li>
          <li>Lo que escribas en el ticket desde la app, y cuando lo recibes, vas en camino o lo resuelves, se publica en el chat
            con «🎫 #51».</li>
        </ul>
      </section>
    </div>`);

    const copies = { key, 'in-url': inUrl, apikey: SUPABASE_KEY, ctype: 'application/json', schema: TEAMS_SCHEMA, body: teamsBody(key || 'PEGA AQUÍ TU CLAVE') };
    for (const b of el.querySelectorAll('[data-copy]')) b.addEventListener('click', () => copyText(copies[b.dataset.copy]));
    $('[data-new-key]', el).addEventListener('click', (e) => busy(e.currentTarget, async () => {
      if (link.has_key && !(await dialog({
        title: '¿Crear una clave nueva?',
        message: 'La clave anterior deja de funcionar: el flujo «De Teams a Hallway» no creará tickets hasta que pegues la nueva en su cuerpo.',
        confirmText: 'Crear clave nueva',
        danger: true,
      }))) return;
      key = await newTeamsKey(id);
      await render();
      toast('Clave creada: cópiala en el cuerpo del flujo.', 'ok');
    }));
    $('[data-save]', el).addEventListener('click', (e) => busy(e.currentTarget, async () => {
      const url = $('[data-post-url]', el).value.trim();
      await saveTeamsLink(id, $('[data-enabled]', el).checked, url || null);
      toast('Guardado', 'ok');
      await render();
    }));
    $('[data-enabled]', el).addEventListener('change', (e) => busy(e.currentTarget, async () => {
      await saveTeamsLink(id, e.target.checked, null);
      toast(e.target.checked ? 'Conectado con Teams' : 'Conexión con Teams apagada', 'ok');
      await render();
    }));
    $('[data-test]', el)?.addEventListener('click', (e) => busy(e.currentTarget, async () => {
      await testTeamsLink(id);
      toast('Prueba enviada: debe salir en el chat de Teams en unos segundos.', 'ok');
    }));
  };
  await render();
}
