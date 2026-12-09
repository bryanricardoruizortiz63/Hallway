import { getLang, locale, t } from './i18n.js';

// ---- Safe HTML templating ---------------------------------------------------

class Safe {
  constructor(value) {
    this.value = value;
  }
  toString() {
    return this.value;
  }
}

export function esc(value) {
  return String(value ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
}

export const raw = (value) => new Safe(String(value));

function part(value) {
  if (value instanceof Safe) return value.value;
  if (Array.isArray(value)) return value.map(part).join('');
  if (value === null || value === undefined || value === false) return '';
  return esc(value);
}

/** Tagged template: interpolated values are escaped unless wrapped with raw() or nested html``. */
export function html(strings, ...values) {
  let out = strings[0];
  for (let i = 0; i < values.length; i++) out += part(values[i]) + strings[i + 1];
  return new Safe(out);
}

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

// ---- Labels -----------------------------------------------------------------

export const CATEGORIES = {
  enfermedad: 'Enfermedad',
  cita_medica: 'Cita médica',
  personal: 'Asunto personal',
  familiar: 'Emergencia familiar',
  oficial: 'Capacitación / oficial',
  otro: 'Otro',
  actividad: 'Actividad de la escuela',
};

/** A class to cover without an absence: the teacher is out on school work (see migration 080). */
export const DUTY = 'actividad';
export const isDuty = (a) => a?.category === DUTY;

export const STATUS = {
  pending: { label: 'Enviada', cls: 'badge-warn' },
  received: { label: 'Recibida', cls: 'badge-ok' },
  cancelled: { label: 'Cancelada', cls: 'badge-muted' },
};

/** Names for when the school's roles aren't loaded (and for roles deleted since). */
export const ROLE_LABELS = {
  admin: 'Admin',
  director: 'Director(a)',
  secretary: 'Secretaría',
  teacher: 'Maestro(a)',
};

/** What a role can do besides reporting its own absences. */
export const PERMISSIONS = [
  { key: 'absences', label: 'Ver y confirmar las ausencias de todos', hint: 'Ausencias de hoy, lista de todas, marcar como recibidas, cobertura y avisos de ausencias nuevas.' },
  { key: 'register', label: 'Registrar ausencias del personal', hint: 'Reportar la ausencia de otro empleado (por ejemplo, cuando llama para avisar) y modificar o cancelar la de cualquiera, aunque ya haya pasado.' },
  { key: 'staff', label: 'Administrar el personal', hint: 'Crear y editar empleados, contraseñas y enviar accesos por correo.' },
  { key: 'calendar', label: 'Calendario escolar', hint: 'Horario de clases, días sin clases y los grados y grupos de la escuela.' },
  { key: 'rooms', label: 'Aprobar reservas del salón', hint: 'Aprueba, rechaza y cancela las reservas del salón de conferencias; las suyas se aprueban al momento. Ve el uso del salón y su Excel.' },
  { key: 'security', label: 'Seguridad', hint: 'Recibe las alertas de «No ha llegado» enviadas a Seguridad y se encarga de las salidas de estudiantes.' },
  { key: 'visitors', label: 'Visitas', hint: 'En Alertas, avisa cuando llega un padre: a quién busca, si está citado y dónde espera. Ve las visitas del día y cada respuesta.' },
  { key: 'maintenance', label: 'Mantenimiento', hint: 'Recibe las solicitudes de limpieza (derrames, baños, basura) y las atiende.' },
  { key: 'messages', label: 'Enviar mensajes', hint: 'Escribir a todo el personal o a grupos.' },
  { key: 'live', label: 'En vivo', hint: 'Lo que pasa ahora en la escuela: los turnos de Enfermería y Trabajo Social con su motivo, alertas, mantenimiento y salón.' },
  { key: 'reports', label: 'Datos y reportes', hint: 'Estadísticas, paneles de los servicios con sus motivos, exportar a Excel, respaldo y archivo anual.' },
  { key: 'settings', label: 'Configurar la escuela', hint: 'Nombre, Teams, correo y mensaje de bienvenida.' },
  { key: 'services', label: 'Configurar Turnos', hint: 'Los servicios de Turnos (Enfermería, Trabajo Social, Soporte IT…): quién los atiende, sus motivos y el tiempo para llegar.' },
  { key: 'history', label: 'Historial del personal', hint: 'Ve, imprime y descarga el historial de cada empleado: lo que hizo en la app, el día y la hora (hora de Puerto Rico) y los detalles. El récord de los turnos con los estudiantes solo lo ve quien tiene «Ver el detalle de los turnos».' },
  { key: 'absence_search', label: 'Buscar ausencias', hint: 'Busca las ausencias del personal por nombre, fechas y grado o grupo, con el tipo y la causa; elige las que quiera y las guarda como PDF o como foto para enviarlas (por ejemplo, a Recursos Humanos).' },
  { key: 'own_absence_search', label: 'Buscar mis ausencias', hint: 'Busca sus propias ausencias por fechas y las guarda como PDF o como foto.' },
  { key: 'turn_details', label: 'Ver el detalle de los turnos', hint: 'El motivo y el resultado de todos los turnos con los estudiantes: en el historial, en Buscar turnos y en En vivo. Sin este permiso solo los ve quien atiende el turno y quien lo pidió.' },
  { key: 'turn_edit', label: 'Editar turnos', hint: 'Corrige el estudiante de un turno de Enfermería, Trabajo Social y los demás servicios: su nombre y su grado y grupo, cuando se escribió mal. Lo que decía antes queda en el historial del turno, con quién lo cambió y por qué.' },
  { key: 'turn_search', label: 'Buscar turnos', hint: 'Busca los turnos de hoy y de días anteriores por estudiante, quién lo pidió, servicio y grupo, y los abre.' },
  { key: 'summary', label: 'Resumen del día', hint: 'Al terminar las clases le llega un aviso con el resumen del día: quién faltó y si se cubrió, los turnos, las alertas, el mantenimiento y quién falta mañana.' },
];

/** Permissions that show other people's information (absences, history, the students' turns): marked in the editors. */
export const SEES_OTHERS = ['absences', 'register', 'staff', 'reports', 'summary', 'live', 'history', 'absence_search', 'turn_details', 'turn_search'];
/** Permissions whose screens list everyone's absences: without «Ver y confirmar las ausencias de todos» they show only one's own. */
export const NEEDS_ABSENCES = ['register', 'staff', 'reports'];
export const permLabel = (key) => PERMISSIONS.find((p) => p.key === key)?.label || key;

/** Duties rather than powers over other people's data: whoever manages the staff can give a role with them. */
export const DUTIES = ['maintenance'];

// The school's roles ({ key, name, permissions, coverage }), from me().
let schoolRoles = [];
export function setSchoolRoles(list) {
  schoolRoles = Array.isArray(list) ? list : [];
}
export const getSchoolRoles = () => schoolRoles;
const findRole = (key) => schoolRoles.find((r) => r.key === key);
export const roleLabel = (key) => findRole(key)?.name || ROLE_LABELS[key] || '';
/** «Nadie cubrirá»: why nobody covers an absence that needs it. */
export const NO_COVER = {
  not_needed: { label: 'No hace falta cubrir', tag: 'No necesita cobertura' },
  no_one: { label: 'No hay quién cubra', tag: 'Nadie cubre' },
};

/** Absences of this role need someone to cover them (teachers); nursing or maintenance don't. */
export const roleNeedsCoverage = (key) => findRole(key)?.coverage ?? key !== 'admin';

/** The school's admin account, or someone who also has the Admin role: can do everything in their school. */
export const isAdmin = (u) => u?.role === 'admin' || !!u?.extra_roles?.includes('admin');
/** Whether this user may do something (an Admin can do everything, except what was taken from them in their file). */
export const can = (u, perm) => !u?.perm_denials?.includes(perm) && (isAdmin(u) || !!u?.permissions?.includes(perm));
/** The history with the students' records (turns): the Admin and whoever has «Ver el detalle de los turnos». */
export const historyFull = (u) => can(u, 'turn_details');
/** «Coordinador(a) de IT · Admin»: the main role and the others. */
export const rolesLabel = (u) => [u?.role, ...(u?.extra_roles || [])].filter(Boolean).map(roleLabel).filter(Boolean).join(' · ');
/** Sees and confirms everyone's absences. */
export const isStaff = (u) => can(u, 'absences');
/** Reports their own absences (Roles y permisos can turn it off; the school's admin account never does). */
export const reportsOwn = (u) => !!u && u.role !== 'admin' && u.own_absences !== false;
/** Has some management permission. */
export const isManager = (u) => ['staff', 'settings', 'services', 'messages', 'reports', 'calendar', 'rooms'].some((p) => can(u, p));

// ---- Dates ------------------------------------------------------------------

const pad = (n) => String(n).padStart(2, '0');

export function todayStr(d = new Date()) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** The school year runs from August 1 to July 31. */
export function schoolYearStart(today = todayStr()) {
  const [y, m] = today.split('-').map(Number);
  return `${m >= 8 ? y : y - 1}-08-01`;
}

export function addDays(dateStr, days) {
  const d = new Date(`${dateStr}T12:00:00`);
  d.setDate(d.getDate() + days);
  return todayStr(d);
}

export function toDate(dateStr) {
  return new Date(`${dateStr}T12:00:00`);
}

export function fmtDate(dateStr, opts = { weekday: 'short', day: 'numeric', month: 'short' }) {
  return toDate(dateStr).toLocaleDateString(locale(), opts);
}

export function fmtLongDate(dateStr) {
  return toDate(dateStr).toLocaleDateString(locale(), { weekday: 'long', day: 'numeric', month: 'long' });
}

export function dayLabel(dateStr) {
  const today = todayStr();
  if (dateStr === today) return t('Hoy');
  if (dateStr === addDays(today, 1)) return t('Mañana');
  if (dateStr === addDays(today, -1)) return t('Ayer');
  return fmtDate(dateStr);
}

export function fmtRange(start, end) {
  if (start === end) return dayLabel(start);
  return `${dayLabel(start)} – ${dayLabel(end)}`;
}

/**
 * "13:05", "13:05:00" or a Date → "1:05 p. m.", the same as the notices. Non-breaking spaces keep each time on
 * one line.
 */
export function fmtTime(t) {
  if (!t) return '';
  const [h, m] = t instanceof Date ? [t.getHours(), t.getMinutes()] : String(t).split(':').map(Number);
  const ampm = getLang() === 'en' ? (h < 12 ? 'AM' : 'PM') : h < 12 ? 'a.\u00a0m.' : 'p.\u00a0m.';
  return `${h % 12 || 12}:${pad(m)}\u00a0${ampm}`;
}

export function scheduleText(a) {
  if (!a.partial) return t('Día completo');
  return a.end_time ? `${fmtTime(a.start_time)} – ${fmtTime(a.end_time)}` : `${t('Desde')} ${fmtTime(a.start_time)}`;
}

export function fmtDateTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return `${d.toLocaleDateString(locale(), { day: 'numeric', month: 'short' })}, ${fmtTime(d)}`;
}

export function timeAgo(iso) {
  const secs = (Date.now() - new Date(iso).getTime()) / 1000;
  if (secs < 60) return 'ahora';
  if (secs < 3600) return `hace ${Math.floor(secs / 60)} min`;
  if (secs < 86400) return `hace ${Math.floor(secs / 3600)} h`;
  if (secs < 7 * 86400) return `hace ${Math.floor(secs / 86400)} d`;
  return fmtDateTime(iso);
}

/** ISO weekday: 1 = Monday … 7 = Sunday. */
export const isoWeekday = (dateStr) => toDate(dateStr).getDay() || 7;

export const WEEKDAYS = [
  { n: 1, short: 'Lu', name: 'lunes' },
  { n: 2, short: 'Ma', name: 'martes' },
  { n: 3, short: 'Mi', name: 'miércoles' },
  { n: 4, short: 'Ju', name: 'jueves' },
  { n: 5, short: 'Vi', name: 'viernes' },
  { n: 6, short: 'Sá', name: 'sábado' },
  { n: 7, short: 'Do', name: 'domingo' },
];

/** "lunes a viernes", "lunes, miércoles y viernes". */
export function daysText(days = []) {
  const list = WEEKDAYS.filter((d) => days.includes(d.n));
  const consecutive = list.length > 2 && list.every((d, i) => i === 0 || d.n === list[i - 1].n + 1);
  if (consecutive) return `${list[0].name} a ${list[list.length - 1].name}`;
  const names = list.map((d) => d.name);
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} y ${names[names.length - 1]}` : names[0] || '';
}

/** The school's calendar from me(): class hours, school days and grades and groups. */
export function schoolCalendar(school) {
  const c = school?.calendar || {};
  return {
    day_start: c.day_start || '07:40',
    day_end: c.day_end || '15:30',
    // When the conference room can be reserved (its own hours; the class hours before there were any).
    room_start: c.room_start || c.day_start || '07:40',
    room_end: c.room_end || c.day_end || '15:30',
    school_days: c.school_days?.length ? c.school_days : [1, 2, 3, 4, 5],
    groups: c.groups || [],
  };
}

/** The place the school reserves (the school names it; «Salón de conferencias» until it does). */
export const roomName = (school) => school?.calendar?.room_name || 'Salón de conferencias';

/** Days without classes ({ start_date, end_date, name, kind }) that touch the range. */
export const closuresIn = (closures, from, to = from) =>
  closures.filter((c) => c.start_date <= to && c.end_date >= from);

/** Who covers an absence on a day (covers[].days: their days, [] = every day); [] when nobody does. */
export const coversOn = (a, day) =>
  a.covers?.length
    ? a.covers.filter((c) => !c.days?.length || c.days.includes(day))
    : a.substitute ? [{ name: a.substitute }] : [];

export function weekdays(start, end) {
  let n = 0;
  for (let d = start; d <= end; d = addDays(d, 1)) {
    const day = toDate(d).getDay();
    if (day !== 0 && day !== 6) n++;
  }
  return n;
}

// ---- Misc -------------------------------------------------------------------

export function initials(name) {
  const parts = String(name || '')
    .replace(/^(dra?|sra?|srta|lcda?|prof)\.?\s+/i, '')
    .split(/\s+/)
    .filter(Boolean);
  return ((parts[0]?.[0] || '') + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase() || '?';
}

export function colorIndex(text) {
  let h = 0;
  for (const c of String(text)) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return h % 8;
}

export function fileSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function formValues(form) {
  const out = {};
  for (const el of form.elements) {
    if (!el.name || el.disabled || el.type === 'file' || el.type === 'submit' || el.type === 'button') continue;
    if (el.type === 'checkbox') out[el.name] = el.checked;
    else if (el.type === 'radio') {
      if (el.checked) out[el.name] = el.value;
    } else out[el.name] = el.value;
  }
  return out;
}

/** Disables a button and shows a spinner while fn runs. Errors are shown as toasts. */
// Who reports errors to the creator's history (app.js sets it; see backend.js reportError).
let errorReporter = null;
export const setErrorReporter = (fn) => {
  errorReporter = fn;
};
/**
 * Whether an error is worth the creator's history: answers of the server (4xx/5xx) and the app's own failures, not
 * the hints a form gives («Escribe el nombre»), a lost connection or a session that ended.
 */
export const isReportable = (err) =>
  (err?.status >= 400 && err.status !== 401) || ['TypeError', 'ReferenceError', 'RangeError', 'SyntaxError'].includes(err?.name)
  // A phone that didn't answer while turning on notifications (pwa.js): to know which phones and at which step.
  || /^push-/.test(err?.name || '');
export const reportError = (err, extra = {}) => {
  if (errorReporter && isReportable(err)) errorReporter(err, extra);
};

export async function busy(button, fn) {
  if (button?.disabled) return;
  const original = button?.innerHTML;
  if (button) {
    button.disabled = true;
    button.classList.add('is-busy');
  }
  // Its form is being sent (its send button, not another one in it): its draft goes, and comes back if it fails
  // (drafts.js).
  const form = button?.type === 'submit' ? button.form : null;
  form?.dispatchEvent(new CustomEvent('lah:sending', { bubbles: true }));
  try {
    return await fn();
  } catch (err) {
    if (form?.isConnected) form.dispatchEvent(new CustomEvent('lah:unsent', { bubbles: true }));
    toast(err.message || 'Ocurrió un error.', 'error');
    reportError(err, { where: button?.textContent?.trim().slice(0, 60) || null });
  } finally {
    if (button && button.isConnected) {
      button.disabled = false;
      button.classList.remove('is-busy');
      button.innerHTML = original;
    }
  }
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast('Copiado', 'ok');
  } catch {
    toast('No se pudo copiar. Selecciona el texto manualmente.', 'error');
  }
}

// ---- Modules the platform can turn off per school ---------------------------------

/** key → name. «turns» is Enfermería and Trabajo Social; Soporte IT is «support». */
export const MODULES = {
  turns: 'Turnos (Enfermería, Trabajo Social)',
  support: 'Soporte IT',
  alerts: 'Alertas (No ha llegado, salidas, relevos)',
  visits: 'Visitas',
  maintenance: 'Mantenimiento',
  rooms: 'Reservas',
  live: 'En vivo',
};

/** Whether the school uses this module (all are on unless the platform turned it off). */
export const moduleOn = (school, key) => !(school?.disabled_modules || []).includes(key);

/** A service is on when its module is: Soporte IT (support) or Enfermería and the like (turns). */
export const serviceOn = (school, s) => moduleOn(school, s.mode === 'support' || s.service_mode === 'support' ? 'support' : 'turns');

/** The module of a screen (by its path), or null. */
export function pathModule(path) {
  const map = [['/alerts/visit', 'visits'], ['/alerts', 'alerts'], ['/maintenance', 'maintenance'], ['/rooms', 'rooms'], ['/live', 'live']];
  return map.find(([p]) => path === p || path.startsWith(`${p}/`))?.[1] || null;
}

// ---- Friendly icons ------------------------------------------------------------

/** Pictures teachers recognize at a glance in the lists (turns, alerts, maintenance), as emoji. */
export const SCHOOL_ICONS = {
  visit: '🩺', room: '🤝', support: '🖥️', returning: '🔙', missing: '🚸', found: '✅', maintenance: '🧹',
  spill: '💧', cleaning: '🧹', bathroom: '🚻', trash: '🗑️', repair: '🔧', other: '💬',
};

/** The tile with one of those pictures (same size and place as the line icons it replaces). */
export const schoolIcon = (kind, cls = '') => html`<span class="item-icon emoji-icon ${cls}" aria-hidden="true">${SCHOOL_ICONS[kind] || '📋'}</span>`;

// ---- Polling -----------------------------------------------------------------

/**
 * Runs fn every `everyMs`. When it fails (rejects or returns false) the next try waits twice as long, up to
 * `maxMs`, and the first success goes back to the normal pace: a server in trouble isn't hit by every phone at
 * full speed. Without internet it doesn't try. Returns stop().
 */
export function poll(fn, everyMs, maxMs = everyMs * 8) {
  let wait = everyMs;
  let timer;
  let stopped = false;
  const run = async () => {
    if (navigator.onLine !== false) {
      let ok;
      try {
        ok = (await fn()) !== false;
      } catch {
        ok = false;
      }
      wait = ok ? everyMs : Math.min(wait * 2, maxMs);
    }
    if (!stopped) timer = setTimeout(run, wait);
  };
  timer = setTimeout(run, wait);
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}

// ---- Toasts & dialogs -------------------------------------------------------

export function toast(message, type = 'info') {
  let host = $('#toasts');
  if (!host) {
    host = document.createElement('div');
    host.id = 'toasts';
    host.setAttribute('aria-live', 'polite');
    document.body.append(host);
  }
  const el = document.createElement('div');
  el.className = `toast toast-${type}`;
  el.textContent = message;
  // Done: a check that draws itself.
  if (type === 'ok') el.insertAdjacentHTML('afterbegin', '<svg class="toast-check" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="m7.5 12.5 3 3 6-6.5"/></svg>');
  host.append(el);
  setTimeout(() => el.classList.add('out'), type === 'error' ? 5000 : 3000);
  setTimeout(() => el.remove(), type === 'error' ? 5400 : 3400);
}

/**
 * Promise-based modal dialog. Resolves on confirm with the textarea value (input), the named fields in
 * body (collect) or true; resolves null on cancel. With onSubmit(values, dlg), the dialog stays open while
 * it runs, shows its error inside, and resolves with what it returns.
 */
const CLOSE_ICON =
  '<svg class="icon" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>';

export function dialog({
  title,
  message = '',
  body = '',
  confirmText = 'Aceptar',
  cancelText = 'Cancelar',
  danger = false,
  input = null,
  collect = false,
  onOpen = null,
  onSubmit = null,
  // Something that can't be undone (deleting, cancelling): a second window asks once more before it happens.
  doubleCheck = null,
}) {
  return new Promise((resolve) => {
    const dlg = document.createElement('dialog');
    dlg.className = 'dialog';
    dlg.innerHTML = String(html`
      <form method="dialog" class="dialog-inner">
        <div class="dialog-head"><h2>${title}</h2>
          <button type="button" class="icon-btn dialog-close" data-close aria-label="Cerrar">${raw(CLOSE_ICON)}</button></div>
        ${message ? html`<p class="muted">${message}</p>` : ''}
        ${body}
        ${input
          ? html`<label class="field"><span>${input.label}</span>
              <textarea name="value" rows="3" maxlength="2000" placeholder="${input.placeholder || ''}"></textarea></label>`
          : ''}
        ${onSubmit ? raw('<p class="status-note danger" data-dialog-error hidden></p>') : ''}
        <div class="dialog-actions">
          ${cancelText ? html`<button type="button" class="btn btn-ghost" data-cancel>${cancelText}</button>` : ''}
          <button type="submit" class="btn ${danger ? 'btn-danger' : 'btn-primary'}">${confirmText}</button>
        </div>
      </form>`);
    document.body.append(dlg);
    const done = (value) => {
      dlg.close();
      dlg.remove();
      resolve(value);
    };
    dlg.querySelector('[data-cancel]')?.addEventListener('click', () => done(null));
    dlg.querySelector('[data-close]').addEventListener('click', () => done(null));
    // A tap outside the window (on the dimmed page) closes it too.
    dlg.addEventListener('click', (e) => {
      if (e.target === dlg) done(null);
    });
    dlg.addEventListener('cancel', (e) => {
      e.preventDefault();
      done(null);
    });
    let checking = false;
    dlg.querySelector('form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const form = dlg.querySelector('form');
      if (doubleCheck) {
        if (checking) return;
        checking = true;
        const sure = await dialog({
          title: '¿Estás seguro?',
          message: doubleCheck === true ? 'Esta acción no se puede deshacer.' : doubleCheck,
          confirmText: `Sí, ${confirmText.charAt(0).toLowerCase()}${confirmText.slice(1)}`,
          cancelText: 'No, volver',
          danger: true,
        });
        checking = false;
        if (!sure) return;
      }
      if (!onSubmit) {
        done(input ? dlg.querySelector('textarea').value.trim() : collect ? formValues(form) : true);
        return;
      }
      const button = form.querySelector('[type=submit]');
      const error = form.querySelector('[data-dialog-error]');
      if (button.disabled) return;
      button.disabled = true;
      button.classList.add('is-busy');
      error.hidden = true;
      try {
        done((await onSubmit(formValues(form), dlg)) ?? true);
      } catch (err) {
        error.textContent = err.message || 'Ocurrió un error.';
        error.hidden = false;
        button.disabled = false;
        button.classList.remove('is-busy');
      }
    });
    dlg.showModal();
    // The browser focuses the first button, the ✕: no ring around it as soon as the window opens.
    if (document.activeElement?.matches('[data-close]')) document.activeElement.blur();
    onOpen?.(dlg);
  });
}
