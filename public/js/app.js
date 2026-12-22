import { getMe, markAlertsRead, sendErrorReport } from './backend.js';
import { can, historyFull, html, isAdmin, isStaff, moduleOn, pathModule, poll, raw, reportsOwn, roomName, setErrorReporter, toast } from './lib.js';
import { icon } from './icons.js';
import { initPwa, reportAppVersion, syncPush } from './pwa.js';
import { go, homePath, refreshUnread, setTabCounts, setUnread, state } from './store.js';
import { navItems } from './nav.js';
import { blinkTitle, showAlarm, unlockAudio } from './alarm.js';
import { adoptSchoolFromUrl, changePasswordView, loginView, rememberSchool } from './views/auth.js';
import { appIcon, applyBranding, restoreBranding } from './branding.js';
import { initLanguage } from './i18n.js';
import { confirmLeave, hasUnsent, watchDrafts } from './drafts.js';
import { absenceView, coverView, editAbsenceView, homeView, reportView } from './views/absences.js';
import { absencesListView, dashboardView } from './views/staff.js';
import { dataView, employeeFormView, employeesView, mfaAdminView, settingsView } from './views/admin.js';
import { accessCardsView } from './views/access.js';
import { rolesView } from './views/roles.js';
import { calendarView, groupsView } from './views/calendar.js';
import {
  alertsView,
  missingDetailView,
  newMissingView,
  newPickupView,
  pickupDetailView,
  reliefDetailView,
} from './views/alerts.js';
import { newTurnView, returningDetailView, serviceFormFieldsView, serviceFormView, servicesView, turnDetailView, turnFormView, turnsView } from './views/turns.js';
import { manualTicketView, myTicketsView, teamsLinkView, ticketsView } from './views/tickets.js';
import { newVisitView, visitDetailView } from './views/visits.js';
import { maintenanceDetailView, maintenanceView, newMaintenanceView } from './views/maintenance.js';
import { bookingDetailView, bookingHistoryView, newBookingView, roomsView } from './views/rooms.js';
import {
  liveServiceView,
  liveTurnView,
  summaryServiceView,
  liveTvView,
  liveView,
  maintenancePanelView,
  roomsPanelView,
  servicePanelView,
  serviceStudentsView,
} from './views/panels.js';
import { medicationPlanView, medicationView } from './views/medication.js';
import { addAccountView, moreView, notificationsView, notifySettingsView, openAccountMenu, profileView, verifyCodeView } from './views/account.js';
import { avatar } from './views/common.js';
import { adoptAccountFromUrl, needsDailyCode, otherAccount, switchAccount } from './accounts.js';
import { guideView } from './views/guide.js';
import { checkCarriedTurns } from './views/carried.js';
import { historyPeopleView, historyView } from './views/history.js';
import { absenceSearchView, myAbsenceSearchView, turnSearchView } from './views/search.js';
import { summaryView } from './views/summary.js';
import { platformView } from './views/platform.js';
import { verifyView } from './views/verify.js';
import { feedbackView } from './views/feedback.js';
import { composeView, messageView, messagesView } from './views/messages.js';

// Who may open each screen: by the permissions of the person's role.
// Their own absences: everyone but the Administración account and the roles that don't report theirs.
const PEOPLE = (u) => reportsOwn(u);
const STAFF = (u) => isStaff(u);
// The school's admin account, or anyone who also has the Admin role.
const ADMIN = (u) => isAdmin(u);
const may = (perm) => (u) => can(u, perm);

const ROUTES = [
  { re: /^\/login$/, view: loginView, public: true, bare: true },
  { re: /^\/platform$/, view: platformView, public: true, bare: true },
  // Checks a document's code (from its QR): it works without an account.
  { re: /^\/verify(?:\/([A-Za-z0-9-]{4,20}))?$/, view: verifyView, public: true, bare: true },
  { re: /^\/change-password$/, view: changePasswordView, bare: true },
  { re: /^\/verify-code$/, view: verifyCodeView, bare: true },
  { re: /^\/accounts\/add$/, view: addAccountView, title: 'Agregar otra cuenta', back: true },
  { re: /^\/home$/, view: homeView, title: 'Mis ausencias', allow: PEOPLE },
  { re: /^\/report$/, view: reportView, title: 'Reportar ausencia', allow: (u) => reportsOwn(u) || can(u, 'register'), back: true },
  { re: /^\/absence\/(\d+)$/, view: absenceView, title: 'Ausencia', back: true },
  { re: /^\/absence\/(\d+)\/edit$/, view: editAbsenceView, title: 'Modificar ausencia', back: true },
  { re: /^\/cover\/(\d+)$/, view: coverView, title: 'Cobertura', back: true },
  { re: /^\/dashboard$/, view: dashboardView, title: 'Ausencias', allow: STAFF },
  { re: /^\/absences$/, view: absencesListView, title: 'Todas las ausencias', allow: STAFF, back: true },
  { re: /^\/employees$/, view: employeesView, title: 'Personal', allow: may('staff') },
  { re: /^\/employees\/accesos$/, view: accessCardsView, title: 'Accesos para repartir', allow: may('staff'), back: true },
  { re: /^\/employees\/codigo$/, view: mfaAdminView, title: 'Verificación en dos pasos', allow: may('staff'), back: true },
  // Employee ids are Supabase Auth UUIDs.
  { re: /^\/employees\/(new|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i, view: employeeFormView, title: 'Empleado', allow: may('staff'), back: true },
  { re: /^\/settings$/, view: settingsView, title: 'Escuela y Teams', allow: may('settings'), back: true },
  { re: /^\/roles$/, view: rolesView, title: 'Roles y permisos', allow: ADMIN, back: true },
  { re: /^\/calendar$/, view: calendarView, title: 'Calendario escolar', back: true },
  { re: /^\/groups$/, view: groupsView, title: 'Grados y grupos', allow: may('calendar'), back: true },
  { re: /^\/alerts$/, view: alertsView, title: 'Alertas' },
  { re: /^\/alerts\/new\/missing$/, view: newMissingView, title: 'No ha llegado', back: true },
  { re: /^\/alerts\/new\/pickup$/, view: newPickupView, title: 'Salida', back: true },
  { re: /^\/alerts\/missing\/(\d+)$/, view: missingDetailView, title: 'No ha llegado', back: true },
  { re: /^\/alerts\/pickup\/(\d+)$/, view: pickupDetailView, title: 'Salida', back: true },
  { re: /^\/alerts\/relief\/(\d+)$/, view: reliefDetailView, title: 'Relevo', back: true },
  { re: /^\/turns$/, view: turnsView, title: 'Turnos' },
  { re: /^\/turns\/new$/, view: newTurnView, title: 'Pedir turno', back: true },
  { re: /^\/turns\/(\d+)$/, view: turnDetailView, title: 'Turno', back: true },
  { re: /^\/turns\/(\d+)\/form$/, view: turnFormView, title: 'Formulario', back: true },
  { re: /^\/turns\/back\/(\d+)$/, view: returningDetailView, title: 'Regresando a clase', back: true },
  // Tickets de Soporte IT (the views and the database check who may see them).
  { re: /^\/turns\/tickets\/mine$/, view: myTicketsView, title: 'Tus tickets', back: true },
  { re: /^\/turns\/tickets\/(\d+)$/, view: ticketsView, title: 'Tickets', back: true },
  { re: /^\/turns\/tickets\/(\d+)\/new$/, view: manualTicketView, title: 'Ticket manual', back: true },
  { re: /^\/turns\/tickets\/(\d+)\/teams$/, view: teamsLinkView, title: 'Conectar con Teams', back: true },
  { re: /^\/alerts\/visit\/new$/, view: newVisitView, title: 'Llegó una visita', allow: may('visitors'), back: true },
  { re: /^\/alerts\/visit\/(\d+)$/, view: visitDetailView, title: 'Visita', back: true },
  // Visits used to be in Turnos: the links of notices already sent still open them.
  { re: /^\/turns\/visit\/(new|\d+)$/, view: ({ params }) => go(`/alerts/visit/${params[0]}`, { replace: true }), back: true },
  // Only whoever attends the service (checked in the view and by the database).
  { re: /^\/turns\/panel\/(\d+)$/, view: servicePanelView, title: 'Panel del servicio', back: true },
  { re: /^\/turns\/panel\/(\d+)\/students$/, view: serviceStudentsView, title: 'Buscar estudiantes', back: true },
  { re: /^\/medication\/(\d+)$/, view: medicationView, title: 'Medicamentos', back: true },
  { re: /^\/medication\/(\d+)\/plan\/(new|\d+)$/, view: medicationPlanView, title: 'Medicamentos', back: true },
  { re: /^\/services$/, view: servicesView, title: 'Servicios', allow: may('services'), back: true },
  { re: /^\/services\/(new|\d+)$/, view: serviceFormView, title: 'Servicio', allow: may('services'), back: true },
  { re: /^\/services\/(\d+)\/form$/, view: serviceFormFieldsView, title: 'Formulario', allow: may('services'), back: true },
  { re: /^\/maintenance$/, view: maintenanceView, title: 'Mantenimiento' },
  { re: /^\/maintenance\/new$/, view: newMaintenanceView, title: 'Pedir mantenimiento', back: true },
  { re: /^\/maintenance\/(\d+)$/, view: maintenanceDetailView, title: 'Mantenimiento', back: true },
  { re: /^\/maintenance\/panel$/, view: maintenancePanelView, title: 'Panel de mantenimiento', allow: (u) => can(u, 'maintenance') || isStaff(u), back: true },
  { re: /^\/rooms$/, view: roomsView, title: () => roomName(state.me?.school) },
  { re: /^\/rooms\/new$/, view: newBookingView, title: 'Nueva reserva', back: true },
  { re: /^\/rooms\/history$/, view: bookingHistoryView, title: 'Historial de reservas', back: true },
  { re: /^\/rooms\/(\d+)$/, view: bookingDetailView, title: 'Reserva', back: true },
  { re: /^\/rooms\/panel$/, view: roomsPanelView, title: 'Uso de las reservas', allow: may('rooms'), back: true },
  { re: /^\/live$/, view: liveView, title: 'En vivo', allow: may('live') },
  { re: /^\/live\/service\/(\d+)$/, view: liveServiceView, title: 'En vivo', allow: may('live'), back: true },
  { re: /^\/live\/turn\/(\d+)$/, view: liveTurnView, title: 'Turno', allow: (u) => can(u, 'live') || can(u, 'summary'), back: true },
  // For a TV in the office: without the app's bars.
  { re: /^\/live\/tv$/, view: liveTvView, title: 'En vivo', allow: may('live'), bare: true },
  { re: /^\/summary\/(\d{4}-\d{2}-\d{2})\/service\/(\d+)$/, view: summaryServiceView, title: 'Turnos del día', allow: may('summary'), back: true },
  { re: /^\/summary(?:\/(\d{4}-\d{2}-\d{2}))?$/, view: summaryView, title: 'Resumen del día', allow: may('summary'), back: true },
  // Enfermería, Trabajo Social…: only their own service's panel.
  { re: /^\/data$/, view: dataView, title: 'Datos y reportes', allow: (u) => can(u, 'reports') || !!u.serves?.length, back: true },
  { re: /^\/messages$/, view: messagesView, title: 'Mensajes', allow: may('messages'), back: true },
  { re: /^\/messages\/new$/, view: composeView, title: 'Nuevo mensaje', allow: may('messages'), back: true },
  { re: /^\/message\/(\d+)$/, view: messageView, title: 'Mensaje', back: true },
  { re: /^\/notifications$/, view: notificationsView, title: 'Avisos', back: true },
  { re: /^\/profile$/, view: profileView, title: 'Mi perfil', back: true },
  { re: /^\/profile\/notifications$/, view: notifySettingsView, title: 'Notificaciones', back: true },
  { re: /^\/more$/, view: moreView, title: 'Más' },
  { re: /^\/search\/absences$/, view: absenceSearchView, title: 'Buscar ausencias', allow: (u) => can(u, 'absence_search') || can(u, 'absences'), back: true },
  { re: /^\/search\/my-absences$/, view: myAbsenceSearchView, title: 'Buscar mis ausencias', allow: may('own_absence_search'), back: true },
  { re: /^\/search\/turns$/, view: turnSearchView, title: 'Buscar turnos', allow: (u) => can(u, 'turn_search') || historyFull(u), back: true },
  { re: /^\/feedback$/, view: feedbackView, title: 'Comentarios y problemas', back: true },
  { re: /^\/history$/, view: historyPeopleView, title: 'Historial del personal', allow: may('history'), back: true },
  { re: /^\/history\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i, view: historyView, title: 'Historial', allow: may('history'), back: true },
  { re: /^\/guide$/, view: guideView, title: 'Cómo usar Hallway', back: true },
];

const appRoot = document.getElementById('app');
// The hallway of index.html while the app starts: it stays over the first screen and then fades out.
let bootScreen = appRoot.querySelector('.boot');

// The first opening of the day shows the walk down the hall for at least this long; the rest only fade it out.
const BOOT_FIRST_OF_DAY_MS = 1500;
const BOOT_DAY_KEY = 'lah:boot-day';

/** Whether this is the first time the app opens today on this device (and from now on, it isn't). */
function firstOpenToday() {
  const today = new Date().toDateString();
  try {
    if (localStorage.getItem(BOOT_DAY_KEY) === today) return false;
    localStorage.setItem(BOOT_DAY_KEY, today);
  } catch {
    return false;
  }
  return true;
}

function leaveBoot() {
  if (!bootScreen) return;
  const el = bootScreen;
  bootScreen = null;
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const wait = !still && firstOpenToday() ? Math.max(0, BOOT_FIRST_OF_DAY_MS - performance.now()) : 0;
  setTimeout(() => {
    requestAnimationFrame(() => el.classList.add('is-gone'));
    setTimeout(() => el.remove(), 400);
  }, wait);
}
let shellKey = null;
let navSeq = 0;
let cleanups = [];

function renderShell(route, path) {
  const { user, school } = state.me;
  const key = `${user.id}:${user.role}:${user.full_name}:${user.own_absences}:${(user.permissions || []).join()}:${(school.disabled_modules || []).join()}`;
  if (shellKey !== key || !document.getElementById('view')) {
    shellKey = key;
    appRoot.innerHTML = String(html`
      <div class="shell">
        <nav class="tabbar" aria-label="Navegación principal">
          <span class="tab-glider" aria-hidden="true"></span>
          <button type="button" class="side-brand" data-account-menu aria-haspopup="dialog" aria-label="Tu cuenta: ${user.full_name}">
            ${avatar(user.full_name)}
            <span class="side-brand-text"><strong>${user.full_name}</strong><small>${school.name}</small></span>
            ${icon('chevron', 16)}
          </button>
          ${navItems(user).map(
            (item) => html`<a class="tab" href="#${item.path}" data-path="${item.path}"
                data-match="${(item.match || [item.path]).join(',')}">
                <span class="tab-icon">${icon(item.icon, 22)}${item.badge ? raw('<b class="dot" data-unread hidden></b>') : ''}${item.path === '/more' ? '' : html`<b class="dot tab-count" data-tab-count="${item.path}" hidden></b>`}</span>
                <span>${item.label}</span></a>`,
          )}
        </nav>
        <div class="main-col">
          <header class="topbar">
            <button class="icon-btn" data-back aria-label="Volver">${icon('back', 22)}</button>
            <button type="button" class="topbar-logo me-btn" data-account-menu aria-haspopup="dialog" aria-label="Tu cuenta: ${user.full_name}">
              ${avatar(user.full_name, 'sm')}
              <img class="me-btn-badge" src="${appIcon()}" alt="" width="16" height="16" data-app-icon>
            </button>
            <div class="topbar-title"><h1 id="page-title"></h1><small>${user.full_name.split(' ')[0]} · ${school.name}</small></div>
            <span class="topbar-extra" data-topbar-extra></span>
            <a class="icon-btn" href="#/notifications" aria-label="Avisos">${icon('bell', 22)}<b class="dot" data-unread hidden></b></a>
          </header>
          <main id="view" class="view"></main>
        </div>
      </div>`);
    for (const btn of appRoot.querySelectorAll('[data-account-menu]')) btn.addEventListener('click', () => openAccountMenu(btn));
    appRoot.querySelector('[data-back]').addEventListener('click', () => {
      if (history.length > 1) history.back();
      else go(homePath());
    });
    setUnread(state.unread);
    setTabCounts(state.tabCounts);
  }
  document.body.classList.remove('bare');
  const title = typeof route.title === 'function' ? route.title() : route.title || '';
  document.getElementById('page-title').textContent = title;
  document.title = `${title ? `${title} · ` : ''}Hallway`;
  appRoot.querySelector('.topbar').classList.toggle('has-back', !!route.back);
  // A button a screen puts next to the bell (the turn's «Mensajes»): only while that screen is open.
  const extra = appRoot.querySelector('[data-topbar-extra]');
  if (extra) extra.innerHTML = '';
  // The tab whose path matches best (/turns/panel/… is Datos, not Turnos).
  const fit = (tab) => Math.max(0, ...tab.dataset.match.split(',')
    .filter((m) => path === m || path.startsWith(m.endsWith('/') ? m : `${m}/`)).map((m) => m.length));
  const tabs = [...appRoot.querySelectorAll('.tab')];
  const best = Math.max(0, ...tabs.map(fit));
  for (const tab of tabs) {
    const active = best > 0 && fit(tab) === best;
    tab.classList.toggle('active', active);
    if (active) tab.setAttribute('aria-current', 'page');
    else tab.removeAttribute('aria-current');
  }
  moveGlider();
}

/**
 * The pill behind the open tab glides to the one you open, taking its color. On the phone it sits behind the icon;
 * on the side bar (computer) behind the whole row. Without an open tab (a screen from Más) it fades out.
 */
function moveGlider({ instant = false } = {}) {
  const bar = appRoot.querySelector('.tabbar');
  const glider = bar?.querySelector('.tab-glider');
  if (!glider) return;
  const tab = bar.querySelector('.tab.active');
  if (!tab) {
    glider.classList.remove('is-on');
    return;
  }
  const side = matchMedia('(min-width: 900px)').matches;
  const target = side ? tab : tab.querySelector('.tab-icon');
  const box = bar.getBoundingClientRect();
  const r = target.getBoundingClientRect();
  if (!r.width) return;
  const style = getComputedStyle(tab);
  // The first time (or after a resize) it appears in place, without travelling from the corner.
  const jump = instant || !glider.classList.contains('is-on');
  glider.classList.toggle('no-move', jump);
  glider.style.width = `${r.width}px`;
  glider.style.height = `${r.height}px`;
  glider.style.transform = `translate(${r.left - box.left - bar.clientLeft + bar.scrollLeft}px, ${r.top - box.top - bar.clientTop + bar.scrollTop}px)`;
  glider.style.setProperty('--glider', style.getPropertyValue('--tab-soft'));
  glider.style.setProperty('--glider-line', style.getPropertyValue('--tab'));
  glider.classList.add('is-on');
  bar.classList.add('has-glider');
  if (jump) requestAnimationFrame(() => requestAnimationFrame(() => glider.classList.remove('no-move')));
}

let gliderTimer = 0;
window.addEventListener('resize', () => {
  clearTimeout(gliderTimer);
  gliderTimer = setTimeout(() => moveGlider({ instant: true }), 120);
});

let lastPath = null;

/** Where a new screen comes in from: deeper slides in from the right, back from the left, a tab fades up. */
function enterFrom(from, to) {
  if (!from) return 'enter-up';
  if (to.startsWith(`${from}/`)) return 'enter-in';
  if (from.startsWith(`${to}/`)) return 'enter-back';
  return 'enter-up';
}

/** The figures of a screen that just opened count up to their value (not on each refresh, nor with less motion). */
function countUp(root) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  for (const n of root.querySelectorAll('.stat strong')) {
    const end = Number(n.textContent.trim());
    if (!Number.isInteger(end) || end < 2) continue;
    const start = performance.now();
    const step = (now) => {
      const t = Math.min(1, (now - start) / 600);
      n.textContent = String(Math.round(end * (1 - (1 - t) ** 3)));
      if (t < 1 && n.isConnected) requestAnimationFrame(step);
    };
    n.textContent = '0';
    requestAnimationFrame(step);
  }
}

/** Set once the person chose what to do with a draft: the next screen opens without asking again. */
let leaveChosen = false;

async function router(e) {
  // Leaving a screen with text not sent (a link, a tab, the phone's back button): first, what to do with it.
  if (e?.type === 'hashchange' && state.me && !leaveChosen && hasUnsent()) {
    const to = location.hash;
    const from = new URL(e.oldURL).hash || '#/';
    if (to !== from && !to.startsWith('#/login')) {
      history.replaceState(null, '', from);
      if (await confirmLeave()) {
        leaveChosen = true;
        location.hash = to;
      }
      return;
    }
  }
  leaveChosen = false;
  const [rawPath, queryString = ''] = location.hash.replace(/^#/, '').split('?');
  const path = rawPath || '/';
  const query = new URLSearchParams(queryString);

  for (const fn of cleanups) fn();
  cleanups = [];
  // Leaving the screen (the phone's back button, a link) closes whatever window was open on it.
  for (const dlg of document.querySelectorAll('dialog.dialog[open]')) dlg.dispatchEvent(new Event('cancel'));

  let match = null;
  const route = ROUTES.find((r) => (match = path.match(r.re)));
  const user = state.me?.user;

  if (!route) return go(homePath(), { replace: true });
  if (!route.public && !user) {
    // Remember where they were going (e.g. a link from Teams) to continue there after signing in.
    state.nextPath = `${path}${queryString ? `?${queryString}` : ''}`;
    return go('/login', { replace: true });
  }
  if (user?.must_change_password && path !== '/change-password') return go('/change-password', { replace: true });
  if (user && state.needsCode && path !== '/verify-code') return go('/verify-code', { replace: true });
  if (path === '/verify-code' && !state.needsCode) return go(homePath(), { replace: true });
  if (path === '/login' && user) return go(homePath(), { replace: true });
  if (route.allow && !route.allow(user)) return go(homePath(), { replace: true });
  // A module the platform turned off for this school.
  const mod = pathModule(path);
  if (user && mod && !moduleOn(state.me.school, mod)) return go(homePath(), { replace: true });
  if (user && (path === '/turns' || path.startsWith('/turns/')) && !['turns', 'support', 'maintenance'].some((m) => moduleOn(state.me.school, m))) {
    return go(homePath(), { replace: true });
  }

  if (bootScreen && !bootScreen.classList.contains('is-leaving')) {
    bootScreen.classList.add('is-leaving');
    document.body.append(bootScreen);
  }

  const seq = ++navSeq;
  const el = document.createElement('div');
  el.className = `view-inner${path === lastPath ? '' : ` enter ${enterFrom(lastPath, path)}`}`;
  lastPath = path;
  // While it loads: the shape of a screen (grey blocks where the cards will be), not an empty page.
  el.innerHTML = '<div class="loading skeleton" aria-busy="true" aria-label="Cargando"><i></i><i></i><i></i><i></i></div>';

  if (route.bare) {
    shellKey = null;
    document.body.classList.add('bare');
    document.title = 'Hallway';
    appRoot.replaceChildren(el);
  } else {
    renderShell(route, path);
    document.getElementById('view').replaceChildren(el);
  }
  window.scrollTo(0, 0);
  // On phones the content scrolls inside the shell, not the page.
  appRoot.querySelector('.main-col')?.scrollTo(0, 0);

  const ctx = {
    el,
    params: match.slice(1),
    query,
    state,
    isCurrent: () => seq === navSeq,
    onLeave: (fn) => cleanups.push(fn),
    setTitle: (t) => {
      const h = document.getElementById('page-title');
      if (h) h.textContent = t;
    },
    reload: () => router(),
  };

  try {
    await route.view(ctx);
    // What's typed on this screen is kept as a draft until it's sent (drafts.js).
    if (seq === navSeq) watchDrafts(el, path, route.bare ? null : user?.id);
    if (seq === navSeq && el.classList.contains('enter')) countUp(el);
    if (seq === navSeq) leaveBoot();
  } catch (err) {
    if (seq !== navSeq) return;
    leaveBoot();
    if (err?.status !== 401) window.__reportError?.(err, { kind: 'screen' });
    el.innerHTML = String(html`
      <div class="empty">
        ${icon('alert', 40)}
        <h3>No se pudo cargar</h3>
        <p>${err.message}</p>
        <button class="btn btn-secondary" data-retry>${icon('refresh')} Reintentar</button>
      </div>`);
    el.querySelector('[data-retry]').addEventListener('click', () => router());
  }
  if (user && !route.bare) {
    refreshUnread();
    // Turns from earlier days in the services this person attends: asked once per opening.
    if (seq === navSeq) checkCarriedTurns(user);
  }
}

/** An urgent notice while the app is open: alarm on screen (the screen already showing it just refreshes). */
/** A notice was tapped: if it is the other account's, switch to it and open it there. */
function onOpenNotice(e) {
  const { link, uid } = e.detail;
  const other = otherAccount(uid, state.me);
  if (other) switchAccount(other.id, state.me, link).catch((err) => toast(err.message, 'error'));
  else if (link) location.hash = link;
}

function onPush(e) {
  refreshUnread();
  const notice = e.detail;
  if (!notice?.urgent || !state.me) return;
  const other = otherAccount(notice.uid, state.me);
  if (other) {
    // The other account's notice rings here too, saying whose it is; opening it switches account.
    showAlarm({ ...notice, body: [`Para ${other.name}`, notice.body].filter(Boolean).join(' · ') }, {
      onOpen: () => switchAccount(other.id, state.me, notice.link || '#/').catch((err) => toast(err.message, 'error')),
    });
    return;
  }
  if (document.visibilityState !== 'visible') {
    blinkTitle(/^#\/turns\/\d+$/.test(notice.link || '') ? 'Turno nuevo' : 'Aviso urgente');
    return;
  }
  if (notice.link && location.hash === notice.link) return;
  showAlarm(notice, {
    onOpen: () => {
      if (notice.link) location.hash = notice.link;
    },
    // Closing it counts as seen: no more repeats of that notice.
    onClose: () => notice.link && markAlertsRead(notice.link).catch(() => {}),
  });
}

function sessionEnded() {
  if (!state.me) return;
  state.me = null;
  toast('Tu sesión expiró. Vuelve a entrar.', 'error');
  go('/login', { replace: true });
}

/**
 * The creator's error history: what failed on a button (busy), when a screen didn't load and the app's own crashes,
 * with the screen and the details. At most one report per message every 10 seconds.
 */
function watchErrors() {
  const recent = new Map();
  const send = (err, extra = {}) => {
    const message = String(err?.message || err || 'Error').slice(0, 1000);
    const key = `${location.hash}|${message}`;
    if (Date.now() - (recent.get(key) || 0) < 10_000) return;
    recent.set(key, Date.now());
    sendErrorReport({
      kind: extra.kind || (err?.status ? 'server' : err?.name || 'error'),
      message,
      detail: [extra.where ? `Botón: ${extra.where}` : null, err?.stack || null].filter(Boolean).join('\n').slice(0, 8000) || null,
      route: location.hash.slice(0, 300) || '#/',
      status: Number.isInteger(err?.status) ? err.status : null,
    });
  };
  setErrorReporter(send);
  window.__reportError = send;
  window.addEventListener('error', (e) => {
    // Pictures that don't load and the browser's extensions aren't the app's.
    if (!e.error || !String(e.filename || '').includes(location.host)) return;
    send(e.error, { kind: 'crash' });
  });
  window.addEventListener('unhandledrejection', (e) => {
    const err = e.reason;
    if (err?.status === 401 || /Sin conexión|Failed to fetch|NetworkError|Load failed/i.test(String(err?.message || ''))) return;
    send(err, { kind: 'crash' });
  });
}

async function boot() {
  watchErrors();
  initLanguage();
  initPwa();
  unlockAudio();
  restoreBranding();
  adoptSchoolFromUrl();
  await adoptAccountFromUrl().catch(() => {});
  try {
    state.me = await getMe();
  } catch (err) {
    toast(err.message, 'error');
  }
  if (state.me) state.needsCode = await needsDailyCode(state.me).catch(() => false);
  if (state.me) {
    // The school may have changed its code or icon since this device last saw it.
    rememberSchool(state.me.school);
    applyBranding(state.me.school);
  }

  window.addEventListener('hashchange', router);
  window.addEventListener('lah:unauthorized', sessionEnded);
  window.addEventListener('lah:signed-out', sessionEnded);
  window.addEventListener('lah:push', onPush);
  // Another language: the screen draws again (dates and times too).
  window.addEventListener('lah:language', () => router());
  window.addEventListener('lah:open-notice', onOpenNotice);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') refreshUnread();
  });
  poll(refreshUnread, 60000);

  if (state.me) {
    syncPush();
    reportAppVersion(state.me.user.id);
  }
  if (!location.hash || location.hash === '#' || location.hash === '#/') go(homePath(), { replace: true });
  else router();
}

// Every module loaded: boot.js doesn't need to offer «Actualizar».
window.hallwayStarted?.();
boot();
