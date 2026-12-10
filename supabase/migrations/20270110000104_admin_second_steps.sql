-- The Admin manages anyone's second step (their own included): sees the authenticator app and the passkeys of a
-- person and removes them, without the 6-digit code. Removing one's own authenticator app also lets an Admin add a
-- passkey when they don't have the right code (two accounts with two «Hallway» entries in the app, for example).

/** The ways a person of the school verifies: { totp: { created_at } | null, passkeys: [{ id, name, created_at, last_used_at }] }. Admins only. */
create or replace function public.admin_second_steps(p_user uuid)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  me public.profiles := private.require_profile();
begin
  if not private.is_admin(me) then raise exception 'Solo el Admin maneja la verificación en dos pasos de otras personas.'; end if;
  if not exists (select 1 from public.profiles p where p.id = p_user and p.school_id = me.school_id) then
    raise exception 'No se encontró a esa persona.';
  end if;
  return jsonb_build_object(
    'totp', (select jsonb_build_object('created_at', min(f.created_at)) from auth.mfa_factors f
      where f.user_id = p_user and f.factor_type = 'totp' and f.status = 'verified' having count(*) > 0),
    'passkeys', coalesce((select jsonb_agg(jsonb_build_object('id', w.id, 'name', w.friendly_name, 'created_at', w.created_at,
        'last_used_at', w.last_used_at) order by w.created_at)
      from auth.webauthn_credentials w where w.user_id = p_user), '[]'::jsonb));
end;
$$;
revoke execute on function public.admin_second_steps(uuid) from public, anon;
grant execute on function public.admin_second_steps(uuid) to authenticated;

/**
 * Removes one passkey (p_passkey) or the authenticator app (p_totp) of a person of the school. Admins only. It goes in
 * the history; the person hears it when it isn't themselves.
 */
create or replace function public.admin_remove_second_step(p_user uuid, p_passkey uuid, p_totp boolean)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  me public.profiles := private.require_profile();
  who public.profiles;
  v_name text;
begin
  if not private.is_admin(me) then raise exception 'Solo el Admin maneja la verificación en dos pasos de otras personas.'; end if;
  select * into who from public.profiles p where p.id = p_user and p.school_id = me.school_id;
  if who.id is null then raise exception 'No se encontró a esa persona.'; end if;
  if (p_passkey is null) = (not coalesce(p_totp, false)) then raise exception 'Elige qué quitar.'; end if;

  if p_passkey is not null then
    delete from auth.webauthn_credentials w where w.id = p_passkey and w.user_id = who.id returning coalesce(w.friendly_name, 'Passkey') into v_name;
    if v_name is null then raise exception 'Esa passkey ya no está.'; end if;
    v_name := 'la passkey «' || regexp_replace(v_name, ' · [a-z0-9]{4}$', '') || '»';
  else
    delete from auth.mfa_factors f where f.user_id = who.id and f.factor_type = 'totp';
    if not found then raise exception 'No tiene la app de autenticación configurada.'; end if;
    v_name := 'la app de autenticación';
  end if;

  perform private.log_activity(me.school_id, me.id,
    case when who.id = me.id then 'Quitó de su verificación en dos pasos ' || v_name
      else format('Quitó %s de %s', v_name, who.full_name) end,
    null, '#/employees/' || who.id, who.id);
  if who.id <> me.id then
    perform private.notify(array[who.id], '🔐 Cambió tu verificación en dos pasos',
      format('%s quitó %s de tu cuenta. Puedes configurarla de nuevo en Mi perfil.', me.full_name, v_name), '#/profile');
  end if;
end;
$$;
revoke execute on function public.admin_remove_second_step(uuid, uuid, boolean) from public, anon;
grant execute on function public.admin_remove_second_step(uuid, uuid, boolean) to authenticated;
