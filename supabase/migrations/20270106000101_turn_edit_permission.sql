-- «Editar turnos»: a permission the Admin gives (to a role or to a person) to correct the student of a turn, their
-- name and their grade and group, when it was written wrong. For Enfermería, Trabajo Social and the other services
-- with students (the tickets of Soporte IT are changed with «Editar ticket»).
--   · Any turn of the school, open or closed. What it said before stays in the turn's history, with who changed it
--     and why.
--   · An open turn is linked again to the right student, so the teachers of the new group see it and get its notices.

alter table public.school_roles drop constraint if exists school_roles_permissions_check;
alter table public.school_roles add constraint school_roles_permissions_check
  check (permissions <@ array['absences', 'register', 'staff', 'settings', 'services', 'messages', 'reports', 'live',
    'calendar', 'rooms', 'security', 'visitors', 'maintenance', 'summary', 'history',
    'absence_search', 'turn_search', 'own_absence_search', 'turn_details', 'turn_edit']::text[]);
alter table public.profiles drop constraint if exists profiles_perm_grants_check;
alter table public.profiles add constraint profiles_perm_grants_check
  check (perm_grants <@ array['absences', 'register', 'staff', 'settings', 'services', 'messages', 'reports', 'live',
    'calendar', 'rooms', 'security', 'visitors', 'maintenance', 'summary', 'history',
    'absence_search', 'turn_search', 'own_absence_search', 'turn_details', 'turn_edit']::text[]);
alter table public.profiles drop constraint if exists profiles_perm_denials_check;
alter table public.profiles add constraint profiles_perm_denials_check
  check (perm_denials <@ array['absences', 'register', 'staff', 'settings', 'services', 'messages', 'reports', 'live',
    'calendar', 'rooms', 'security', 'visitors', 'maintenance', 'summary', 'history',
    'absence_search', 'turn_search', 'own_absence_search', 'turn_details', 'turn_edit']::text[]);

create or replace function private.perm_label(p_key text)
returns text
language sql immutable set search_path = ''
as $$
  select case p_key
    when 'absences' then 'Ver y confirmar las ausencias de todos'
    when 'register' then 'Registrar ausencias del personal'
    when 'staff' then 'Administrar el personal'
    when 'calendar' then 'Calendario escolar'
    when 'rooms' then 'Aprobar reservas del salón'
    when 'security' then 'Seguridad'
    when 'visitors' then 'Visitas'
    when 'maintenance' then 'Mantenimiento'
    when 'messages' then 'Enviar mensajes'
    when 'live' then 'En vivo'
    when 'reports' then 'Datos y reportes'
    when 'settings' then 'Configurar la escuela'
    when 'services' then 'Configurar Turnos'
    when 'history' then 'Historial del personal'
    when 'absence_search' then 'Buscar ausencias'
    when 'own_absence_search' then 'Buscar mis ausencias'
    when 'turn_search' then 'Buscar turnos'
    when 'summary' then 'Resumen del día'
    when 'turn_details' then 'Ver el detalle de los turnos'
    when 'turn_edit' then 'Editar turnos'
    else p_key end
$$;

/** Corrects the student of a turn: their name and their grade and group. Whoever has «Editar turnos». */
create or replace function public.edit_turn_student(p_id bigint, p_name text, p_group text, p_why text default null)
returns public.service_requests
language plpgsql security definer set search_path = ''
as $$
declare
  me public.profiles := private.require_profile();
  r public.service_requests;
  s public.school_services;
  v_name text := regexp_replace(btrim(coalesce(p_name, '')), '\s+', ' ', 'g');
  v_group text;
  v_why text := private.clean_text(p_why, 200, 'Por qué');
  v_student bigint;
begin
  if not private.can(me, 'turn_edit') then
    raise exception 'No tienes permiso para editar turnos. Pídeselo al Admin.';
  end if;
  select * into r from public.service_requests x where x.id = p_id and x.school_id = me.school_id for update;
  if r.id is null then raise exception 'No se encontró el turno.'; end if;
  select * into s from public.school_services x where x.id = r.service_id;
  if s.mode = 'support' then raise exception 'Los tickets se cambian con «Editar ticket».'; end if;
  if char_length(v_name) < 2 then raise exception 'Escribe el nombre del estudiante.'; end if;
  if char_length(v_name) > 100 then raise exception 'El nombre es demasiado largo (máx. 100 caracteres).'; end if;
  v_group := private.school_group(me.school_id, p_group);
  if v_name = r.student_name and v_group = r.group_name then
    raise exception 'No cambiaste el nombre ni el grupo.';
  end if;

  -- An open turn: linked to the right student, so the teachers of that group see it.
  v_student := r.student_id;
  if r.status not in ('done', 'cancelled') then
    v_student := (private.note_student(me, null, v_name, v_group)).id;
  end if;

  update public.service_requests
  set student_name = v_name, student_key = private.student_key(v_name), group_name = v_group, student_id = v_student
  where id = r.id;

  perform private.add_turn_event(r, me.id, me.full_name, 'edit',
    left(format('Cambió el estudiante: %s (%s) → %s (%s)', r.student_name, r.group_name, v_name, v_group)
      || coalesce('. Por qué: ' || v_why, ''), 300));
  perform private.log_activity(me.school_id, me.id, 'Editó un turno de ' || s.name,
    format('%s (%s) → %s (%s)', r.student_name, r.group_name, v_name, v_group) || coalesce(' · Por qué: ' || v_why, ''),
    '#/turns/' || r.id, null);

  select * into r from public.service_requests x where x.id = p_id;
  return r;
end;
$$;
revoke execute on function public.edit_turn_student(bigint, text, text, text) from public, anon;
grant execute on function public.edit_turn_student(bigint, text, text, text) to authenticated;
