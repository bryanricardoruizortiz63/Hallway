-- Enfermería, Trabajo Social and the other services, asked by the school:
--   1. Notices only to whoever is available. Whoever attends a service and marked «Almuerzo», «En reunión» or «Fuera
--      hasta…», or is absent right now, doesn't get the service's notices (new turns, late students, messages); the
--      ones available do. If nobody is available, everyone gets them, as before (nothing is lost).
--   2. «Buscar turnos» (and the PDF it saves) only shows the turns of the services the person attends. Whoever attends
--      no service (Secretaría, for example) and whoever has «Ver el detalle de los turnos» or «En vivo» keep seeing all.
--   3. Enfermería: «Lo vinieron a buscar» with where the student goes: picked up here, to the office or to the gate.
--      Going to the office or the gate, Seguridad hears it, and the teacher that they won't come back to class.
--   4. Medicamentos without the daily list: a dose of right now for any student, «Ya se medicó» (it's only written down,
--      nobody is called) or «Llamarlo ahora» (a turn already called, like the ones of the list). They show in «Hoy» and
--      in the record like the others, and are marked the same way.

-- ---------------------------------------------------------------------------
-- 1. Notices to whoever is available
-- ---------------------------------------------------------------------------

/** Whoever attends the service and isn't away (lunch, meeting, out) or absent now; all of them when nobody is available. */
create or replace function private.service_staff_ids(p_service_id bigint, p_exclude uuid)
returns uuid[]
language sql stable security definer set search_path = ''
as $$
  with staff as (
    select p.id,
      private.staff_status(st) = 'available' and not private.absent_at(p.id, private.school_now(p.school_id)) as ready
    from public.school_services s
    join public.profiles p on p.school_id = s.school_id
    left join public.service_staff_status st on st.user_id = p.id
    where s.id = p_service_id and p.active and private.roles_of(p) && s.roles and p.id is distinct from p_exclude
  )
  select coalesce(case when bool_or(ready) then array_agg(id) filter (where ready) else array_agg(id) end, '{}') from staff
$$;

-- ---------------------------------------------------------------------------
-- 2. «Buscar turnos»: the services one attends
-- ---------------------------------------------------------------------------

/**
 * Whether a turn of this service is in what this person may search: all of them for whoever sees the whole school
 * («Ver el detalle de los turnos», «En vivo») or attends no service; otherwise only the services they attend.
 */
create or replace function private.turn_in_scope(me public.profiles, p_service bigint)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select private.history_full(me) or private.can(me, 'live')
    or exists (select 1 from public.school_services s where s.id = p_service and private.roles_of(me) && s.roles)
    or not exists (select 1 from public.school_services s where s.school_id = me.school_id and private.roles_of(me) && s.roles)
$$;
revoke execute on function private.turn_in_scope(public.profiles, bigint) from public, anon, authenticated;

/** As before; «Buscar turnos» counts only for whoever attends no service (they see their own services anyway). */
create or replace function private.sees_all_turns()
returns boolean
language sql stable security definer set search_path = ''
as $$
  select coalesce((select private.history_full(p) or private.can(p, 'live') or private.can(p, 'summary')
    or (private.can(p, 'turn_search')
      and not exists (select 1 from public.school_services s where s.school_id = p.school_id and private.roles_of(p) && s.roles))
    from public.profiles p where p.id = auth.uid() and p.active), false)
$$;

/** As before, only with the turns in this person's scope (private.turn_in_scope). */
create or replace function public.search_turns(p_from date, p_to date, p_name text, p_service bigint, p_group text)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  me public.profiles := private.require_profile();
  v_name text := nullif(btrim(coalesce(p_name, '')), '');
  v_group text := nullif(btrim(coalesce(p_group, '')), '');
  v_tz text := coalesce((select st.time_zone from public.school_settings st where st.school_id = me.school_id), 'America/Puerto_Rico');
begin
  if not (private.can(me, 'turn_search') or private.history_full(me)) then
    raise exception 'No tienes permiso para buscar turnos.';
  end if;
  return coalesce((
    select jsonb_agg(x order by x->>'created_at' desc)
    from (
      select jsonb_build_object(
        'id', r.id, 'service_id', s.id, 'service_name', s.name, 'service_mode', s.mode,
        'student_name', r.student_name, 'group_name', r.group_name, 'room', r.room, 'severity', r.severity,
        'status', r.status, 'outcome', private.turn_outcome_shown(r.outcome, k.ok), 'reason', case when k.ok then d.reason end,
        'reason_detail', case when k.ok and private.is_other_reason(d.reason) then d.note end,
        'cancel_reason', case when k.ok and r.status = 'cancelled' then private.turn_cancel_reason(r.id) end,
        'created_at', r.created_at, 'closed_at', r.closed_at, 'closed_by_name', r.closed_by_name,
        'created_by_name', r.created_by_name, 'handled_by_name', r.handled_by_name) as x
      from public.service_requests r
      join public.school_services s on s.id = r.service_id
      cross join lateral (select private.turn_details_ok(r.service_id, r.created_by) as ok) k
      left join public.service_request_details d on d.request_id = r.id
      where r.school_id = me.school_id and private.turn_in_scope(me, r.service_id)
        and (p_from is null or (r.created_at at time zone v_tz)::date >= p_from)
        and (p_to is null or (r.created_at at time zone v_tz)::date <= p_to)
        and (p_service is null or r.service_id = p_service)
        and (v_group is null or r.group_name = v_group)
        and (v_name is null or r.student_name ilike '%' || v_name || '%' or r.created_by_name ilike '%' || v_name || '%'
             or (k.ok and d.reason ilike '%' || v_name || '%'))
      order by r.created_at desc
      limit 500
    ) t(x)
  ), '[]'::jsonb);
end;
$$;

-- As in 20261222000086, with the turns of the PDF in the same scope as the search.
create or replace function public.seal_document(
  p_kind text, p_format text, p_title text, p_details text default null,
  p_ids bigint[] default null, p_user uuid default null, p_from timestamptz default null, p_to timestamptz default null,
  p_items integer default null
)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  me public.profiles := private.require_profile();
  v_full boolean := private.history_full(me);
  v_content jsonb;
  v_items integer;
  v_hash text;
  v_code text;
  v_at timestamptz := now();
begin
  if p_format not in ('pdf', 'image', 'excel') then raise exception 'Formato no válido.'; end if;
  if coalesce(btrim(p_title), '') = '' then raise exception 'Falta el título del documento.'; end if;
  if (select count(*) from public.document_seals d where d.created_by = me.id and d.created_at > now() - interval '1 hour') >= 200 then
    raise exception 'Se crearon muchos documentos en la última hora. Espera un poco.';
  end if;

  if p_kind = 'absences' then
    if coalesce(cardinality(p_ids), 0) = 0 or cardinality(p_ids) > 500 then raise exception 'Elige de 1 a 500 ausencias.'; end if;
    if not (private.can(me, 'absence_search') or private.can(me, 'absences')) and (
      not private.can(me, 'own_absence_search')
      or exists (select 1 from public.absences a where a.id = any(p_ids) and a.user_id <> me.id)
    ) then
      raise exception 'No tienes permiso para guardar estas ausencias.';
    end if;
    select jsonb_agg(jsonb_build_object(
        'id', a.id, 'employee_name', p.full_name, 'employee_position', p.position, 'groups', to_jsonb(p.groups),
        'start_date', a.start_date, 'end_date', a.end_date, 'partial', a.partial,
        'start_time', to_char(a.start_time, 'HH24:MI'), 'end_time', to_char(a.end_time, 'HH24:MI'),
        'status', a.status, 'category', a.category, 'reason', a.reason, 'no_cover', a.no_cover,
        'covers', (select coalesce(jsonb_agg(c ->> 'name'), '[]'::jsonb) from jsonb_array_elements(coalesce(a.covers, '[]'::jsonb)) c))
        order by a.start_date desc, p.full_name)
      into v_content
    from public.absences a join public.profiles p on p.id = a.user_id
    where a.id = any(p_ids) and a.school_id = me.school_id;
    v_items := coalesce(jsonb_array_length(v_content), 0);

  elsif p_kind = 'turns' then
    if coalesce(cardinality(p_ids), 0) = 0 or cardinality(p_ids) > 500 then raise exception 'Elige de 1 a 500 turnos.'; end if;
    if not (private.can(me, 'turn_search') or v_full) then raise exception 'No tienes permiso para guardar estos turnos.'; end if;
    select jsonb_agg(jsonb_build_object(
        'id', r.id, 'service_name', s.name, 'service_mode', s.mode, 'student_name', r.student_name, 'group_name', r.group_name,
        'room', r.room, 'severity', r.severity, 'reason', case when k.ok then d.reason end, 'status', r.status,
        'outcome', private.turn_outcome_shown(r.outcome, k.ok),
        'created_at', r.created_at, 'closed_at', r.closed_at, 'created_by_name', r.created_by_name,
        'handled_by_name', r.handled_by_name, 'closed_by_name', r.closed_by_name)
        order by r.created_at desc)
      into v_content
    from public.service_requests r
    join public.school_services s on s.id = r.service_id
    cross join lateral (select private.turn_details_ok(r.service_id, r.created_by) as ok) k
    left join public.service_request_details d on d.request_id = r.id
    where r.id = any(p_ids) and r.school_id = me.school_id and private.turn_in_scope(me, r.service_id);
    v_items := coalesce(jsonb_array_length(v_content), 0);

  elsif p_kind = 'history' then
    if not private.can(me, 'history') then raise exception 'No tienes permiso para ver el historial.'; end if;
    if not exists (select 1 from public.profiles p where p.id = p_user and p.school_id = me.school_id) then
      raise exception 'Empleado no encontrado.';
    end if;
    select jsonb_agg(jsonb_build_object('at', x.at, 'actor_name', x.actor_name, 'action', x.action, 'details', x.details,
        'record', case when v_full then x.record end) order by x.at)
      into v_content
    from (
      select l.at, l.actor_name, l.action, l.details, l.record from public.activity_log l
      where l.school_id = me.school_id and (l.actor_id = p_user or l.subject_id = p_user)
        and l.at >= coalesce(p_from, now() - interval '400 days') and l.at < coalesce(p_to, now() + interval '1 day')
      order by l.at desc limit 2000
    ) x;
    v_items := coalesce(jsonb_array_length(v_content), 0);

  elsif p_kind = 'school_history' then
    if not private.can(me, 'history') then raise exception 'No tienes permiso para ver el historial.'; end if;
    select count(*), encode(sha256(convert_to(coalesce(string_agg(
        concat_ws('|', l.id, l.at, l.actor_name, l.action, l.details, case when v_full then l.record end), E'\n' order by l.at, l.id), ''), 'UTF8')), 'hex')
      into v_items, v_hash
    from public.activity_log l
    where l.school_id = me.school_id and l.at >= p_from and l.at < p_to;
    v_content := jsonb_build_object('from', p_from, 'to', p_to);

  elsif p_kind = 'export' then
    v_items := greatest(coalesce(p_items, 0), 0);
    v_content := null;

  else
    raise exception 'Tipo de documento no válido.';
  end if;

  v_hash := coalesce(v_hash, encode(sha256(convert_to(coalesce(v_content::text, '') || '|' || v_items, 'UTF8')), 'hex'));
  loop
    v_code := private.seal_code();
    exit when not exists (select 1 from public.document_seals d where d.code = v_code);
  end loop;
  insert into public.document_seals (code, school_id, kind, format, title, details, items, content, content_hash,
    created_by, created_by_name, created_at)
  values (v_code, me.school_id, p_kind, p_format, left(btrim(p_title), 200), left(nullif(btrim(p_details), ''), 500),
    v_items, v_content, v_hash, me.id, me.full_name, v_at);
  return jsonb_build_object('code', v_code, 'created_at', v_at, 'items', v_items, 'hash', left(v_hash, 12),
    'created_by_name', me.full_name);
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. «Lo vinieron a buscar»: here, to the office or to the gate
-- ---------------------------------------------------------------------------

alter table public.service_requests add column if not exists left_to text check (left_to in ('office', 'gate'));
grant select (left_to) on public.service_requests to authenticated;

-- The view shows it (as in 20270107000102, with left_to at the end).
create or replace view public.service_requests_v with (security_invoker = true) as
select r.id, r.school_id, r.service_id, r.student_id, r.student_name, r.student_key, r.group_name, r.room, r.severity,
  r.status, private.turn_outcome(r.id) as outcome, r.teacher_id, r.teacher_name, r.created_by, r.created_by_name,
  r.created_at, r.handled_by, r.handled_by_name, r.out_of_order, r.called_at, r.sent_at, r.due_at, r.late_at,
  r.arrived_at, r.on_the_way_at, r.returning_at, r.closed_at, r.closed_by_name, s.name as service_name,
  case when s.mode = 'either' then coalesce(r.flow, 'either') else s.mode end as service_mode,
  d.reason, d.note,
  case when r.status = 'waiting' then private.turn_level(r.severity::integer, r.created_at) else null::integer end as level,
  private.turn_position(r.id) as "position", r.return_late_at, d.resolution, r.return_check_at, r.received_at,
  r.received_by_name,
  r.ticket_no, r.channel, r.entered_by_name, r.visitor, r.started_at, r.work_minutes, r.arrive_minutes, r.left_to
from public.service_requests r
join public.school_services s on s.id = r.service_id
left join public.service_request_details d on d.request_id = r.id;

-- As in 20270107000102, with «Lo vinieron a buscar» to the office or the gate.
create or replace function public.advance_turn(p_id bigint, p_step text, p_value text default null)
returns public.service_requests
language plpgsql security definer set search_path = ''
as $$
declare
  me public.profiles := private.require_profile();
  r public.service_requests;
  s public.school_services;
  v_serves boolean;
  v_teacher boolean;
  v_support boolean;
  v_link text := '#/turns/' || p_id;
  v_tag text := 'turn-' || p_id;
  v_who text;
  v_teachers uuid[];
  v_group uuid[];
  v_position int;
  v_old text;
  v_anyone boolean;
  v_mode text;
  v_mins int;
begin
  select * into r from public.service_requests x where x.id = p_id and x.school_id = me.school_id for update;
  if r.id is null then raise exception 'No se encontró el turno.'; end if;
  select * into s from public.school_services x where x.id = r.service_id;
  v_support := s.mode = 'support';
  -- «Decide quien atiende»: the first step chooses for this turn (Llamar / Ya está aquí: to the office; Voy en camino or
  -- Ya lo atendí: to the room).
  v_mode := case when s.mode <> 'either' then s.mode
    when r.flow is not null then r.flow
    when p_step in ('call', 'arrived') then 'visit'
    else 'room' end;
  v_serves := private.roles_of(me) && s.roles;
  v_teacher := case when v_support then r.created_by = me.id or r.teacher_id = me.id
    else r.created_at > now() - interval '24 hours'
      and (r.created_by = me.id or r.teacher_id = me.id or r.group_name = any(private.teaching_groups(me))) end;
  -- A student on the way back may be in anybody's class.
  v_anyone := not v_support and p_step = 'back' and r.status = 'returning';
  if not (v_serves or v_teacher or v_anyone) then raise exception 'No se encontró el turno.'; end if;
  if r.status in ('done', 'cancelled') then raise exception 'Este turno ya terminó.'; end if;
  if v_support and p_step in ('return', 'back', 'missing', 'take') then raise exception 'Paso no válido.'; end if;
  if v_support then
    -- "Proyector o pantalla (204)"
    v_who := coalesce((select d.reason from public.service_request_details d where d.request_id = r.id), 'el pedido')
      || coalesce(' (' || r.room || ')', '');
    v_group := '{}';
  else
    v_who := format('%s (%s)', r.student_name, r.group_name);
    v_group := private.group_teacher_ids(r.school_id, r.group_name, array[me.id, r.teacher_id]);
  end if;
  v_teachers := array_remove(array[r.teacher_id], me.id);
  v_old := r.status;
  if s.mode = 'either' and r.flow is null and p_step in ('call', 'arrived', 'go', 'finish') then
    update public.service_requests set flow = v_mode where id = r.id returning * into r;
  end if;

  if p_step = 'call' and v_support then
    -- «Que venga a la oficina»: the teacher, or a student the teacher sends (with the equipment).
    if not v_serves then raise exception 'Lo marca %.', s.name; end if;
    if r.status <> 'waiting' then raise exception 'Este ticket ya no está en espera.'; end if;
    v_position := private.turn_position(r.id);
    update public.service_requests
    set status = 'called', called_at = now(), due_at = null, remind_at = null, reminders = 0, flow = 'visit',
      visitor = case when p_value = 'student' then 'student' else 'teacher' end,
      handled_by = me.id, handled_by_name = me.full_name, out_of_order = coalesce(v_position, 1) > 1
    where id = r.id returning * into r;
    perform private.close_notifications(v_link);
    perform private.notify_tagged(v_teachers,
      case when r.visitor = 'student' then format('📋 Envía a un estudiante a %s', s.name)
        else format('📋 Ven a la oficina de %s', s.name) end,
      format('Por %s. Te espera %s. %s', v_who, me.full_name,
        case when r.visitor = 'student' then 'Toca «Ya lo envié» cuando salga.' else 'Toca «Voy en camino» cuando salgas.' end),
      v_link, v_tag, false);

  elsif p_step = 'call' then
    if not v_serves then raise exception 'Solo % llama los turnos.', s.name; end if;
    if v_mode <> 'visit' then raise exception 'En % el profesional va al salón: toca «Voy en camino».', s.name; end if;
    if r.status <> 'waiting' then raise exception 'Este turno ya se llamó.'; end if;
    v_position := private.turn_position(r.id);
    -- The time to get there starts with «Ya salió»; until then, reminders.
    update public.service_requests
    set status = 'called', called_at = now(), due_at = null, remind_at = now() + interval '3 minutes', reminders = 0,
      handled_by = me.id, handled_by_name = me.full_name, out_of_order = coalesce(v_position, 1) > 1
    where id = r.id returning * into r;
    perform private.close_notifications(v_link);
    perform private.notify_tagged(v_teachers,
      format('📋 Envía a %s a %s', v_who, s.name),
      'Le toca ahora. Toca «Ya salió» cuando lo envíes. Si ya no está contigo, a los maestros de su grupo también les llegó el aviso.',
      v_link, v_tag, false);
    perform private.notify_tagged(v_group,
      format('📋 Llamaron a %s a %s', v_who, s.name),
      'Le toca ahora. Si está contigo, envíalo y toca «Ya salió».', v_link, v_tag, false);

  elsif p_step = 'go' then
    if not v_serves then raise exception 'Solo % marca que va en camino.', s.name; end if;
    if v_mode = 'visit' then raise exception 'En % el estudiante va a la oficina: toca «Llamar».', s.name; end if;
    if r.status <> 'waiting' then raise exception 'Ya alguien va en camino.'; end if;
    v_position := private.turn_position(r.id);
    update public.service_requests
    set status = 'on_the_way', on_the_way_at = now(), handled_by = me.id, handled_by_name = me.full_name,
      out_of_order = coalesce(v_position, 1) > 1, flow = case when v_support then 'room' else flow end
    where id = r.id returning * into r;
    perform private.close_notifications(v_link);
    if v_support then
      perform private.notify_tagged(v_teachers,
        format('📋 %s va en camino', s.name), format('Va %s por %s.', me.full_name, v_who), v_link, v_tag, false);
    else
      perform private.notify_tagged(v_teachers,
        format('📋 %s va a tu salón por %s', s.name, v_who), format('Va %s.', me.full_name), v_link, v_tag, false);
      perform private.notify_tagged(v_group,
        format('📋 %s va a buscar a %s', s.name, v_who),
        concat_ws(' ', case when r.room is not null then format('Va al salón %s.', r.room) end,
          'Si está contigo, toca «Está conmigo» y pon tu salón.'),
        v_link, v_tag, false);
    end if;

  elsif p_step = 'sent' and v_support then
    -- After «Que venga a la oficina»: the teacher sends a student («Ya lo envié») or goes («Voy en camino»). The time
    -- to get there starts now: this ticket's own, or the service's.
    if not v_teacher then raise exception 'Lo marca quien pidió el ticket.'; end if;
    if r.status <> 'called' or r.visitor is null then raise exception 'Este ticket no está esperando que vengan a la oficina.'; end if;
    v_mins := coalesce(r.arrive_minutes, s.arrive_minutes);
    update public.service_requests
    set status = 'sent', sent_at = now(), due_at = now() + make_interval(mins => v_mins), remind_at = null
    where id = r.id returning * into r;
    perform private.close_notifications(v_link);
    perform private.notify_tagged(coalesce(nullif(array_remove(array[r.handled_by], me.id), '{}'), private.service_staff_ids(s.id, me.id)),
      case when r.visitor = 'student' then format('🚶 Viene un estudiante a %s', s.name)
        else format('🚶 Va a %s: %s', s.name, me.full_name) end,
      format('Por %s. Tiene %s min para llegar.', v_who, v_mins), v_link, v_tag, false);

  elsif p_step = 'sent' then
    if not v_teacher then raise exception 'Lo marca el maestro que tiene al estudiante.'; end if;
    if r.status <> 'called' then raise exception 'Este turno no está esperando que salga el estudiante.'; end if;
    -- Whoever sends the student has them: the next notices go to them. The time to get there starts now: this turn's
    -- own (if the service changed it), or the service's.
    update public.service_requests
    set status = 'sent', sent_at = now(), due_at = now() + make_interval(mins => coalesce(r.arrive_minutes, s.arrive_minutes)), remind_at = null,
      teacher_id = me.id, teacher_name = me.full_name,
      room = case when teacher_id is distinct from me.id then coalesce(me.room, room) else room end
    where id = r.id returning * into r;
    perform private.close_notifications(v_link);

  elsif p_step = 'time' then
    -- «Cambiar el tiempo»: how many minutes this turn has to get there (to the service, or back to class).
    if not v_serves then raise exception 'Lo cambia %.', s.name; end if;
    v_mins := case when p_value ~ '^\d{1,2}$' then p_value::int end;
    if v_mins is null or v_mins not between 1 and 60 then raise exception 'Escribe los minutos para llegar (de 1 a 60).'; end if;
    if r.status not in ('waiting', 'called', 'sent', 'returning') then raise exception 'Este turno ya no va de camino a ningún lugar.'; end if;
    update public.service_requests
    set arrive_minutes = v_mins,
      due_at = case when status = 'sent' then sent_at + make_interval(mins => v_mins)
        when status = 'returning' then returning_at + make_interval(mins => v_mins) else due_at end,
      -- More time than has gone by: not late anymore.
      late_at = case when status = 'sent' and sent_at + make_interval(mins => v_mins) > now() then null else late_at end,
      return_check_at = case when status = 'returning' and returning_at + make_interval(mins => v_mins) > now() and return_late_at is null
        then null else return_check_at end
    where id = r.id returning * into r;
    perform private.add_turn_event(r, me.id, me.full_name, 'time', format('Cambió el tiempo para llegar: %s min', v_mins));
    if r.status in ('sent', 'returning') then
      perform private.notify_tagged(v_teachers, format('⏱️ Nuevo tiempo para %s', v_who),
        format('Ahora tiene %s min para llegar. Lo cambió %s.', v_mins, me.full_name), v_link, v_tag, false);
    end if;

  elsif p_step = 'arrived' and v_support then
    -- «Llegó a la oficina»: after «Que venga a la oficina», or they came on their own.
    if not v_serves then raise exception 'Lo marca %.', s.name; end if;
    if r.status not in ('waiting', 'called', 'sent') then raise exception 'Este ticket no está esperando a nadie en la oficina.'; end if;
    update public.service_requests
    set status = 'arrived', arrived_at = now(), remind_at = null, flow = 'visit', due_at = null,
      handled_by = coalesce(handled_by, me.id), handled_by_name = coalesce(handled_by_name, me.full_name)
    where id = r.id returning * into r;
    perform private.close_notifications(v_link);

  elsif p_step = 'arrived' then
    if not v_serves then raise exception 'Lo marca %.', s.name; end if;
    if v_mode <> 'visit' or r.status not in ('waiting', 'called', 'sent') then
      raise exception 'Este turno no está esperando al estudiante.';
    end if;
    update public.service_requests
    set status = 'arrived', arrived_at = now(), remind_at = null,
      handled_by = coalesce(handled_by, me.id), handled_by_name = coalesce(handled_by_name, me.full_name)
    where id = r.id returning * into r;
    perform private.close_notifications(v_link);
    if r.late_at is not null then
      perform private.notify_tagged(
        array_cat(v_teachers, private.service_staff_ids(s.id, me.id)),
        format('✅ %s llegó a %s', v_who, s.name), format('Lo recibió %s.', me.full_name), v_link, v_tag, false);
    end if;
    perform private.end_turn_alert(r.id, format('Llegó a %s', s.name), me);

  elsif p_step = 'return' then
    if not v_serves then raise exception 'Lo marca %.', s.name; end if;
    if r.status <> 'arrived' then raise exception 'El estudiante no está en %.', s.name; end if;
    update public.service_requests
    set status = 'returning', returning_at = now(), due_at = now() + make_interval(mins => coalesce(r.arrive_minutes, s.arrive_minutes))
    where id = r.id returning * into r;
    perform private.close_notifications(v_link);
    perform private.notify_tagged(v_teachers,
      format('📋 %s regresa al salón', v_who),
      format('Sale de %s. Toca «Llegó al salón» cuando llegue; tiene %s min.', s.name, coalesce(r.arrive_minutes, s.arrive_minutes)), v_link, v_tag, false);
    perform private.notify_tagged(v_group,
      format('📋 %s regresa al salón', v_who),
      format('Sale de %s. Si llega a tu salón, toca «Llegó al salón».', s.name), v_link, v_tag, false);

  elsif p_step = 'back' then
    if not (v_teacher or v_serves or v_anyone) then raise exception 'No se encontró el turno.'; end if;
    if r.status <> 'returning' then raise exception 'Este turno no está esperando que regrese el estudiante.'; end if;
    update public.service_requests
    set status = 'done', outcome = 'returned', closed_at = now(), closed_by_name = me.full_name,
      teacher_id = case when not v_serves then me.id else teacher_id end,
      teacher_name = case when not v_serves then me.full_name else teacher_name end
    where id = r.id returning * into r;
    perform private.close_notifications(v_link);
    if r.return_late_at is not null or r.return_check_at is not null then
      -- Everyone who was asked «¿Ya llegó?» or warned that the student hadn't got to class hears that they did.
      perform private.notify_tagged(
        private.uuid_minus(array_cat(array_cat(v_teachers, v_group), private.service_staff_ids(s.id, null)), array[me.id]),
        format('✅ %s llegó al salón', v_who),
        concat_ws(' ', 'Lo recibió ' || me.full_name, case when not v_serves then 'en el salón ' || me.room end) || '.',
        v_link, v_tag, false);
      perform private.end_turn_alert(r.id, 'Llegó al salón', me);
    else
      -- Whoever sent the student (they may be in another class now).
      perform private.notify_tagged(v_teachers,
        format('✅ %s llegó al salón', v_who),
        case when not v_serves then concat_ws(' ', 'Lo recibió ' || me.full_name, 'en el salón ' || me.room) || '.'
          else format('Lo marcó %s.', me.full_name) end,
        v_link, v_tag, false);
    end if;

  elsif p_step = 'missing' then
    -- «No ha llegado», from a teacher who was asked or from the service: no waiting for the 3 minutes.
    if v_support or not (v_teacher or v_serves) then raise exception 'No se encontró el turno.'; end if;
    if r.status <> 'returning' then raise exception 'Este turno no está esperando que regrese el estudiante.'; end if;
    if r.return_late_at is null then
      perform private.return_overdue(r, me.full_name);
      select * into r from public.service_requests x where x.id = p_id;
    end if;

  elsif p_step = 'finish' then
    if not v_serves then raise exception 'Lo marca %.', s.name; end if;
    if v_support then
      if r.status not in ('waiting', 'on_the_way', 'called', 'sent', 'arrived') then raise exception 'Este ticket no está abierto.'; end if;
      if p_value is null or p_value not in ('attended', 'referred') then raise exception 'Elige cómo terminó.'; end if;
    elsif v_mode = 'visit' then
      if r.status <> 'arrived' then raise exception 'El estudiante no está en %.', s.name; end if;
      -- «Lo vinieron a buscar»: picked up here, or the student goes to the office or the gate to meet them.
      if p_value is null or p_value not in ('picked_up', 'picked_up_office', 'picked_up_gate', 'referred') then
        raise exception 'Elige cómo terminó.';
      end if;
    else
      if r.status not in ('waiting', 'on_the_way') then raise exception 'Este turno no está abierto.'; end if;
      if p_value is null or p_value not in ('attended', 'referred') then raise exception 'Elige cómo terminó.'; end if;
    end if;
    update public.service_requests
    set status = 'done', outcome = case when p_value like 'picked_up%' then 'picked_up' else p_value end,
      left_to = case p_value when 'picked_up_office' then 'office' when 'picked_up_gate' then 'gate' end,
      closed_at = now(), closed_by_name = me.full_name,
      handled_by = coalesce(handled_by, me.id), handled_by_name = coalesce(handled_by_name, me.full_name)
    where id = r.id returning * into r;
    perform private.close_notifications(v_link);
    perform private.notify_tagged(v_teachers,
      case
        when v_support and p_value = 'attended' then format('✅ %s resolvió %s', s.name, v_who)
        when v_support then format('📋 %s: %s necesita seguimiento', s.name, v_who)
        when p_value = 'picked_up' then format('📋 %s: lo recogieron en %s', v_who, s.name)
        when p_value = 'picked_up_office' then format('📋 %s va a la oficina: lo vinieron a buscar', v_who)
        when p_value = 'picked_up_gate' then format('📋 %s va al portón: lo vinieron a buscar', v_who)
        when p_value = 'referred' then format('📋 %s: %s lo refirió', v_who, s.name)
        else format('✅ %s atendió a %s', s.name, v_who) end,
      case when p_value like 'picked_up%' then 'No regresa al salón. ' else '' end || format('Lo marcó %s.', me.full_name),
      v_link, v_tag, false);
    -- On the way to the office or the gate: whoever handles the school's pickups (Seguridad) hears it.
    if r.left_to is not null then
      perform private.notify_tagged(private.uuid_minus(private.perm_ids(r.school_id, 'security', null), array_append(v_teachers, me.id)),
        format('🚸 %s: %s', case r.left_to when 'office' then 'Va a la oficina' else 'Va al portón' end, v_who),
        format('Lo vinieron a buscar. Sale de %s; lo marcó %s.', s.name, me.full_name),
        v_link, v_tag, false);
    end if;

  elsif p_step = 'cancel' then
    if not (v_serves or ((r.created_by = me.id or r.teacher_id = me.id) and r.status in ('waiting', 'called'))) then
      raise exception '%', case when v_support then format('%s ya va en camino: ahora solo %s puede cancelarlo.', s.name, s.name)
        else format('Solo quien lo pidió (antes de que salga el estudiante) o %s pueden cancelarlo.', s.name) end;
    end if;
    update public.service_requests
    set status = 'cancelled', outcome = 'cancelled', closed_at = now(), closed_by_name = me.full_name, remind_at = null
    where id = r.id returning * into r;
    perform private.close_notifications(v_link);
    perform private.end_turn_alert(r.id, 'Se canceló el turno', me);
    perform private.notify_tagged(
      case when v_serves then
          -- Once called, the teachers of the group heard about it too.
          case when v_old = 'called' then private.uuid_minus(array_cat(v_teachers, v_group), array[me.id]) else v_teachers end
        -- The service only needs to hear it once it had called the student (or was on the way).
        when v_old <> 'waiting' then private.service_staff_ids(s.id, me.id)
        else '{}'::uuid[] end,
      format('%s cancelado: %s', case when v_support then 'Pedido' else 'Turno' end, v_who),
      format('%s · lo canceló %s.', s.name, me.full_name), v_link, v_tag, false);

  elsif p_step = 'take' then
    if not v_teacher then raise exception 'Solo los maestros del grupo pueden hacerlo.'; end if;
    if r.status not in ('waiting', 'called', 'on_the_way', 'returning') then raise exception 'Ahora no se puede cambiar quién lo tiene.'; end if;
    if r.teacher_id = me.id then return r; end if;
    update public.service_requests
    set teacher_id = me.id, teacher_name = me.full_name,
      room = coalesce(private.clean_text(regexp_replace(coalesce(p_value, ''), '\s+', ' ', 'g'), 40, 'El salón'), me.room, room)
    where id = r.id returning * into r;
    if v_old = 'called' then perform private.close_notifications(v_link); end if;
    perform private.notify_tagged(v_teachers,
      format('📋 %s está con %s', v_who, me.full_name),
      format('Los avisos de este turno de %s le llegan ahora a %s.', s.name, me.full_name), v_link, v_tag, false);
    -- Whoever is on the way goes to the new room.
    if v_old = 'on_the_way' then
      perform private.notify_tagged(array_remove(array[r.handled_by], me.id),
        case when r.room is not null then format('📋 %s está ahora en el salón %s', v_who, r.room)
          else format('📋 %s está ahora con %s', v_who, me.full_name) end,
        format('Está con %s.', me.full_name), v_link, v_tag, true);
    end if;

  else
    raise exception 'Paso no válido.';
  end if;
  return r;
end;
$$;

-- As in 20270107000102, with where the student went.
create or replace function private.turn_event()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_actor uuid := auth.uid();
  v_name text := (select p.full_name from public.profiles p where p.id = auth.uid());
  v_service text := (select s.name from public.school_services s where s.id = new.service_id);
  v_support boolean := (select s.mode = 'support' from public.school_services s where s.id = new.service_id);
  v_kind text;
  v_what text;
begin
  if tg_op = 'INSERT' then
    if new.entered_by is not null then
      perform private.add_turn_event(new, new.entered_by, new.entered_by_name, 'created',
        format('Registró el ticket a mano: llegó por %s, a nombre de %s', private.channel_text(new.channel), new.created_by_name));
    else
      perform private.add_turn_event(new, coalesce(new.created_by, v_actor), coalesce(new.created_by_name, v_name),
        'created', case when new.status = 'arrived' then 'Anotó que llegó sin turno'
          when v_support then 'Generó el ticket' else 'Pidió el turno' end);
    end if;
    return null;
  end if;

  if new.status is distinct from old.status then
    v_kind := new.status;
    v_what := case new.status
      when 'called' then case when not v_support then 'Lo llamó a ' || v_service
        when new.visitor = 'student' then 'Pidió que un estudiante venga a la oficina'
        else 'Pidió que venga a la oficina' end
      when 'sent' then case when not v_support then 'Marcó que salió del salón'
        when new.visitor = 'student' then 'Envió a un estudiante a la oficina' else 'Va en camino a la oficina' end
      when 'arrived' then case when v_support then 'Marcó que llegó a la oficina' else 'Marcó que llegó a ' || v_service end
      when 'on_the_way' then case when v_support then 'Fue en camino' else 'Fue al salón' end
      when 'returning' then 'Lo envió de regreso al salón'
      when 'done' then case when v_support then 'Cerró el ticket: ' else 'Cerró el turno: ' end || case new.outcome
        when 'returned' then 'regresó al salón'
        when 'picked_up' then case new.left_to when 'office' then 'va a la oficina (lo vinieron a buscar)'
          when 'gate' then 'va al portón (lo vinieron a buscar)' else 'lo recogieron' end
        when 'referred' then case when v_support then 'necesita seguimiento' else 'referido / con seguimiento' end
        when 'attended' then case when v_support then 'resuelto' else 'atendido' end
        when 'unconfirmed' then 'regreso sin confirmar' else 'terminado' end
      when 'cancelled' then case when new.outcome = 'expired'
        then 'Lo cerró el sistema: terminó el horario escolar y no se tomó el turno'
        when v_support then 'Canceló el ticket' else 'Canceló el turno' end
      when 'waiting' then case when old.status = 'cancelled'
        then case when v_support then 'Repuso el ticket cancelado' else 'Repuso el turno cancelado' end
        else 'Lo devolvió a la fila' end
      else 'Cambió el estado' end;
    if new.status in ('done', 'cancelled') then
      -- Closures done through the server (end of the day) carry their own name.
      if new.outcome = 'expired' or (v_actor is null and coalesce(new.closed_by_name, 'Sistema') = 'Sistema') then
        v_actor := null;
        v_name := 'Sistema';
      elsif v_name is null then
        v_name := new.closed_by_name;
      end if;
    end if;
    perform private.add_turn_event(new, v_actor, coalesce(v_name, 'Sistema'), v_kind, v_what);
  end if;

  if new.room is distinct from old.room then
    perform private.add_turn_event(new, auth.uid(),
      coalesce((select p.full_name from public.profiles p where p.id = auth.uid()), 'Sistema'), 'room',
      format('Cambió el salón: %s → %s', coalesce(old.room, '—'), coalesce(new.room, '—')));
  end if;
  if new.severity is distinct from old.severity then
    perform private.add_turn_event(new, auth.uid(),
      coalesce((select p.full_name from public.profiles p where p.id = auth.uid()), 'Sistema'), 'severity',
      format('Cambió la gravedad: %s → %s',
        (array['Baja', 'Media', 'Alta', 'Urgente'])[old.severity], (array['Baja', 'Media', 'Alta', 'Urgente'])[new.severity]));
  end if;
  return null;
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Medicamentos right now, without the daily list
-- ---------------------------------------------------------------------------

/**
 * A dose of right now for any student (not on the daily list): p_action 'given' («Ya se medicó»: only written down) or
 * 'call' («Llamarlo ahora»: a turn «Medicamento» already called, the group's teachers hear it). Whoever attends the service.
 */
create or replace function public.add_medication_dose(p_service bigint, p_name text, p_group text, p_medication text, p_action text)
returns public.medication_doses
language plpgsql security definer set search_path = ''
as $$
declare
  me public.profiles := private.require_profile();
  s public.school_services;
  d public.medication_doses;
  r public.service_requests;
  v_name text := regexp_replace(btrim(coalesce(p_name, '')), '\s+', ' ', 'g');
  v_group text;
  v_med text := private.clean_text(p_medication, 120, 'El medicamento');
  v_now timestamp := private.school_now(me.school_id);
begin
  select * into s from public.school_services x where x.id = p_service and x.school_id = me.school_id;
  if s.id is null or not (private.roles_of(me) && s.roles) then raise exception 'Solo quien atiende el servicio anota medicamentos.'; end if;
  if not s.medication then raise exception '% no lleva el registro de medicamentos.', s.name; end if;
  if p_action is null or p_action not in ('given', 'call') then raise exception 'Elige si ya se medicó o si lo llamas.'; end if;
  if char_length(v_name) < 2 then raise exception 'Escribe el nombre del estudiante.'; end if;
  if char_length(v_name) > 100 then raise exception 'El nombre es demasiado largo (máx. 100 caracteres).'; end if;
  if v_med is null or char_length(v_med) < 2 then raise exception 'Escribe el medicamento.'; end if;
  v_group := private.school_group(me.school_id, p_group);

  insert into public.medication_doses (school_id, service_id, plan_id, day, at_time, student_name, student_key, group_name,
    medication, status, done_at, done_by, done_by_name)
  values (me.school_id, s.id, null, v_now::date, date_trunc('minute', v_now)::time, v_name, private.student_key(v_name), v_group,
    v_med, case when p_action = 'given' then 'given' else 'pending' end,
    case when p_action = 'given' then now() end, case when p_action = 'given' then me.id end,
    case when p_action = 'given' then me.full_name end)
  returning * into d;
  if p_action = 'given' then return d; end if;

  -- «Llamarlo ahora»: the student's open turn in the service, or a new one already called.
  select * into r from public.service_requests x
  where x.service_id = s.id and x.student_key = d.student_key and x.group_name = v_group and x.status not in ('done', 'cancelled')
  order by x.id desc limit 1;
  if r.id is null then
    insert into public.service_requests (
      school_id, service_id, student_id, student_name, student_key, group_name, severity, status,
      created_by, created_by_name, handled_by, handled_by_name, called_at, remind_at, reminders, flow
    ) values (
      s.school_id, s.id, (private.note_student(me, null, v_name, v_group)).id, v_name, d.student_key, v_group, 2, 'called',
      me.id, me.full_name, me.id, me.full_name, now(), now() + interval '3 minutes', 0,
      case when s.mode = 'either' then 'visit' end
    )
    returning * into r;
    insert into public.service_request_details (request_id, school_id, service_id, created_by, reason, note)
    values (r.id, r.school_id, s.id, me.id, 'Medicamento', null);
    perform private.notify_tagged(
      private.group_teacher_ids(s.school_id, v_group, array[me.id]),
      format('💊 Envía a %s (%s) a %s', v_name, v_group, s.name),
      'Le toca su medicamento. Si está contigo, envíalo y toca «Ya salió».',
      '#/turns/' || r.id, 'turn-' || r.id, false);
  end if;
  update public.medication_doses
  set status = 'called', called_at = now(), called_by_name = me.full_name, request_id = r.id
  where id = d.id
  returning * into d;
  return d;
end;
$$;
revoke execute on function public.add_medication_dose(bigint, text, text, text, text) from public, anon;
grant execute on function public.add_medication_dose(bigint, text, text, text, text) to authenticated;

/** «Se medicó», «Ausente», «No se medicó» or undo, for a dose of right now (not on the list): as mark_medication. */
create or replace function public.mark_medication_dose(p_dose bigint, p_status text, p_reason text)
returns public.medication_doses
language plpgsql security definer set search_path = ''
as $$
declare
  me public.profiles := private.require_profile();
  d public.medication_doses;
  r public.service_requests;
  v_reason text := private.clean_text(p_reason, 300, 'La razón');
  v_today date := private.school_now(me.school_id)::date;
begin
  if p_status is null or p_status not in ('given', 'absent', 'not_given', 'pending') then raise exception 'Elige qué pasó.'; end if;
  if p_status = 'not_given' and v_reason is null then raise exception 'Escribe por qué no se medicó.'; end if;
  select * into d from public.medication_doses x where x.id = p_dose and x.school_id = me.school_id;
  if d.id is null or not private.medication_ok(d.service_id) then raise exception 'No se encontró esa dosis.'; end if;
  if d.day > v_today or d.day < v_today - 30 then raise exception 'Solo se marcan los últimos 30 días.'; end if;
  update public.medication_doses
  set status = case when p_status = 'pending' then case when request_id is not null then 'called' else 'pending' end else p_status end,
    reason = case when p_status in ('absent', 'not_given') then v_reason end,
    done_at = case when p_status = 'pending' then null else now() end,
    done_by = case when p_status = 'pending' then null else me.id end,
    done_by_name = case when p_status = 'pending' then null else me.full_name end
  where id = d.id
  returning * into d;

  select * into r from public.service_requests x where x.id = d.request_id and x.status not in ('done', 'cancelled');
  if r.id is not null and p_status = 'given' then
    update public.service_requests
    set status = 'done', outcome = 'returned', closed_at = now(), closed_by_name = me.full_name
    where id = r.id;
    perform private.close_notifications('#/turns/' || r.id);
  elsif r.id is not null and p_status in ('absent', 'not_given') then
    update public.service_requests
    set status = 'cancelled', outcome = 'cancelled', closed_at = now(), closed_by_name = me.full_name
    where id = r.id;
    insert into public.service_request_messages
      (request_id, school_id, service_id, requester_id, student_name, turn_day, author_id, author_name, author_side, kind, body)
    values (r.id, r.school_id, r.service_id, r.created_by, r.student_name, d.day, me.id, me.full_name, 'service', 'cancel',
      case when p_status = 'absent' then coalesce('Ausente: ' || v_reason, 'Ausente') else 'No se medicó: ' || v_reason end);
    perform private.close_notifications('#/turns/' || r.id);
  end if;
  return d;
end;
$$;
revoke execute on function public.mark_medication_dose(bigint, text, text) from public, anon;
grant execute on function public.mark_medication_dose(bigint, text, text) to authenticated;
