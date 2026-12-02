-- Tickets (Soporte IT), second round:
--   1. Whoever attends the service can change a ticket after it's done (or while it's open): the problem, the detail,
--      where, how serious, how it ended (Resuelto ↔ Necesita seguimiento), what was done and how long it took. Every
--      change stays in the ticket's history, with who and when.
--   2. They can cancel a ticket that was already done, with a reason (it stays in the ticket's messages and its
--      history). A cancelled ticket can be restored as before.
--   3. Tickets that need follow-up: on the days and at the time each person chooses (Friday at 9:00 a. m. to begin
--      with), every week, every 2 weeks or every 4 weeks, whoever attends the service gets a notice with the tickets
--      closed as «Necesita seguimiento» (only those that have been like that for at least the days they choose), to
--      decide whether to leave them so or close them. Chosen in Mi perfil › Notificaciones.

-- ---------------------------------------------------------------------------
-- Changing a ticket
-- ---------------------------------------------------------------------------

/**
 * Changes a ticket (whoever attends its service). Null leaves a field as it is; p_note = '' erases the detail. The
 * outcome, what was done and the minutes only for a ticket that's done. p_why: why it was changed (optional).
 */
create or replace function public.edit_ticket(
  p_id bigint, p_reason text, p_note text, p_room text, p_severity int, p_outcome text, p_resolution text, p_minutes int,
  p_why text default null
)
returns public.service_requests
language plpgsql security definer set search_path = ''
as $$
declare
  me public.profiles := private.require_profile();
  r public.service_requests;
  s public.school_services;
  d public.service_request_details;
  v_reason text := private.clean_text(p_reason, 40, 'El problema');
  v_note text := private.clean_text(p_note, 500, 'El detalle');
  v_room text := private.clean_text(regexp_replace(coalesce(p_room, ''), '\s+', ' ', 'g'), 40, 'El lugar');
  v_text text := private.clean_text(p_resolution, 1000, 'Lo que se realizó');
  v_why text := private.clean_text(p_why, 300, 'Por qué');
  v_changes text[] := '{}';
  v_tz text;
begin
  select * into r from public.service_requests x where x.id = p_id and x.school_id = me.school_id for update;
  if r.id is null then raise exception 'No se encontró el ticket.'; end if;
  select * into s from public.school_services x where x.id = r.service_id;
  if s.mode <> 'support' then raise exception 'No se encontró el ticket.'; end if;
  if not (private.roles_of(me) && s.roles) then raise exception 'Solo % puede cambiar sus tickets.', s.name; end if;
  if r.status = 'cancelled' then raise exception 'El ticket está cancelado: repónlo para cambiarlo.'; end if;
  select * into d from public.service_request_details x where x.request_id = r.id;

  -- The problem and its detail.
  if v_reason is not null and v_reason is distinct from d.reason then
    if cardinality(s.reasons) > 0 and not v_reason = any(s.reasons) then raise exception 'Elige el problema.'; end if;
    v_changes := v_changes || format('el problema: %s → %s', coalesce(d.reason, '—'), v_reason);
    d.reason := v_reason;
  end if;
  if p_note is not null and v_note is distinct from d.note then
    v_changes := v_changes || format('el detalle: %s', coalesce(left(v_note, 120), '(sin detalle)'));
    d.note := v_note;
  end if;
  if private.is_other_reason(d.reason) and d.note is null then raise exception 'Escribe cuál es el problema.'; end if;

  -- How it ended, what was done and how long it took: only once it's done.
  if r.status = 'done' then
    if p_outcome is not null and p_outcome is distinct from r.outcome then
      if p_outcome not in ('attended', 'referred') then raise exception 'Elige cómo terminó.'; end if;
      v_changes := v_changes || format('cómo terminó: %s → %s',
        case r.outcome when 'referred' then 'necesita seguimiento' else 'resuelto' end,
        case p_outcome when 'referred' then 'necesita seguimiento' else 'resuelto' end);
      r.outcome := p_outcome;
    end if;
    if p_resolution is not null and v_text is distinct from d.resolution then
      if v_text is null then raise exception 'Escribe qué se realizó.'; end if;
      v_changes := v_changes || format('lo que se realizó: %s', left(v_text, 160));
      d.resolution := v_text;
    end if;
    if p_minutes is not null and p_minutes is distinct from r.work_minutes then
      if p_minutes not between 1 and 10080 then raise exception 'Escribe cuánto tiempo tomó, en minutos (de 1 a 10080).'; end if;
      v_changes := v_changes || format('el tiempo de trabajo: %s → %s min', coalesce(r.work_minutes::text, '—'), p_minutes);
      r.work_minutes := p_minutes;
      r.started_at := r.closed_at - make_interval(mins => p_minutes);
    end if;
  elsif p_outcome is not null or p_resolution is not null or p_minutes is not null then
    raise exception 'Cómo terminó, lo que se realizó y el tiempo se anotan al cerrar el ticket.';
  end if;

  update public.service_request_details set reason = d.reason, note = d.note, resolution = d.resolution where request_id = r.id;
  -- Where and how serious have their own lines in the history (the trigger of the turns writes them).
  update public.service_requests
  set outcome = r.outcome, work_minutes = r.work_minutes, started_at = r.started_at,
    room = case when p_room is not null then v_room else room end,
    severity = case when p_severity between 1 and 4 then p_severity else severity end
  where id = r.id
  returning * into r;

  if cardinality(v_changes) > 0 then
    perform private.add_turn_event(r, me.id, me.full_name, 'edit',
      left('Cambió ' || array_to_string(v_changes, '; ') || coalesce('. Por qué: ' || v_why, ''), 300));
  end if;
  if v_why is not null then
    v_tz := coalesce((select st.time_zone from public.school_settings st where st.school_id = r.school_id), 'America/Puerto_Rico');
    insert into public.service_request_messages
      (request_id, school_id, service_id, requester_id, student_name, turn_day, author_id, author_name, author_side, kind, body)
    values (r.id, r.school_id, r.service_id, r.created_by, r.student_name, (r.created_at at time zone v_tz)::date,
      me.id, me.full_name, 'service', 'message', 'Cambió el ticket: ' || v_why);
  end if;
  return r;
end;
$$;
revoke execute on function public.edit_ticket(bigint, text, text, text, int, text, text, int, text) from public, anon;
grant execute on function public.edit_ticket(bigint, text, text, text, int, text, text, int, text) to authenticated;

/** Cancels a ticket, also one already done (whoever attends the service), with why. Whoever asked hears it. */
create or replace function public.cancel_ticket(p_id bigint, p_why text)
returns public.service_requests
language plpgsql security definer set search_path = ''
as $$
declare
  me public.profiles := private.require_profile();
  r public.service_requests;
  s public.school_services;
  v_why text := private.clean_text(p_why, 500, 'Por qué');
  v_tz text;
  v_what text;
begin
  select * into r from public.service_requests x where x.id = p_id and x.school_id = me.school_id for update;
  if r.id is null then raise exception 'No se encontró el ticket.'; end if;
  select * into s from public.school_services x where x.id = r.service_id;
  if s.mode <> 'support' then raise exception 'No se encontró el ticket.'; end if;
  if not (private.roles_of(me) && s.roles) then raise exception 'Solo % puede cancelar un ticket ya cerrado.', s.name; end if;
  if r.status = 'cancelled' then raise exception 'Este ticket ya está cancelado.'; end if;
  if v_why is null then raise exception 'Escribe por qué se cancela.'; end if;
  -- An open ticket goes through the usual step (it also tells whoever asked).
  if r.status <> 'done' then
    r := public.advance_turn(r.id, 'cancel', null);
  else
    update public.service_requests
    set status = 'cancelled', outcome = 'cancelled', closed_at = now(), closed_by_name = me.full_name, remind_at = null
    where id = r.id returning * into r;
    v_what := coalesce((select d.reason from public.service_request_details d where d.request_id = r.id), 'el pedido');
    perform private.notify_tagged(array_remove(array_remove(array[r.created_by, r.teacher_id], null), me.id),
      format('Pedido cancelado: %s', v_what || coalesce(' (' || r.room || ')', '')),
      format('%s · lo canceló %s: «%s»', s.name, me.full_name, left(v_why, 200)),
      '#/turns/' || r.id, 'turn-' || r.id, false);
  end if;
  v_tz := coalesce((select st.time_zone from public.school_settings st where st.school_id = r.school_id), 'America/Puerto_Rico');
  insert into public.service_request_messages
    (request_id, school_id, service_id, requester_id, student_name, turn_day, author_id, author_name, author_side, kind, body)
  values (r.id, r.school_id, r.service_id, r.created_by, r.student_name, (r.created_at at time zone v_tz)::date,
    me.id, me.full_name, 'service', 'cancel', v_why);
  return r;
end;
$$;
revoke execute on function public.cancel_ticket(bigint, text) from public, anon;
grant execute on function public.cancel_ticket(bigint, text) to authenticated;

-- ---------------------------------------------------------------------------
-- Tickets that need follow-up: a notice on the chosen days
-- ---------------------------------------------------------------------------

create table if not exists public.ticket_followup_settings (
  user_id uuid primary key references public.profiles (id) on delete cascade,
  school_id uuid not null references public.schools (id) on delete cascade,
  enabled boolean not null default true,
  -- ISO weekdays: 1 Monday … 7 Sunday.
  days smallint[] not null default '{5}' check (days <@ '{1,2,3,4,5,6,7}'::smallint[] and cardinality(days) between 1 and 7),
  at_time time not null default '09:00',
  every_weeks smallint not null default 1 check (every_weeks in (1, 2, 4)),
  -- Only the tickets that have needed follow-up for at least this many days.
  min_days smallint not null default 0 check (min_days in (0, 3, 7, 14, 30)),
  last_sent_on date,
  updated_at timestamptz not null default now()
);

alter table public.ticket_followup_settings enable row level security;
revoke all on public.ticket_followup_settings from anon, authenticated;
grant select on public.ticket_followup_settings to authenticated;
drop policy if exists "Mis avisos de seguimiento" on public.ticket_followup_settings;
create policy "Mis avisos de seguimiento" on public.ticket_followup_settings for select to authenticated
  using (user_id = (select auth.uid()));

/** Whether this person attends a support service (Soporte IT). */
create or replace function private.attends_support(p public.profiles)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.school_services s
    where s.school_id = p.school_id and s.mode = 'support' and s.active and private.roles_of(p) && s.roles)
$$;

/** My follow-up notice: as I chose it, or the defaults (Friday 9:00 a. m., every week, every ticket). */
create or replace function public.my_ticket_followup()
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  me public.profiles := private.require_profile();
  f public.ticket_followup_settings;
begin
  if not private.attends_support(me) then return null; end if;
  select * into f from public.ticket_followup_settings x where x.user_id = me.id;
  return jsonb_build_object(
    'enabled', coalesce(f.enabled, true), 'days', coalesce(to_jsonb(f.days), '[5]'::jsonb),
    'at_time', to_char(coalesce(f.at_time, '09:00'::time), 'HH24:MI'), 'every_weeks', coalesce(f.every_weeks, 1),
    'min_days', coalesce(f.min_days, 0), 'last_sent_on', f.last_sent_on,
    'pending', (select count(*) from public.service_requests r
      join public.school_services s on s.id = r.service_id
      where s.school_id = me.school_id and s.mode = 'support' and private.roles_of(me) && s.roles
        and r.status = 'done' and r.outcome = 'referred'));
end;
$$;
revoke execute on function public.my_ticket_followup() from public, anon;
grant execute on function public.my_ticket_followup() to authenticated;

/** Saves my follow-up notice. */
create or replace function public.set_my_ticket_followup(
  p_enabled boolean, p_days int[], p_at_time text, p_every_weeks int, p_min_days int
)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  me public.profiles := private.require_profile();
  v_days smallint[] := array(select distinct x::smallint from unnest(coalesce(p_days, '{}')) x order by 1);
  v_time time;
begin
  if not private.attends_support(me) then raise exception 'Solo quien atiende Soporte IT recibe este aviso.'; end if;
  if cardinality(v_days) = 0 or not v_days <@ '{1,2,3,4,5,6,7}'::smallint[] then raise exception 'Elige al menos un día.'; end if;
  begin
    v_time := p_at_time::time;
  exception when others then
    raise exception 'La hora no es válida.';
  end;
  if p_every_weeks is null or p_every_weeks not in (1, 2, 4) then raise exception 'Elige cada cuánto.'; end if;
  if p_min_days is null or p_min_days not in (0, 3, 7, 14, 30) then raise exception 'Elige desde cuántos días.'; end if;
  insert into public.ticket_followup_settings (user_id, school_id, enabled, days, at_time, every_weeks, min_days, updated_at)
  values (me.id, me.school_id, coalesce(p_enabled, true), v_days, v_time, p_every_weeks, p_min_days, now())
  on conflict (user_id) do update set enabled = excluded.enabled, days = excluded.days, at_time = excluded.at_time,
    every_weeks = excluded.every_weeks, min_days = excluded.min_days, updated_at = now();
  return public.my_ticket_followup();
end;
$$;
revoke execute on function public.set_my_ticket_followup(boolean, int[], text, int, int) from public, anon;
grant execute on function public.set_my_ticket_followup(boolean, int[], text, int, int) to authenticated;

/**
 * Every 5 minutes (pg_cron): whoever attends a support service and is due (one of their days, past their time, and
 * the weeks between notices gone by) gets one notice with the tickets that need follow-up. With none, nothing is
 * sent, and the day counts as done.
 */
create or replace function private.ticket_followup_tick()
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  p public.profiles;
  f public.ticket_followup_settings;
  v_now timestamp;
  v_today date;
  v_week_now int;
  v_list text[];
  v_count int;
  v_service bigint;
  v_service_name text;
begin
  for p in
    select x.* from public.profiles x
    where x.active and private.attends_support(x)
  loop
    select * into f from public.ticket_followup_settings s where s.user_id = p.id;
    if f.user_id is null then
      f.enabled := true; f.days := '{5}'; f.at_time := '09:00'; f.every_weeks := 1; f.min_days := 0; f.last_sent_on := null;
    end if;
    continue when not f.enabled;
    v_now := private.school_now(p.school_id);
    v_today := v_now::date;
    continue when not (extract(isodow from v_today)::smallint = any(f.days)) or v_now::time < f.at_time;
    continue when f.last_sent_on is not null and f.last_sent_on >= v_today;
    -- Weeks counted from Monday: another of the chosen days in the same week goes on; the next week only after
    -- every_weeks weeks.
    v_week_now := (v_today - date '2024-01-01') / 7;
    continue when f.last_sent_on is not null
      and v_week_now <> (f.last_sent_on - date '2024-01-01') / 7
      and v_week_now - (f.last_sent_on - date '2024-01-01') / 7 < f.every_weeks;

    select count(*), min(s.id), min(s.name),
      array_agg(format('#%s %s', r.ticket_no, coalesce(d.reason, 'pedido')) order by r.closed_at)
    into v_count, v_service, v_service_name, v_list
    from public.service_requests r
    join public.school_services s on s.id = r.service_id
    left join public.service_request_details d on d.request_id = r.id
    where s.school_id = p.school_id and s.mode = 'support' and private.roles_of(p) && s.roles
      and r.status = 'done' and r.outcome = 'referred'
      and r.closed_at <= now() - make_interval(days => f.min_days);

    insert into public.ticket_followup_settings (user_id, school_id, last_sent_on)
    values (p.id, p.school_id, v_today)
    on conflict (user_id) do update set last_sent_on = v_today;

    if v_count > 0 then
      perform private.notify_tagged(array[p.id],
        format('🔁 Tickets en seguimiento: %s', v_count),
        'Revisa si siguen así o ciérralos: ' || array_to_string(v_list[1:6], ', ') || case when v_count > 6 then format(' y %s más', v_count - 6) else '' end || '.',
        '#/turns/tickets/' || v_service || '?state=referred', 'ticket-followup', false);
    end if;
  end loop;
end;
$$;
revoke execute on function private.ticket_followup_tick() from public, anon, authenticated;

select cron.unschedule('hallway-ticket-followup') where exists (select 1 from cron.job where jobname = 'hallway-ticket-followup');
select cron.schedule('hallway-ticket-followup', '*/5 * * * *', 'select private.ticket_followup_tick()');
