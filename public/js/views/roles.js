// Roles y permisos: an Admin adds, renames and deletes the school's roles (Maestro(a),
// Enfermería, Seguridad…), chooses what each one can do and whether its absences need someone to cover them.
import { deleteRole, getMe, listEmployees, saveRole } from '../backend.js';
import { $, NEEDS_ABSENCES, PERMISSIONS, SEES_OTHERS, busy, dialog, formValues, getSchoolRoles, html, permLabel, toast } from '../lib.js';
import { icon } from '../icons.js';
import { state } from '../store.js';

const BASE = 'Reportar sus propias ausencias';

/** "Ver y confirmar… · Enviar mensajes", only the base permission, or nothing. */
export function permissionSummary(role) {
  const own = role.own_absences !== false;
  const names = PERMISSIONS.filter((p) => role.permissions.includes(p.key)).map((p) => p.label);
  if (!names.length) return own ? `Solo ${BASE.toLowerCase()}` : 'Sin permisos';
  return own ? names.join(' · ') : `${names.join(' · ')} · No reporta sus ausencias`;
}

/** Reloads me() so the role names and permissions are current everywhere. */
async function refreshRoles() {
  const me = await getMe();
  if (me) state.me = me;
}

/** Who has a role (main or other role), active people only. */
const peopleWith = (employees, key) => (employees || []).filter((e) => e.active !== false && (e.role === key || e.extra_roles?.includes(key)));

/**
 * Before saving: what changes and for whom, so nothing is given or taken by accident. Resolves true to save.
 * before/after: permission keys; people: who gets the change.
 */
export async function reviewPermissions({ title, before, after, people = null, ownBefore = null, ownAfter = null }) {
  const give = after.filter((k) => !before.includes(k));
  const take = before.filter((k) => !after.includes(k));
  const ownChange = ownBefore !== null && ownBefore !== ownAfter;
  if (!give.length && !take.length && !ownChange) return true;
  const sensitive = give.filter((k) => SEES_OTHERS.includes(k));
  const missing = after.includes('absences') ? [] : after.filter((k) => NEEDS_ABSENCES.includes(k));
  return dialog({
    title,
    body: html`<div class="stack perm-review">
      ${give.length ? html`<div class="perm-review-block is-give"><strong>${icon('plus', 16)} Le das</strong>
        <ul>${give.map((k) => html`<li>${permLabel(k)}${SEES_OTHERS.includes(k) ? html` <span class="tag tag-warn">Ve datos de otros</span>` : ''}</li>`)}</ul></div>` : ''}
      ${take.length ? html`<div class="perm-review-block is-take"><strong>${icon('x', 16)} Le quitas</strong>
        <ul>${take.map((k) => html`<li>${permLabel(k)}</li>`)}</ul></div>` : ''}
      ${ownChange ? html`<p class="hint">${ownAfter ? 'Ahora reporta sus propias ausencias.' : 'Ya no reporta sus propias ausencias.'}</p>` : ''}
      ${sensitive.length ? html`<p class="status-note warn">${icon('alert', 16)} <span>${sensitive.length === 1 ? 'Este permiso deja' : 'Estos permisos dejan'} ver información de otras personas. Dalo solo si de verdad lo necesita.</span></p>` : ''}
      ${missing.length ? html`<p class="status-note info">${icon('shield', 16)} <span>${missing.map(permLabel).join(', ')}: sin «${permLabel('absences')}» solo verá sus propias ausencias. Nada se marca solo: si lo necesita, márcalo tú.</span></p>` : ''}
      ${people ? html`<p class="hint">${people.length
        ? `Cambia para ${people.length === 1 ? '1 persona' : `${people.length} personas`}: ${people.slice(0, 8).map((e) => e.full_name).join(', ')}${people.length > 8 ? ` y ${people.length - 8} más` : ''}.`
        : 'Nadie tiene este rol todavía.'}</p>` : ''}
    </div>`,
    confirmText: 'Sí, guardar',
    cancelText: 'Revisar',
  });
}

/** Create (no role) or edit a role. Resolves with the saved role, or null if cancelled. employees: to say who it changes for. */
export async function roleDialog(role = null, employees = null) {
  const perms = new Set(role?.permissions || []);
  const coverage = role ? role.coverage : true;
  const ownAbsences = role ? role.own_absences !== false : true;
  let saved = null;
  await dialog({
    title: role ? `Editar «${role.name}»` : 'Nuevo rol',
    body: html`<div class="stack" data-role-form>
      <label class="field"><span>Nombre del rol</span>
        <input name="role_name" maxlength="40" required value="${role?.name || ''}" placeholder="Ej. Enfermería" autocomplete="off"></label>
      <div class="field"><span>Qué puede hacer</span>
        <p class="hint">Solo lo que marques: ningún permiso se marca ni se quita solo. Antes de guardar verás qué cambia.</p>
        <div class="perm-list">
          <label class="choice"><input type="checkbox" name="own_absences" ${ownAbsences ? 'checked' : ''}>
            <span><strong>${BASE}</strong><small>Avisar desde la app que va a faltar y ver sus ausencias. Quítalo para roles
              que no reportan las suyas aquí.</small></span></label>
          ${PERMISSIONS.map(
            (p) => html`<label class="choice"><input type="checkbox" name="perm" value="${p.key}" ${perms.has(p.key) ? 'checked' : ''}>
              <span><strong>${p.label}${SEES_OTHERS.includes(p.key) ? html` <i class="tag tag-warn perm-tag">Ve datos de otros</i>` : ''}</strong><small>${p.hint}</small></span></label>`,
          )}
        </div>
      </div>
      <label class="toggle"><input type="checkbox" name="coverage" ${coverage ? 'checked' : ''}>
        <span class="toggle-ui"></span><span>Sus ausencias necesitan cobertura (sustituto)</span></label>
      <p class="hint">Si está activo, al reportar se pide «Para cubrir» y la ausencia muestra «Cobertura».
        Desactívalo para roles como enfermería, mantenimiento o seguridad.</p>
      <p class="status-note danger" data-role-error hidden></p>
    </div>`,
    confirmText: role ? 'Guardar' : 'Crear rol',
    onOpen(dlg) {
      const form = dlg.querySelector('form');
      form.querySelector('[name=role_name]').focus();
      // Save before closing, so errors (e.g. a repeated name) show in the dialog.
      form.addEventListener(
        'submit',
        (e) => {
          e.preventDefault();
          e.stopImmediatePropagation();
          const v = formValues(form);
          const error = $('[data-role-error]', form);
          error.hidden = true;
          const name = String(v.role_name || '').trim();
          const permissions = [...form.querySelectorAll('[name=perm]:checked')].map((c) => c.value);
          const own = form.querySelector('[name=own_absences]').checked;
          busy(form.querySelector('[type=submit]'), async () => {
            try {
              const ok = await reviewPermissions({
                title: role ? `¿Guardar «${name || role.name}»?` : `¿Crear «${name}»?`,
                before: role ? role.permissions : [],
                after: permissions,
                people: role && employees ? peopleWith(employees, role.key) : null,
                ownBefore: role ? ownAbsences : null,
                ownAfter: own,
              });
              if (!ok) return;
              const res = await saveRole({ key: role?.key, name, permissions, coverage: form.querySelector('[name=coverage]').checked, own_absences: own });
              saved = res.role;
              // What was saved, exactly: if it isn't what was marked, say so instead of closing.
              const lost = permissions.filter((k) => !saved.permissions.includes(k));
              const extra = saved.permissions.filter((k) => !permissions.includes(k));
              await refreshRoles();
              if (lost.length || extra.length) {
                error.textContent = `Se guardó distinto a lo marcado: ${[lost.length ? `faltó ${lost.map(permLabel).join(', ')}` : '', extra.length ? `sobró ${extra.map(permLabel).join(', ')}` : ''].filter(Boolean).join('; ')}. Revísalo.`;
                error.hidden = false;
                return;
              }
              // Closes the dialog (its cancel handler resolves it).
              dlg.dispatchEvent(new Event('cancel'));
            } catch (err) {
              error.textContent = err.message;
              error.hidden = false;
            }
          });
        },
        { capture: true },
      );
    },
  });
  return saved;
}

/** How a person has a permission: «Dado aparte», «Admin» or the roles that give it; null if they don't. */
function howHas(e, key, roles) {
  if (e.perm_denials?.includes(key)) return null;
  if (e.perm_grants?.includes(key)) return 'Dado aparte';
  const keys = [e.role, ...(e.extra_roles || [])];
  if (keys.includes('admin')) return 'Admin';
  const from = roles.filter((r) => keys.includes(r.key) && r.permissions.includes(key)).map((r) => r.name);
  return from.length ? `Por su rol: ${from.join(', ')}` : null;
}

/** «¿Quién puede hacer qué?»: each permission with the people who have it, and why. */
function whoHasSection(employees, roles) {
  const people = employees.filter((e) => e.active !== false);
  return html`<section class="stack who-has">
    <h3 class="section-title">¿Quién tiene cada permiso?</h3>
    <p class="hint">Las personas activas que tienen cada permiso y por qué: por su rol, dado aparte en su ficha, o por ser Admin.
      Para cambiarlo, edita el rol o abre la ficha de la persona.</p>
    <div class="stack" data-who>
      ${PERMISSIONS.map((p) => {
        const list = people.map((e) => [e, howHas(e, p.key, roles)]).filter(([, how]) => how);
        const taken = people.filter((e) => e.perm_denials?.includes(p.key));
        return html`<details class="card who-perm" data-who-perm="${p.key}">
          <summary><strong>${p.label}</strong>
            ${SEES_OTHERS.includes(p.key) ? html`<span class="tag tag-warn perm-tag">Ve datos de otros</span>` : ''}
            <span class="count">${list.length}</span></summary>
          ${list.length
            ? html`<ul class="who-list">${list.map(([e, how]) => html`<li><a href="#/employees/${e.id}">${e.full_name}</a>
                <small class="${how === 'Dado aparte' ? 'is-extra' : ''}">${how}</small></li>`)}</ul>`
            : html`<p class="hint">Nadie lo tiene.</p>`}
          ${taken.length ? html`<p class="hint">Se lo quitaste a: ${taken.map((e) => e.full_name).join(', ')}.</p>` : ''}
        </details>`;
      })}
    </div>
  </section>`;
}

export async function rolesView({ el }) {
  const render = async () => {
    const employees = await listEmployees();
    // With it as their main role or as one of their other roles.
    const count = (key) => employees.filter((e) => e.role === key || e.extra_roles?.includes(key)).length;
    const roles = getSchoolRoles();
    el.innerHTML = String(html`
      <div class="stack">
        <div class="toolbar">
          <p class="muted grow">Elige qué puede hacer cada rol, también si reporta sus propias ausencias.</p>
          <button class="btn btn-primary" data-new>${icon('plus', 18)} Nuevo rol</button>
        </div>
        <div class="list">
          <div class="item role-item">
            <span class="item-icon">${icon('shield')}</span>
            <span class="item-main">
              <strong>Admin</strong>
              <span class="item-sub">Puede hacer todo en la escuela: personal, roles, configuración y todos los módulos</span>
              <span class="item-tags"><span class="tag">${icon('users', 14)} La cuenta admin + ${count('admin')} persona(s)</span></span>
            </span>
          </div>
          ${roles.map((r) => {
          const n = count(r.key);
          return html`<div class="item role-item">
            <span class="item-icon">${icon(r.permissions.length ? 'shield' : 'user')}</span>
            <span class="item-main">
              <strong>${r.name}</strong>
              <span class="item-sub">${permissionSummary(r)}</span>
              <span class="item-tags">
                <span class="tag">${icon('users', 14)} ${n} persona(s)</span>
                ${r.coverage ? html`<span class="tag">Necesita cobertura</span>` : html`<span class="tag">Sin cobertura</span>`}
              </span>
            </span>
            <span class="role-actions">
              <button class="icon-btn" data-edit="${r.key}" aria-label="Editar ${r.name}">${icon('edit', 18)}</button>
              <button class="icon-btn" data-delete="${r.key}" aria-label="Borrar ${r.name}">${icon('trash', 18)}</button>
            </span>
          </div>`;
        })}
        </div>
        <p class="hint"><b>Admin</b> puede hacer todo en la escuela y no se edita aquí: es el rol de la cuenta admin de la escuela,
          y se le puede dar a cualquier persona además del suyo desde su ficha en Personal (<b>Otros roles</b>). Para borrar un rol, primero cambia
          de rol a las personas que lo tienen (también las desactivadas). Nadie puede dar un rol con más permisos que el suyo.
          Para quitarle un permiso a una persona (también a un Admin), apágalo en su ficha en Personal, en <b>Permisos</b>.</p>
        ${whoHasSection(employees, roles)}
      </div>`);

    $('[data-new]', el).addEventListener('click', async () => {
      const role = await roleDialog();
      if (role) {
        toast(`Rol «${role.name}» creado`, 'ok');
        await render();
      }
    });
    for (const btn of el.querySelectorAll('[data-edit]')) {
      btn.addEventListener('click', async () => {
        const role = await roleDialog(roles.find((r) => r.key === btn.dataset.edit), employees);
        if (role) {
          toast('Rol guardado', 'ok');
          await render();
        }
      });
    }
    for (const btn of el.querySelectorAll('[data-delete]')) {
      btn.addEventListener('click', async () => {
        const role = roles.find((r) => r.key === btn.dataset.delete);
        const n = count(role.key);
        if (n) {
          toast(`Hay ${n} persona(s) con el rol «${role.name}». Cámbiales el rol antes de borrarlo.`, 'error');
          return;
        }
        const ok = await dialog({ title: `¿Borrar el rol «${role.name}»?`, confirmText: 'Borrar', danger: true, doubleCheck: true });
        if (!ok) return;
        await busy(btn, async () => {
          await deleteRole(role.key);
          await refreshRoles();
          toast('Rol borrado', 'ok');
          await render();
        });
      });
    }
  };
  await render();
}
