-- Soporte IT, «Que venga a la oficina» like Enfermería, and a time each turn can have.
--   · After «Que venga a la oficina» the teacher who asked gets «Ya lo envié» (a student goes) or «Voy en camino» (they
--     go). The time to get there starts then, and whoever attends the service hears it. If it runs out, the service and
--     the teacher hear it (not Seguridad: nobody is lost, it's a ticket).
--   · «Cambiar el tiempo»: whoever attends a service can give one turn more or less time to get there (1 to 60 min),
--     to the service or back to class, before or after it starts. It stays in the turn's history and the teacher hears
--     it. Without a change, the service's time.

alter table public.service_requests add column if not exists arrive_minutes smallint
  check (arrive_minutes between 1 and 60);

-- The table's columns are granted one by one (see 20261222000086).
grant select (arrive_minutes) on public.service_requests to authenticated;

-- The view shows it (as in 20270102000097, with arrive_minutes at the end).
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
  r.ticket_no, r.channel, r.entered_by_name, r.visitor, r.started_at, r.work_minutes, r.arrive_minutes
from public.service_requests r
join public.school_services s on s.id = r.service_id
left join public.service_request_details d on d.request_id = r.id;

-- As in 20270102000097: «Ya lo envié» / «Voy en camino» for tickets, and «Cambiar el tiempo».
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

-- As in 20270102000097: who went to the office, in the ticket's history.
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

-- As in 20270102000097, the same in the staff history.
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
    when 'sent' then case when new.ticket_no is not null
      then format('%s a la oficina por el ticket #%s (%s)', case when new.visitor = 'student' then 'Envió a un estudiante' else 'Fue' end, new.ticket_no, v_what)
      else format('Envió a %s a %s', v_what, v_service) end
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

-- As in 20261214000078: a ticket that runs out of time tells the service and the teacher, not Seguridad.
create or replace function private.check_turn_timers()
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  r public.service_requests;
  s public.school_services;
  a public.student_alerts;
  v_who text;
  v_mins int;
  v_near uuid[];
  v_since text;
  v_answer int;
begin
  -- Called, and nobody has sent the student yet.
  for r in
    select * from public.service_requests x
    where x.status = 'called' and x.remind_at < now()
    for update skip locked
  loop
    select * into s from public.school_services x where x.id = r.service_id;
    v_who := format('%s (%s)', r.student_name, r.group_name);
    v_mins := greatest(1, round(extract(epoch from now() - r.called_at) / 60)::int);
    if r.reminders < private.turn_timing(r.school_id, 'call_reminder', 'times', 4) then
      -- The next time comes from the school's interval (turn_remind_interval).
      update public.service_requests set reminders = reminders + 1, remind_at = now() + interval '3 minutes' where id = r.id;
      -- The previous notice is replaced by the new one.
      perform private.close_notifications('#/turns/' || r.id);
      perform private.notify_tagged(private.call_teacher_ids(r, null),
        format('⏰ %s espera a %s', s.name, v_who),
        format('Lo llamaron hace %s min. Si está contigo, envíalo y toca «Ya salió».', v_mins),
        '#/turns/' || r.id, 'turn-' || r.id, false);
    else
      update public.service_requests set remind_at = null where id = r.id;
      perform private.notify_tagged(private.service_staff_ids(s.id, null),
        format('⏰ Nadie ha enviado a %s', v_who),
        format('Lo llamaron hace %s min y ningún maestro tocó «Ya salió». Puedes esperar, tocar «Llegó» cuando llegue o cancelar el turno.', v_mins),
        '#/turns/' || r.id, 'turn-' || r.id, false);
    end if;
  end loop;

  -- On the way to the service.
  for r in
    select * from public.service_requests x
    where x.status = 'sent' and x.late_at is null and x.due_at < now()
    for update skip locked
  loop
    select * into s from public.school_services x where x.id = r.service_id;
    update public.service_requests set late_at = now() where id = r.id;
    -- A ticket (Soporte IT): nobody is lost, it's someone on the way to the office. The service and whoever sent them.
    if s.mode = 'support' then
      perform private.notify_tagged(array_remove(
        array_append(coalesce(nullif(array_remove(array[r.handled_by], null), '{}'), private.service_staff_ids(s.id, null)), r.teacher_id), null),
        format('⏱️ No ha llegado a %s: ticket #%s', s.name, r.ticket_no),
        format('%s hace %s min.', case when r.visitor = 'student' then 'Se envió a un estudiante' else 'Salió' end,
          greatest(1, round(extract(epoch from now() - r.sent_at) / 60)::int)),
        '#/turns/' || r.id, 'turn-' || r.id, false);
      continue;
    end if;
    v_who := format('%s (%s)', r.student_name, r.group_name);
    v_mins := greatest(1, round(extract(epoch from now() - r.sent_at) / 60)::int);
    v_since := concat_ws(' ', 'Salió', 'del salón ' || r.room, format('hace %s min', v_mins));
    v_near := array_append(private.service_staff_ids(s.id, null), r.teacher_id);
    a := null;
    if not exists (
      select 1 from public.student_alerts x
      where x.school_id = r.school_id and x.resolved_at is null
        and (x.turn_id = r.id or (r.student_id is not null and x.student_id = r.student_id))
    ) then
      insert into public.student_alerts (school_id, student_id, group_name, place, room, note, audience, created_by, created_by_name, turn_id)
      values (r.school_id, r.student_id, r.group_name, format('Iba a %s', s.name), r.room, null,
        'security', r.teacher_id, s.name, r.id)
      returning * into a;
      perform private.notify_tagged(private.uuid_minus(private.perm_ids(r.school_id, 'security', null), v_near),
        format('🚨 No ha llegado a %s: %s', s.name, v_who),
        v_since || '. Si lo ves, toca «Apareció».',
        '#/alerts/missing/' || a.id, 'missing-' || a.id, true);
    end if;
    perform private.notify_tagged(v_near,
      format('⏱️ No ha llegado a %s: %s', s.name, v_who),
      v_since || case when a.id is not null then '. Se avisó a Seguridad.' else '.' end,
      '#/turns/' || r.id, 'turn-' || r.id, true);
  end loop;

  -- On the way back to class, time's up: first the teachers are asked whether the student got there (they may be in
  -- another class, with a teacher who didn't know they were coming back)…
  for r in
    select * from public.service_requests x
    where x.status = 'returning' and x.return_check_at is null and x.return_late_at is null and x.due_at < now()
    for update skip locked
  loop
    select * into s from public.school_services x where x.id = r.service_id;
    update public.service_requests set return_check_at = now() where id = r.id;
    v_who := format('%s (%s)', r.student_name, r.group_name);
    v_mins := greatest(1, round(extract(epoch from now() - r.returning_at) / 60)::int);
    v_answer := private.turn_timing(r.school_id, 'return_answer', 'minutes', 3);
    perform private.close_notifications('#/turns/' || r.id);
    perform private.notify_tagged(
      array_cat(array[r.teacher_id], private.group_teacher_ids(r.school_id, r.group_name, array[r.teacher_id])),
      format('❓ ¿Ya llegó %s al salón?', v_who),
      format('Salió de %s hace %s min. Si está en tu clase, toca «Está en mi clase»; si no, «No ha llegado». Si nadie responde en %s %s, se avisa a Seguridad.',
        s.name, v_mins, v_answer, case when v_answer = 1 then 'minuto' else 'minutos' end),
      '#/turns/' || r.id, 'turn-' || r.id, true);
  end loop;

  -- …and if nobody answers in time, the service, the teachers and Seguridad are told.
  for r in
    select * from public.service_requests x
    where x.status = 'returning' and x.return_late_at is null
      and x.return_check_at < now() - make_interval(mins => private.turn_timing(x.school_id, 'return_answer', 'minutes', 3))
    for update skip locked
  loop
    perform private.return_overdue(r, null);
  end loop;

  -- The end of the day: a return nobody confirmed stays as such; the rest, closed without an outcome. Support
  -- requests wait for the service.
  update public.service_requests x
  set status = case when x.status = 'returning' then 'done' else 'cancelled' end,
    outcome = case when x.status = 'returning' then 'unconfirmed' else 'expired' end,
    closed_at = now(), closed_by_name = 'Sistema', remind_at = null
  where x.status not in ('done', 'cancelled') and x.created_at < now() - interval '14 hours'
    and not exists (select 1 from public.school_services svc where svc.id = x.service_id and svc.mode = 'support');
end;
$$;
