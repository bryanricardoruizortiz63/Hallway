-- Soporte IT as a ticket system:
--   1. Every request of a support service (Soporte IT) is a ticket with its own number in that service (#1, #2…), which
--      never repeats, even after the school year's records are deleted.
--   2. Who goes: whoever attends it goes to the room («Voy al salón», as before) or asks the teacher, or a student the
--      teacher sends, to come to the office («Que venga a la oficina» → «Llegó a la oficina»).
--   3. Closing a ticket says what was done (required) and how long it took (minutes, required): the ticket keeps when
--      the work started, how long it took and what was done. What was done can be changed later; every change stays
--      in the ticket's history.
--   4. A ticket entered by hand (manual): for whoever couldn't ask in the app, or a situation that came another way
--      (a parent who wrote an email, a phone call…). It says who entered it, how it came (email, phone, in person,
--      other), when it happened, for whom (a person of the school, or a name) and, if it was already handled, what was
--      done and how long it took.
--   5. Whoever asked keeps seeing their tickets (with what was done) after they're closed: «Mis tickets».
--   6. For whoever attends the service: the tickets of a period (to search and filter them in the app and download the
--      report), and each person's earlier tickets.
-- The turns of the other services don't change.

-- ---------------------------------------------------------------------------
-- The ticket's data
-- ---------------------------------------------------------------------------

alter table public.service_requests
  add column if not exists ticket_no integer,
  -- How it came: app (asked in Hallway), email, phone, in_person, other.
  add column if not exists channel text check (channel in ('app', 'email', 'phone', 'in_person', 'other')),
  -- Who entered it by hand (manual tickets).
  add column if not exists entered_by uuid references public.profiles (id) on delete set null,
  add column if not exists entered_by_name text,
  -- «Que venga a la oficina»: who comes, the teacher or a student the teacher sends.
  add column if not exists visitor text check (visitor in ('teacher', 'student')),
  -- When the work started and how long it took (minutes).
  add column if not exists started_at timestamptz,
  add column if not exists work_minutes integer check (work_minutes between 1 and 1440);

create unique index if not exists service_requests_ticket_no on public.service_requests (service_id, ticket_no)
  where ticket_no is not null;

-- The last number given in each service: numbers never repeat, even after the records are deleted.
alter table public.school_services add column if not exists ticket_seq integer not null default 0;

-- What was done: up to 1,000 characters (it was 300).
alter table public.service_request_details drop constraint if exists service_request_details_resolution_check;
alter table public.service_request_details add constraint service_request_details_resolution_check
  check (char_length(resolution) <= 1000);

-- The support requests that already exist get their numbers, oldest first, and come from the app.
with numbered as (
  select r.id, row_number() over (partition by r.service_id order by r.created_at, r.id) as n
  from public.service_requests r
  join public.school_services s on s.id = r.service_id
  where s.mode = 'support' and r.ticket_no is null
)
update public.service_requests r set ticket_no = n.n from numbered n where n.id = r.id;

update public.service_requests r set channel = 'app'
from public.school_services s
where s.id = r.service_id and s.mode = 'support' and r.channel is null;

update public.school_services s
set ticket_seq = greatest(s.ticket_seq, coalesce((select max(r.ticket_no) from public.service_requests r where r.service_id = s.id), 0));

/** The next number of a support service's ticket (and «app» when nobody said how it came). */
create or replace function private.ticket_number()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.ticket_no is null then
    -- The service's row is locked while the number is taken: two tickets at once never get the same number.
    update public.school_services s set ticket_seq = s.ticket_seq + 1
    where s.id = new.service_id and s.mode = 'support'
    returning s.ticket_seq into new.ticket_no;
    if new.ticket_no is not null and new.channel is null then new.channel := 'app'; end if;
  end if;
  return new;
end;
$$;
revoke execute on function private.ticket_number() from public, anon, authenticated;

drop trigger if exists service_requests_ticket_number on public.service_requests;
create trigger service_requests_ticket_number before insert on public.service_requests
  for each row execute function private.ticket_number();

-- The new columns can be read like the others (the table's columns are granted one by one, see 20261222000086).
grant select (ticket_no, channel, entered_by, entered_by_name, visitor, started_at, work_minutes)
  on public.service_requests to authenticated;

/** A support service (Soporte IT). */
create or replace function private.is_support(p_service bigint)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (select 1 from public.school_services s where s.id = p_service and s.mode = 'support')
$$;
revoke execute on function private.is_support(bigint) from public, anon;
grant execute on function private.is_support(bigint) to authenticated;

/** How a ticket came, in words. */
create or replace function private.channel_text(p_channel text)
returns text
language sql immutable set search_path = ''
as $$
  select case p_channel when 'email' then 'correo electrónico' when 'phone' then 'teléfono'
    when 'in_person' then 'en persona' when 'other' then 'otro medio' else 'la app' end
$$;

-- Same as in 20261222000086, with the ticket's data at the end.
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
  r.ticket_no, r.channel, r.entered_by_name, r.visitor, r.started_at, r.work_minutes
from public.service_requests r
join public.school_services s on s.id = r.service_id
left join public.service_request_details d on d.request_id = r.id;

-- ---------------------------------------------------------------------------
-- Whoever asked keeps seeing their tickets (as in 20261231000095 and 20261222000086 otherwise)
-- ---------------------------------------------------------------------------

drop policy if exists "Ver turnos" on public.service_requests;
create policy "Ver turnos" on public.service_requests for select to authenticated using (
  school_id = (select private.my_school_id()) and (
    private.serves(service_id)
    or (select private.sees_all_turns())
    or (created_by = (select auth.uid()) and status <> all (array['done', 'cancelled']))
    or (created_by = (select auth.uid()) and private.is_support(service_id))
    or (created_at > now() - interval '24 hours' and (
      created_by = (select auth.uid()) or teacher_id = (select auth.uid())
      or group_name = any (coalesce((select private.teaching_groups(p) from public.profiles p where p.id = (select auth.uid())), '{}'::text[]))))
  )
);

drop policy if exists "Ver motivo del turno" on public.service_request_details;
create policy "Ver motivo del turno" on public.service_request_details for select to authenticated using (
  school_id = (select private.my_school_id())
  and (
    private.serves(service_id)
    or coalesce((select private.history_full(p) from public.profiles p where p.id = (select auth.uid()) and p.active), false)
    or (created_by = (select auth.uid()) and private.is_support(service_id))
    or (created_by = (select auth.uid()) and (
      created_at > now() - interval '24 hours'
      or exists (select 1 from public.service_requests r where r.id = service_request_details.request_id and r.status not in ('done', 'cancelled'))))
  )
);

-- ---------------------------------------------------------------------------
-- The steps: «Que venga a la oficina» and «Llegó a la oficina» for tickets
-- ---------------------------------------------------------------------------

/**
 * Same as in 20261231000095, plus, for tickets (support):
 *   · call: «Que venga a la oficina» (p_value: teacher | student), instead of going to the room; no reminders;
 *   · arrived: «Llegó a la oficina» (after call, or when they came on their own);
 *   · finish from any open step (use close_ticket, which also keeps what was done and how long it took);
 *   · the steps about a student going back to class don't apply.
 */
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
  if v_support and p_step in ('sent', 'return', 'back', 'missing', 'take') then raise exception 'Paso no válido.'; end if;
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
      format('Por %s. Te espera %s.', v_who, me.full_name), v_link, v_tag, false);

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

  elsif p_step = 'sent' then
    if not v_teacher then raise exception 'Lo marca el maestro que tiene al estudiante.'; end if;
    if r.status <> 'called' then raise exception 'Este turno no está esperando que salga el estudiante.'; end if;
    -- Whoever sends the student has them: the next notices go to them. The time to get there starts now.
    update public.service_requests
    set status = 'sent', sent_at = now(), due_at = now() + make_interval(mins => s.arrive_minutes), remind_at = null,
      teacher_id = me.id, teacher_name = me.full_name,
      room = case when teacher_id is distinct from me.id then coalesce(me.room, room) else room end
    where id = r.id returning * into r;
    perform private.close_notifications(v_link);

  elsif p_step = 'arrived' and v_support then
    -- «Llegó a la oficina»: after «Que venga a la oficina», or they came on their own.
    if not v_serves then raise exception 'Lo marca %.', s.name; end if;
    if r.status not in ('waiting', 'called') then raise exception 'Este ticket no está esperando a nadie en la oficina.'; end if;
    update public.service_requests
    set status = 'arrived', arrived_at = now(), remind_at = null, flow = 'visit',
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
    set status = 'returning', returning_at = now(), due_at = now() + make_interval(mins => s.arrive_minutes)
    where id = r.id returning * into r;
    perform private.close_notifications(v_link);
    perform private.notify_tagged(v_teachers,
      format('📋 %s regresa al salón', v_who),
      format('Sale de %s. Toca «Llegó al salón» cuando llegue; tiene %s min.', s.name, s.arrive_minutes), v_link, v_tag, false);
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
      if r.status not in ('waiting', 'on_the_way', 'called', 'arrived') then raise exception 'Este ticket no está abierto.'; end if;
      if p_value is null or p_value not in ('attended', 'referred') then raise exception 'Elige cómo terminó.'; end if;
    elsif v_mode = 'visit' then
      if r.status <> 'arrived' then raise exception 'El estudiante no está en %.', s.name; end if;
      if p_value is null or p_value not in ('picked_up', 'referred') then raise exception 'Elige cómo terminó.'; end if;
    else
      if r.status not in ('waiting', 'on_the_way') then raise exception 'Este turno no está abierto.'; end if;
      if p_value is null or p_value not in ('attended', 'referred') then raise exception 'Elige cómo terminó.'; end if;
    end if;
    update public.service_requests
    set status = 'done', outcome = p_value, closed_at = now(), closed_by_name = me.full_name,
      handled_by = coalesce(handled_by, me.id), handled_by_name = coalesce(handled_by_name, me.full_name)
    where id = r.id returning * into r;
    perform private.close_notifications(v_link);
    perform private.notify_tagged(v_teachers,
      case
        when v_support and p_value = 'attended' then format('✅ %s resolvió %s', s.name, v_who)
        when v_support then format('📋 %s: %s necesita seguimiento', s.name, v_who)
        when p_value = 'picked_up' then format('📋 %s: lo recogieron en %s', v_who, s.name)
        when p_value = 'referred' then format('📋 %s: %s lo refirió', v_who, s.name)
        else format('✅ %s atendió a %s', s.name, v_who) end,
      case p_value when 'picked_up' then 'No regresa al salón. ' else '' end || format('Lo marcó %s.', me.full_name),
      v_link, v_tag, false);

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

-- ---------------------------------------------------------------------------
-- Closing a ticket: what was done and how long it took
-- ---------------------------------------------------------------------------

/**
 * Closes a ticket as «Resuelto» (attended) or «Necesita seguimiento» (referred), with what was done (required) and how
 * long it took, in minutes (required). The work started when they arrived at the office, when whoever attends it went
 * on the way, or else that many minutes before closing.
 */
create or replace function public.close_ticket(p_id bigint, p_outcome text, p_resolution text, p_minutes int)
returns public.service_requests
language plpgsql security definer set search_path = ''
as $$
declare
  me public.profiles := private.require_profile();
  r public.service_requests;
  s public.school_services;
  v_text text := private.clean_text(p_resolution, 1000, 'Lo que se realizó');
begin
  select * into r from public.service_requests x where x.id = p_id and x.school_id = me.school_id;
  if r.id is null then raise exception 'No se encontró el ticket.'; end if;
  select * into s from public.school_services x where x.id = r.service_id;
  if s.mode <> 'support' or not (private.roles_of(me) && s.roles) then raise exception 'Lo cierra %.', s.name; end if;
  if v_text is null then raise exception 'Escribe qué se realizó.'; end if;
  if p_minutes is null or p_minutes not between 1 and 1440 then
    raise exception 'Escribe cuánto tiempo tomó, en minutos (de 1 a 1440).';
  end if;
  perform public.advance_turn(p_id, 'finish', p_outcome);
  update public.service_request_details set resolution = v_text where request_id = r.id;
  update public.service_requests
  set work_minutes = p_minutes,
    started_at = coalesce(started_at, arrived_at, on_the_way_at, closed_at - make_interval(mins => p_minutes))
  where id = r.id
  returning * into r;
  perform private.add_turn_event(r, me.id, me.full_name, 'work',
    format('Anotó lo que se realizó (%s min de trabajo): %s', p_minutes, left(v_text, 200)));
  return r;
end;
$$;
revoke execute on function public.close_ticket(bigint, text, text, int) from public, anon;
grant execute on function public.close_ticket(bigint, text, text, int) to authenticated;

/** What was done (support), while it's open or after it ended; each change stays in the ticket's history. */
create or replace function public.note_turn_resolution(p_id bigint, p_text text)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  me public.profiles := private.require_profile();
  r public.service_requests;
  v_text text := private.clean_text(p_text, 1000, 'Lo que se realizó');
  v_old text;
begin
  select * into r from public.service_requests x where x.id = p_id and x.school_id = me.school_id;
  if r.id is null or not private.serves(r.service_id) then raise exception 'No se encontró el turno.'; end if;
  select d.resolution into v_old from public.service_request_details d where d.request_id = r.id;
  if v_old is not distinct from v_text then return; end if;
  update public.service_request_details set resolution = v_text where request_id = r.id;
  perform private.add_turn_event(r, me.id, me.full_name, 'resolution',
    case when v_text is null then 'Borró lo que se realizó'
      when v_old is null then 'Anotó lo que se realizó: ' || left(v_text, 200)
      else 'Cambió lo que se realizó: ' || left(v_text, 200) end);
end;
$$;

/** How long the work of a closed ticket took (minutes); the change stays in the ticket's history. */
create or replace function public.set_ticket_minutes(p_id bigint, p_minutes int)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  me public.profiles := private.require_profile();
  r public.service_requests;
begin
  select * into r from public.service_requests x where x.id = p_id and x.school_id = me.school_id for update;
  if r.id is null or not private.serves(r.service_id) or not private.is_support(r.service_id) then
    raise exception 'No se encontró el ticket.';
  end if;
  if p_minutes is null or p_minutes not between 1 and 1440 then
    raise exception 'Escribe cuánto tiempo tomó, en minutos (de 1 a 1440).';
  end if;
  if r.status <> 'done' then raise exception 'El tiempo se anota al cerrar el ticket.'; end if;
  if r.work_minutes is not distinct from p_minutes then return; end if;
  update public.service_requests set work_minutes = p_minutes,
    started_at = coalesce(started_at, arrived_at, on_the_way_at, closed_at - make_interval(mins => p_minutes))
  where id = r.id;
  perform private.add_turn_event(r, me.id, me.full_name, 'work',
    format('Cambió el tiempo de trabajo: %s → %s min', coalesce(r.work_minutes::text, '—'), p_minutes));
end;
$$;
revoke execute on function public.set_ticket_minutes(bigint, int) from public, anon;
grant execute on function public.set_ticket_minutes(bigint, int) to authenticated;

-- ---------------------------------------------------------------------------
-- Tickets entered by hand
-- ---------------------------------------------------------------------------

/**
 * A ticket entered by whoever attends the service. p_requester: a person of the school (or null and p_name, e.g.
 * «Madre de Juan Pérez»); p_channel: email | phone | in_person | other; p_at: when it happened (now if null, up to a
 * year back). p_outcome null: it stays open in the line; attended | referred: it's entered already closed, with what
 * was done (p_resolution) and how long it took (p_minutes), both required.
 */
create or replace function public.create_ticket(
  p_service_id bigint, p_requester uuid, p_name text, p_channel text, p_at timestamptz, p_room text,
  p_severity int, p_reason text, p_note text, p_outcome text, p_resolution text, p_minutes int
)
returns public.service_requests
language plpgsql security definer set search_path = ''
as $$
declare
  me public.profiles := private.require_profile();
  s public.school_services;
  p public.profiles;
  r public.service_requests;
  v_name text := private.clean_text(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g'), 80, 'El nombre');
  v_room text := private.clean_text(regexp_replace(coalesce(p_room, ''), '\s+', ' ', 'g'), 40, 'El lugar');
  v_reason text := private.clean_text(p_reason, 40, 'El problema');
  v_note text := private.clean_text(p_note, 500, 'El detalle');
  v_text text := private.clean_text(p_resolution, 1000, 'Lo que se realizó');
  v_at timestamptz := coalesce(p_at, now());
  v_closed timestamptz;
begin
  select * into s from public.school_services x where x.id = p_service_id and x.school_id = me.school_id;
  if s.id is null or s.mode <> 'support' then raise exception 'No se encontró el servicio.'; end if;
  if not (private.roles_of(me) && s.roles) then raise exception 'Solo quien atiende % registra tickets a mano.', s.name; end if;
  if p_requester is not null then
    select * into p from public.profiles x where x.id = p_requester and x.school_id = me.school_id;
    if p.id is null then raise exception 'No se encontró a esa persona.'; end if;
    v_name := p.full_name;
  elsif v_name is null then
    raise exception 'Escribe para quién es el ticket.';
  end if;
  if p_channel is null or p_channel not in ('email', 'phone', 'in_person', 'other') then
    raise exception 'Elige cómo llegó el pedido.';
  end if;
  if v_at > now() + interval '5 minutes' then raise exception 'La fecha no puede ser en el futuro.'; end if;
  if v_at < now() - interval '1 year' then raise exception 'La fecha no puede ser de hace más de un año.'; end if;
  if p_severity is null or p_severity not between 1 and 4 then raise exception 'Elige la gravedad.'; end if;
  if cardinality(s.reasons) > 0 and (v_reason is null or not v_reason = any(s.reasons)) then
    raise exception 'Elige el problema.';
  end if;
  if private.is_other_reason(v_reason) and v_note is null then raise exception 'Escribe cuál es el problema.'; end if;
  if p_outcome is not null then
    if p_outcome not in ('attended', 'referred') then raise exception 'Elige cómo terminó.'; end if;
    if v_text is null then raise exception 'Escribe qué se realizó.'; end if;
    if p_minutes is null or p_minutes not between 1 and 1440 then
      raise exception 'Escribe cuánto tiempo tomó, en minutos (de 1 a 1440).';
    end if;
    v_closed := least(v_at + make_interval(mins => p_minutes), now());
  end if;

  insert into public.service_requests (
    school_id, service_id, room, severity, status, outcome, teacher_id, teacher_name, created_by, created_by_name,
    created_at, channel, entered_by, entered_by_name, handled_by, handled_by_name, closed_at, closed_by_name,
    started_at, work_minutes
  ) values (
    me.school_id, s.id, v_room, p_severity, case when p_outcome is null then 'waiting' else 'done' end, p_outcome,
    p.id, case when p.id is not null then v_name end, p.id, v_name,
    v_at, p_channel, me.id, me.full_name,
    case when p_outcome is not null then me.id end, case when p_outcome is not null then me.full_name end,
    v_closed, case when p_outcome is not null then me.full_name end,
    case when p_outcome is not null then v_at end, case when p_outcome is not null then p_minutes end
  )
  returning * into r;
  insert into public.service_request_details (request_id, school_id, service_id, created_by, created_at, reason, note, resolution)
  values (r.id, me.school_id, s.id, p.id, v_at, v_reason, v_note, v_text);

  if p_outcome is not null then
    perform private.add_turn_event(r, me.id, me.full_name, 'done',
      'Cerró el ticket: ' || case p_outcome when 'attended' then 'resuelto' else 'necesita seguimiento' end);
    perform private.add_turn_event(r, me.id, me.full_name, 'work',
      format('Anotó lo que se realizó (%s min de trabajo): %s', p_minutes, left(v_text, 200)));
  else
    -- The rest of the service sees it in its line.
    perform private.notify_tagged(private.service_staff_ids(s.id, me.id),
      format('📋 %s: %s', s.name, coalesce(v_reason, 'pedido de ayuda')),
      concat_ws(' · ', private.severity_text(p_severity), case when v_room ~ '^[0-9]' then 'salón ' || v_room else v_room end,
        v_note, 'pidió ' || v_name) || '.',
      '#/turns/' || r.id, 'turn-' || r.id, p_severity = 4);
  end if;
  -- The person it's for knows it's on record.
  if p.id is not null and p.id <> me.id then
    perform private.notify_tagged(array[p.id],
      format('📋 %s registró un ticket a tu nombre', s.name),
      concat_ws(' · ', 'Ticket #' || r.ticket_no, coalesce(v_reason, 'pedido de ayuda'), 'lo registró ' || me.full_name) || '.',
      '#/turns/' || r.id, 'turn-' || r.id, false);
  end if;
  return r;
end;
$$;
revoke execute on function public.create_ticket(bigint, uuid, text, text, timestamptz, text, int, text, text, text, text, int)
  from public, anon;
grant execute on function public.create_ticket(bigint, uuid, text, text, timestamptz, text, int, text, text, text, text, int)
  to authenticated;

-- Same as in 20261205000069: a ticket entered by hand is noted by whoever attends the service, at any hour.
create or replace function private.check_service_hours()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  s public.school_services;
  v_why text;
begin
  if new.entered_by is not null then return new; end if;
  select * into s from public.school_services x where x.id = new.service_id;
  v_why := private.service_closed(s);
  if v_why is not null and not exists (
    select 1 from public.profiles p where p.id = new.created_by and private.roles_of(p) && s.roles
  ) then
    raise exception '%', v_why;
  end if;
  return new;
end;
$$;

/** The people a ticket can be entered for: the school's active staff (whoever attends the service). */
create or replace function public.ticket_people(p_service_id bigint)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  me public.profiles := private.require_profile();
begin
  if not (private.serves(p_service_id) and private.is_support(p_service_id)) then raise exception 'No se encontró el servicio.'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('id', p.id, 'name', p.full_name, 'position', p.position, 'room', p.room)
      order by p.full_name)
    from public.profiles p
    where p.school_id = me.school_id and p.active
  ), '[]'::jsonb);
end;
$$;
revoke execute on function public.ticket_people(bigint) from public, anon;
grant execute on function public.ticket_people(bigint) to authenticated;

-- ---------------------------------------------------------------------------
-- Searching and reporting
-- ---------------------------------------------------------------------------

/**
 * A support service's tickets made between two moments, with everything about each one (also the detail that whoever
 * asked wrote: for a ticket it's the problem itself). Whoever attends the service gets the tickets nobody has taken yet,
 * the ones they attended and those of whoever allowed them (as in 20261228000092); the dirección, all of them.
 */
create or replace function public.service_tickets(p_service_id bigint, p_from timestamptz, p_to timestamptz)
returns table (
  id bigint, ticket_no integer, status text, outcome text, severity smallint, reason text, note text, resolution text,
  room text, channel text, created_by uuid, created_by_name text, entered_by_name text, handled_by uuid,
  handled_by_name text, closed_by_name text, cancel_reason text, visitor text, flow text, created_at timestamptz,
  received_at timestamptz, received_by_name text, called_at timestamptz, arrived_at timestamptz,
  on_the_way_at timestamptz, started_at timestamptz, closed_at timestamptz, work_minutes integer
)
language plpgsql stable security definer set search_path = ''
as $$
declare
  me public.profiles := private.require_profile();
  v_all boolean := private.sees_whole_service(me);
  v_owners uuid[] := private.service_data_owners(p_service_id, me);
begin
  if not exists (
    select 1 from public.school_services s where s.id = p_service_id and s.school_id = me.school_id and s.mode = 'support'
  ) then
    raise exception 'No se encontró el servicio.';
  end if;
  if not (private.serves(p_service_id) or v_all) then
    raise exception 'Solo quien atiende este servicio y la dirección ven sus tickets.';
  end if;
  return query
    select r.id, r.ticket_no, r.status, r.outcome, r.severity, d.reason, d.note, d.resolution, r.room, r.channel,
      r.created_by, r.created_by_name, r.entered_by_name, r.handled_by, r.handled_by_name, r.closed_by_name,
      case when r.status = 'cancelled' then private.turn_cancel_reason(r.id) end,
      r.visitor, r.flow, r.created_at, r.received_at, r.received_by_name, r.called_at, r.arrived_at, r.on_the_way_at,
      r.started_at, r.closed_at, r.work_minutes
    from public.service_requests r
    left join public.service_request_details d on d.request_id = r.id
    where r.service_id = p_service_id and r.created_at >= p_from and r.created_at < p_to
      and (v_all or r.handled_by is null or r.handled_by = any(v_owners))
    order by r.id;
end;
$$;
revoke execute on function public.service_tickets(bigint, timestamptz, timestamptz) from public, anon;
grant execute on function public.service_tickets(bigint, timestamptz, timestamptz) to authenticated;

/** The other tickets of whoever asked for this one, in the same service, newest first (for whoever attends it). */
create or replace function public.ticket_history(p_id bigint)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  me public.profiles := private.require_profile();
  r public.service_requests;
begin
  select * into r from public.service_requests x where x.id = p_id and x.school_id = me.school_id;
  if r.id is null or not private.is_support(r.service_id)
    or not (private.serves(r.service_id) or private.sees_whole_service(me)) then
    raise exception 'No se encontró el ticket.';
  end if;
  return coalesce((
    select jsonb_agg(x order by x->>'created_at' desc)
    from (
      select jsonb_build_object('id', o.id, 'ticket_no', o.ticket_no, 'created_at', o.created_at, 'status', o.status,
          'outcome', o.outcome, 'reason', d.reason, 'room', o.room, 'resolution', d.resolution, 'work_minutes', o.work_minutes,
          'handled_by_name', o.handled_by_name) as x
      from public.service_requests o
      left join public.service_request_details d on d.request_id = o.id
      where o.service_id = r.service_id and o.id <> r.id
        and case when r.created_by is not null then o.created_by = r.created_by
          else o.created_by is null and lower(o.created_by_name) = lower(r.created_by_name) end
      order by o.created_at desc
      limit 50
    ) t(x)
  ), '[]'::jsonb);
end;
$$;
revoke execute on function public.ticket_history(bigint) from public, anon;
grant execute on function public.ticket_history(bigint) to authenticated;

/** «Mis tickets»: every ticket this person asked for (or was entered for them), newest first. */
create or replace function public.my_tickets()
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  me public.profiles := private.require_profile();
begin
  return coalesce((
    select jsonb_agg(x order by x->>'created_at' desc)
    from (
      select jsonb_build_object('id', r.id, 'ticket_no', r.ticket_no, 'service_id', s.id, 'service_name', s.name,
          'service_mode', s.mode, 'created_at', r.created_at, 'status', r.status, 'outcome', r.outcome, 'reason', d.reason,
          'room', r.room, 'resolution', d.resolution, 'work_minutes', r.work_minutes, 'handled_by_name', r.handled_by_name,
          'closed_at', r.closed_at, 'channel', r.channel) as x
      from public.service_requests r
      join public.school_services s on s.id = r.service_id and s.mode = 'support'
      left join public.service_request_details d on d.request_id = r.id
      where r.school_id = me.school_id and r.created_by = me.id
      order by r.created_at desc
      limit 300
    ) t(x)
  ), '[]'::jsonb);
end;
$$;
revoke execute on function public.my_tickets() from public, anon;
grant execute on function public.my_tickets() to authenticated;

-- ---------------------------------------------------------------------------
-- The ticket's history and the staff history say «ticket»
-- ---------------------------------------------------------------------------

-- Same as in 20270101000096, with the words of a ticket (support) and who entered it by hand.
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
      when 'sent' then 'Marcó que salió del salón'
      when 'arrived' then case when v_support then 'Marcó que llegó a la oficina' else 'Marcó que llegó a ' || v_service end
      when 'on_the_way' then case when v_support then 'Fue en camino' else 'Fue al salón' end
      when 'returning' then 'Lo envió de regreso al salón'
      when 'done' then case when v_support then 'Cerró el ticket: ' else 'Cerró el turno: ' end || case new.outcome
        when 'returned' then 'regresó al salón' when 'picked_up' then 'lo recogieron'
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

-- Same as in 20270101000096, with the ticket's number and who entered it by hand.
create or replace function private.log_turn()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_service text := (select s.name from public.school_services s where s.id = new.service_id);
  v_what text := private.turn_label(new);
  v_link text := '#/turns/' || new.id;
  v_action text;
begin
  if tg_op = 'INSERT' then
    v_action := case
      when new.entered_by is not null then format('Registró a mano el ticket #%s de %s, a nombre de %s', new.ticket_no, v_service, new.created_by_name)
      -- (The reason isn't saved yet when the ticket is inserted: it goes in the record's details later.)
      when new.ticket_no is not null then format('Generó el ticket #%s en %s', new.ticket_no, v_service)
      when new.status = 'arrived' then format('Anotó en %s a %s que llegó sin turno', v_service, v_what)
      else format('Pidió turno en %s para %s', v_service, v_what) end;
    perform private.log_record(new.school_id, auth.uid(), v_action,
      concat_ws(' · ', (select d.reason from public.service_request_details d where d.request_id = new.id),
        case when new.room is not null then 'salón ' || new.room end,
        case when new.entered_by is not null then 'llegó por ' || private.channel_text(new.channel) end), v_link, private.turn_record(new));
    return null;
  end if;
  if new.status is not distinct from old.status then return null; end if;
  v_action := case new.status
    when 'called' then case when new.ticket_no is not null
      then format('Pidió que vengan a la oficina por el ticket #%s (%s)', new.ticket_no, v_what)
      else format('Llamó a %s a %s', v_what, v_service) end
    when 'sent' then format('Envió a %s a %s', v_what, v_service)
    when 'arrived' then case when new.ticket_no is not null
      then format('Marcó que llegaron a la oficina por el ticket #%s (%s)', new.ticket_no, v_what)
      else format('Marcó que %s llegó a %s', v_what, v_service) end
    when 'on_the_way' then case when new.ticket_no is not null
      then format('Fue a atender el ticket #%s (%s)', new.ticket_no, v_what)
      else format('Fue a atender a %s (%s)', v_what, v_service) end
    when 'returning' then format('Envió de regreso al salón a %s (%s)', v_what, v_service)
    when 'done' then case when new.ticket_no is not null
      then format('Cerró el ticket #%s de %s', new.ticket_no, v_service)
      else format('Cerró el turno de %s en %s', v_what, v_service) end
    when 'cancelled' then case when new.outcome = 'expired'
      then format('El sistema cerró el turno de %s en %s: terminó el horario escolar', v_what, v_service)
      when new.ticket_no is not null then format('Canceló el ticket #%s de %s', new.ticket_no, v_service)
      else format('Canceló el turno de %s en %s', v_what, v_service) end
    when 'waiting' then case when old.status = 'cancelled' then
      case when new.ticket_no is not null then format('Repuso el ticket #%s de %s', new.ticket_no, v_service)
        else format('Repuso el turno de %s en %s', v_what, v_service) end end
    else null end;
  if v_action is null then return null; end if;
  perform private.log_record(new.school_id, auth.uid(), v_action,
    case new.outcome
      when 'returned' then 'Regresó al salón.' when 'picked_up' then 'Lo recogieron.'
      when 'referred' then case when new.ticket_no is not null then 'Necesita seguimiento.' else 'Referido / con seguimiento.' end
      when 'attended' then case when new.ticket_no is not null then 'Resuelto.' else 'Atendido.' end
      when 'expired' then 'Terminó el horario escolar y el turno no se tomó.'
      when 'unconfirmed' then 'Regreso sin confirmar.' else null end,
    v_link, private.turn_record(new));
  return null;
end;
$$;
