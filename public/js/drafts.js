// Drafts: what someone types in a form and hasn't sent yet stays on this phone while they type. Coming back to the
// screen brings it back («Borrador sin enviar · Descartar»); leaving the screen with text not sent asks first: keep it
// as a draft, discard it or keep writing. Sending it (the form's button, see busy in lib.js) deletes the draft; if sending fails, it's kept.
//   · Only this phone (localStorage), only for this account; signing out deletes them.
//   · Turns and alerts (they name students): a day. Everything else: a week.
//   · Search and filter forms, passwords and windows (dialogs) aren't kept.
import { dialog, html, toast } from './lib.js';
import { t } from './i18n.js';

const PREFIX = 'lah:draft:';
const DAY = 86_400_000;
const TEXT_TYPES = ['text', 'email', 'tel', 'url', 'number'];

let userId = null;
let path = '';

const store = {
  get(key) {
    try {
      const v = JSON.parse(localStorage.getItem(key) || 'null');
      if (!v || typeof v !== 'object' || !v.fields) return null;
      if (Date.now() - v.at > v.ttl) {
        localStorage.removeItem(key);
        return null;
      }
      return v;
    } catch {
      return null;
    }
  },
  set(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      /* no storage: nothing is kept */
    }
  },
  remove(key) {
    try {
      localStorage.removeItem(key);
    } catch {
      /* best effort */
    }
  },
  keys() {
    try {
      return Object.keys(localStorage).filter((k) => k.startsWith(PREFIX));
    } catch {
      return [];
    }
  },
};

/** The fields a draft keeps: what's written (textareas and text inputs with a name). */
const fieldsOf = (form) => [...form.querySelectorAll('textarea[name], input[name]')]
  .filter((f) => f.tagName === 'TEXTAREA' || TEXT_TYPES.includes(f.type))
  .filter((f) => !f.disabled && !f.readOnly);

/** A form worth keeping: in the screen (not a window), not a search or a filter, with somewhere to write. */
function trackable(form) {
  if (!(form instanceof HTMLFormElement)) return false;
  if (form.closest('dialog')) return false;
  if (form.matches('[data-filters], [data-no-draft], [role=search]')) return false;
  return fieldsOf(form).length > 0;
}

/** Which form of the screen it is: its data-* names, and its place among the screen's forms like it. */
function formKey(form, root) {
  const kind = [...form.attributes].map((a) => a.name).filter((n) => n.startsWith('data-')).sort().join(',') || 'form';
  const same = [...root.querySelectorAll('form')].filter(trackable)
    .filter((f) => ([...f.attributes].map((a) => a.name).filter((n) => n.startsWith('data-')).sort().join(',') || 'form') === kind);
  return `${kind}#${Math.max(0, same.indexOf(form))}`;
}

const keyFor = (form, root) => `${PREFIX}${userId}:${path}|${formKey(form, root)}`;
const changed = (f) => f.value !== f.defaultValue;
/** Something written in it that wasn't there when the screen opened. */
const hasText = (form) => fieldsOf(form).some((f) => changed(f) && f.value.trim() !== '');

function save(form, root) {
  if (!userId || !form.isConnected) return;
  const key = keyFor(form, root);
  const fields = Object.fromEntries(fieldsOf(form).filter(changed).map((f) => [f.name, f.value]));
  if (!Object.values(fields).some((v) => v.trim())) {
    store.remove(key);
    return;
  }
  const short = /^\/(turns|alerts)\b/.test(path);
  store.set(key, { at: Date.now(), ttl: short ? DAY : 7 * DAY, fields });
}

function ago(at) {
  const min = Math.round((Date.now() - at) / 60000);
  if (min < 1) return t('hace un momento');
  const h = Math.round(min / 60);
  return t(min < 60 ? `hace ${min} min` : h < 24 ? `hace ${h} h` : `hace ${Math.round(h / 24)} d`);
}

/** Brings back the draft of a form just shown, if it has one and nothing was written in it yet. */
function restore(form, root, { note }) {
  if (form.dataset.draftSeen) return;
  form.dataset.draftSeen = '1';
  const key = keyFor(form, root);
  const draft = store.get(key);
  if (!draft) return;
  const fields = fieldsOf(form);
  if (fields.some(changed)) return;
  let any = false;
  for (const f of fields) {
    if (typeof draft.fields[f.name] === 'string' && draft.fields[f.name] !== f.value) {
      f.value = draft.fields[f.name];
      f.dispatchEvent(new Event('input', { bubbles: true }));
      any = true;
    }
  }
  if (!any || !note) return;
  const box = document.createElement('div');
  box.className = 'draft-note';
  box.innerHTML = String(html`<span>📝 ${t('Borrador sin enviar')} · ${ago(draft.at)}</span>
    <button type="button" class="btn btn-ghost btn-sm" data-draft-discard>${t('Descartar')}</button>`);
  box.querySelector('[data-draft-discard]').addEventListener('click', () => {
    discardForm(form, root);
    box.remove();
  });
  form.prepend(box);
}

function discardForm(form, root) {
  store.remove(keyFor(form, root));
  for (const f of fieldsOf(form)) {
    if (!changed(f)) continue;
    f.value = f.defaultValue;
    f.dispatchEvent(new Event('input', { bubbles: true }));
  }
  form.querySelector('.draft-note')?.remove();
}

let current = null;

/**
 * Keeps the drafts of the screen just shown (app.js, after each screen). Forms that appear later (a screen that
 * refreshes) get their draft back too, without the note.
 */
export function watchDrafts(root, screenPath, uid) {
  current?.stop();
  userId = uid || null;
  path = screenPath;
  if (!userId) {
    current = null;
    return;
  }
  const timers = new WeakMap();
  const onInput = (e) => {
    const form = e.target.closest?.('form');
    if (!form || !trackable(form) || !root.contains(form)) return;
    delete form.dataset.draftSent;
    clearTimeout(timers.get(form));
    timers.set(form, setTimeout(() => save(form, root), 400));
  };
  // Being sent (busy() in lib.js, the form's send button): the draft goes; if sending fails, it comes back.
  const onSending = (e) => {
    const form = e.target;
    if (!(form instanceof HTMLFormElement) || !root.contains(form) || !trackable(form)) return;
    clearTimeout(timers.get(form));
    store.remove(keyFor(form, root));
    form.dataset.draftSent = '1';
    form.querySelector('.draft-note')?.remove();
  };
  const onUnsent = (e) => {
    const form = e.target;
    if (!(form instanceof HTMLFormElement) || !root.contains(form) || !trackable(form)) return;
    delete form.dataset.draftSent;
    save(form, root);
  };
  root.addEventListener('input', onInput);
  root.addEventListener('change', onInput);
  root.addEventListener('lah:sending', onSending);
  root.addEventListener('lah:unsent', onUnsent);
  const scan = (note) => {
    for (const form of root.querySelectorAll('form')) if (trackable(form)) restore(form, root, { note });
  };
  scan(true);
  const observer = new MutationObserver(() => scan(false));
  observer.observe(root, { childList: true, subtree: true });
  // Leaving the app (another app, locking the phone): what's typed is kept right away.
  const flush = () => {
    if (document.visibilityState !== 'hidden') return;
    for (const form of root.querySelectorAll('form')) if (trackable(form) && !form.dataset.draftSent) save(form, root);
  };
  document.addEventListener('visibilitychange', flush);
  current = {
    root,
    stop() {
      observer.disconnect();
      root.removeEventListener('input', onInput);
      root.removeEventListener('change', onInput);
      root.removeEventListener('lah:sending', onSending);
      root.removeEventListener('lah:unsent', onUnsent);
      document.removeEventListener('visibilitychange', flush);
    },
  };
}

/** The forms of the screen with text not sent. */
function unsent() {
  if (!current?.root.isConnected) return [];
  return [...current.root.querySelectorAll('form')].filter((f) => trackable(f) && !f.dataset.draftSent && hasText(f));
}

/** Whether the screen has text not sent (what confirmLeave would ask about). */
export const hasUnsent = () => unsent().length > 0;

/**
 * Before leaving the screen: with text not sent, asks what to do. Resolves true to leave (kept as a draft or
 * discarded) or false to stay.
 */
export async function confirmLeave() {
  const forms = unsent();
  if (!forms.length) return true;
  const root = current.root;
  for (const f of forms) save(f, root);
  let choice = null;
  await dialog({
    title: t('Tienes texto sin enviar'),
    message: t('Si sales, puedes guardarlo como borrador y seguir después en esta misma pantalla, o descartarlo.'),
    body: html`<div class="stack draft-leave">
      <button type="button" class="btn btn-primary btn-block" data-leave="keep">📝 ${t('Guardar borrador y salir')}</button>
      <button type="button" class="btn btn-ghost-danger btn-block" data-leave="discard">${t('Descartar y salir')}</button>
    </div>`,
    confirmText: t('Seguir escribiendo'),
    cancelText: '',
    onOpen(dlg) {
      for (const b of dlg.querySelectorAll('[data-leave]')) {
        b.addEventListener('click', () => {
          choice = b.dataset.leave;
          dlg.querySelector('[type=submit]').click();
        });
      }
    },
  });
  if (choice === 'keep') {
    toast(t('Borrador guardado: lo encontrarás al volver a esta pantalla.'), 'ok');
    return true;
  }
  if (choice === 'discard') {
    for (const f of forms) {
      store.remove(keyFor(f, root));
      f.dataset.draftSent = '1';
    }
    return true;
  }
  return false;
}

/** Signing out: this account's drafts go. */
export function clearDrafts(uid) {
  for (const k of store.keys()) if (!uid || k.startsWith(`${PREFIX}${uid}:`)) store.remove(k);
}
