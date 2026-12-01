-- The Admin can do everything except what was taken from them in their file.
-- Until now someone with the Admin role (the school's admin account, or anyone who also has it) could do everything
-- whatever their file said, and their file didn't let anyone take a permission from them: taking «Ver y confirmar
-- ausencias» from the role of a person who also is Admin changed nothing.
--   · Now a permission taken from a person in their file (perm_denials) is taken also if they are Admin.
--   · The Admin can take permissions from another Admin and from themselves; from an Admin they are only taken (an Admin
--     already has the rest). «Personal» (staff) is never taken from an Admin: without it they couldn't open the files
--     to give permissions back.
--   · Managing roles and each person's permissions stays with the Admin role, whatever was taken.

/** As in 20261223000087, with what was taken from an Admin. */
create or replace function private.can(me public.profiles, p_perm text)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select me.id is not null and (
    (private.is_admin(me) and p_perm <> all (coalesce(me.perm_denials, '{}')))
    or p_perm = any(private.perms_of(me)))
$$;

/** As in 20261223000087, with what was taken from an Admin. */
create or replace function private.history_full(p public.profiles)
returns boolean
language sql stable set search_path = ''
as $$
  select (private.is_admin(p) and 'turn_details' <> all (coalesce(p.perm_denials, '{}')))
    or 'turn_details' = any(private.perms_of(p))
$$;

/** As in 20261223000087: also an Admin (themselves included), from whom permissions are only taken, never «Personal». */
create or replace function public.set_user_permissions(p_user uuid, p_grants text[], p_denials text[])
returns text[]
language plpgsql security definer set search_path = ''
as $$
declare
  me public.profiles := private.require_profile();
  v_old public.profiles;
  v_new public.profiles;
  v_grants text[] := array(select distinct x from unnest(coalesce(p_grants, '{}')) x order by 1);
  v_denials text[] := array(select distinct x from unnest(coalesce(p_denials, '{}')) x order by 1);
  v_lines text[];
begin
  if not private.is_admin(me) then raise exception 'Solo el Admin puede dar o quitar permisos a una persona.'; end if;
  select * into v_old from public.profiles where id = p_user and school_id = me.school_id for update;
  if v_old.id is null then raise exception 'No se encontró a esa persona.'; end if;
  if v_grants && v_denials then raise exception 'Un permiso no puede estar dado y quitado a la vez.'; end if;
  if private.is_admin(v_old) then
    -- An Admin already has everything: only what's taken counts.
    v_grants := '{}';
    if 'staff' = any(v_denials) then
      raise exception 'Al Admin no se le puede quitar «%»: lo necesita para abrir las fichas y devolver permisos.', private.perm_label('staff');
    end if;
  end if;

  update public.profiles set perm_grants = v_grants, perm_denials = v_denials, updated_at = now()
  where id = p_user returning * into v_new;

  -- «Le dio: …» · «Le quitó: …» · «Otra vez según su rol: …»
  v_lines := array_remove(array[
    'Le dio: ' || nullif(array_to_string(array(
      select private.perm_label(x) from unnest(v_grants) x where x <> all (v_old.perm_grants) order by 1), ', '), ''),
    'Le quitó: ' || nullif(array_to_string(array(
      select private.perm_label(x) from unnest(v_denials) x where x <> all (v_old.perm_denials) order by 1), ', '), ''),
    'Otra vez según su rol: ' || nullif(array_to_string(array(
      select private.perm_label(x) from unnest(v_old.perm_grants || v_old.perm_denials) x
      where x <> all (v_grants || v_denials) order by 1), ', '), '')
  ], null);
  if cardinality(v_lines) > 0 then
    perform private.log_activity(me.school_id, me.id,
      case when v_new.id = me.id then 'Cambió sus propios permisos' else 'Cambió los permisos de ' || v_new.full_name end,
      array_to_string(v_lines, ' · ') || ' · Ahora puede: '
        || case when private.is_admin(v_new)
          then 'todo' || coalesce(' menos ' || nullif(array_to_string(array(select private.perm_label(x) from unnest(v_denials) x order by 1), ', '), ''), '')
          else coalesce(nullif(array_to_string(array(select private.perm_label(x) from unnest(private.perms_of(v_new)) x), ', '), ''), 'nada más que lo básico') end,
      '#/employees/' || v_new.id, v_new.id);
  end if;
  return private.perms_of(v_new);
end;
$$;
revoke execute on function public.set_user_permissions(uuid, text[], text[]) from public, anon;
grant execute on function public.set_user_permissions(uuid, text[], text[]) to authenticated;
