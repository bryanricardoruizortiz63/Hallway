-- Soporte IT and its Teams group chat («IT support»): the school asks for IT help there, and Hallway keeps the tickets.
--   Teams → Hallway: a Power Automate flow sends each new message of the chat to public.teams_incoming (with the
--     service's key). A message from someone without an open ticket from Teams opens one («llegó por Teams»); their
--     next messages go to that ticket's chat. Whoever attends the service answers in Teams with «Responder» on the
--     teacher's message (or writing «#51»): it goes to that ticket's chat.
--   Hallway → Teams: the ticket's news (received, on the way, solved…) and what is written in its chat in the app are
--     posted in the same Teams chat, through a second flow (its address is kept here, never shown again).
-- Hallway's own posts start with «🎫», so the first flow ignores them when they come back.

-- ---------------------------------------------------------------------------
-- Tickets from Teams
-- ---------------------------------------------------------------------------

alter table public.service_requests drop constraint if exists service_requests_channel_check;
alter table public.service_requests add constraint service_requests_channel_check
  check (channel in ('app', 'email', 'phone', 'in_person', 'other', 'teams'));
-- Who asked in Teams (their email, or Teams' id when it has none) and the message that opened the ticket.
alter table public.service_requests add column if not exists teams_user text;
alter table public.service_requests add column if not exists teams_message_id text;
-- A message of the ticket's chat that came from Teams (so it isn't posted back there).
alter table public.service_request_messages add column if not exists teams_id text;
create index if not exists service_requests_teams_user on public.service_requests (service_id, teams_user) where channel = 'teams';
create index if not exists service_requests_teams_message on public.service_requests (teams_message_id) where teams_message_id is not null;
create index if not exists service_request_messages_teams on public.service_request_messages (teams_id) where teams_id is not null;

/** How a ticket came, in words (as in 20270102000097, with Teams). */
create or replace function private.channel_text(p_channel text)
returns text
language sql immutable set search_path = ''
as $$
  select case p_channel when 'email' then 'correo electrónico' when 'phone' then 'teléfono'
    when 'in_person' then 'en persona' when 'other' then 'otro medio' when 'teams' then 'Teams' else 'la app' end
$$;

-- As in 20270102000097: a ticket entered by hand, or asked in Teams, is taken at any hour.
create or replace function private.check_service_hours()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  s public.school_services;
  v_why text;
begin
  if new.entered_by is not null or new.channel = 'teams' then return new; end if;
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

-- ---------------------------------------------------------------------------
-- The link of a service with its Teams chat (not readable from the app: the key and the flow's address are secrets)
-- ---------------------------------------------------------------------------

create table if not exists private.teams_links (
  service_id bigint primary key references public.school_services (id) on delete cascade,
  school_id uuid not null references public.schools (id) on delete cascade,
  enabled boolean not null default false,
  key_hash text,
  post_url text,
  last_in_at timestamptz,
  last_out_at timestamptz,
  updated_at timestamptz not null default now(),
  updated_by_name text
);
revoke all on private.teams_links from public, anon, authenticated;

/** Whether this person sets up the service's Teams link: the Admin, «Configurar Turnos», or whoever attends it. */
create or replace function private.teams_link_ok(me public.profiles, s public.school_services)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select s.id is not null and s.school_id = me.school_id and s.mode = 'support'
    and (private.is_admin(me) or private.can(me, 'services') or private.roles_of(me) && s.roles)
$$;
revoke execute on function private.teams_link_ok(public.profiles, public.school_services) from public, anon, authenticated;

/** The link as the app shows it: { enabled, has_key, has_url, last_in_at, last_out_at, updated_at, updated_by_name }. */
create or replace function public.teams_link(p_service bigint)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  me public.profiles := private.require_profile();
  s public.school_services;
  l private.teams_links;
begin
  select * into s from public.school_services x where x.id = p_service;
  if not private.teams_link_ok(me, s) then raise exception 'No tienes permiso para conectar este servicio con Teams.'; end if;
  select * into l from private.teams_links x where x.service_id = s.id;
  return jsonb_build_object('enabled', coalesce(l.enabled, false), 'has_key', l.key_hash is not null, 'has_url', l.post_url is not null,
    'last_in_at', l.last_in_at, 'last_out_at', l.last_out_at, 'updated_at', l.updated_at, 'updated_by_name', l.updated_by_name);
end;
$$;

/**
 * Saves the link: on or off, and the second flow's address (null: keeps it; '': removes it). The address must be a
 * Power Automate one (https, *.logic.azure.com or *.powerplatform.com / powerautomate.com).
 */
create or replace function public.save_teams_link(p_service bigint, p_enabled boolean, p_post_url text)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  me public.profiles := private.require_profile();
  s public.school_services;
  v_url text := nullif(btrim(coalesce(p_post_url, '')), '');
  v_host text;
begin
  select * into s from public.school_services x where x.id = p_service;
  if not private.teams_link_ok(me, s) then raise exception 'No tienes permiso para conectar este servicio con Teams.'; end if;
  if v_url is not null then
    v_host := lower(substring(v_url from '^https://([^/:?#]+)'));
    if v_host is null or not (v_host like '%.logic.azure.com' or v_host like '%.powerplatform.com' or v_host like '%.powerautomate.com') then
      raise exception 'Pega la dirección (HTTP POST URL) del flujo de Power Automate «Cuando se recibe una solicitud HTTP».';
    end if;
    if char_length(v_url) > 2000 then raise exception 'La dirección es demasiado larga.'; end if;
  end if;
  insert into private.teams_links (service_id, school_id, enabled, post_url, updated_at, updated_by_name)
  values (s.id, s.school_id, coalesce(p_enabled, false), v_url, now(), me.full_name)
  on conflict (service_id) do update set
    enabled = coalesce(p_enabled, teams_links.enabled),
    post_url = case when p_post_url is null then teams_links.post_url else v_url end,
    updated_at = now(), updated_by_name = me.full_name;
  perform private.log_activity(me.school_id, me.id, format('Cambió la conexión de %s con Teams', s.name),
    case when coalesce(p_enabled, false) then 'Encendida' else 'Apagada' end, null, null);
  return public.teams_link(s.id);
end;
$$;

/** A new key for the first flow (the old one stops working). Returned only now: it's kept hashed. */
create or replace function public.new_teams_key(p_service bigint)
returns text
language plpgsql security definer set search_path = ''
as $$
declare
  me public.profiles := private.require_profile();
  s public.school_services;
  v_key text := 'hw_' || encode(extensions.gen_random_bytes(24), 'hex');
begin
  select * into s from public.school_services x where x.id = p_service;
  if not private.teams_link_ok(me, s) then raise exception 'No tienes permiso para conectar este servicio con Teams.'; end if;
  insert into private.teams_links (service_id, school_id, key_hash, updated_at, updated_by_name)
  values (s.id, s.school_id, encode(extensions.digest(v_key, 'sha256'), 'hex'), now(), me.full_name)
  on conflict (service_id) do update set key_hash = excluded.key_hash, updated_at = now(), updated_by_name = me.full_name;
  perform private.log_activity(me.school_id, me.id, format('Creó una clave nueva para conectar %s con Teams', s.name), null, null, null);
  return v_key;
end;
$$;

-- ---------------------------------------------------------------------------
-- Hallway → Teams
-- ---------------------------------------------------------------------------

/** Posts a line in the service's Teams chat (through the second flow), when the link is on. Never fails the caller. */
create or replace function private.teams_post(p_service bigint, p_text text)
returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  l private.teams_links;
  v_html text;
begin
  select * into l from private.teams_links x where x.service_id = p_service;
  if l.service_id is null or not l.enabled or l.post_url is null or coalesce(btrim(p_text), '') = '' then return false; end if;
  v_html := replace(replace(replace(replace(left(p_text, 3000), '&', '&amp;'), '<', '&lt;'), '>', '&gt;'), E'\n', '<br>');
  begin
    perform net.http_post(
      url := l.post_url,
      body := jsonb_build_object('text', left(p_text, 3000), 'html', v_html),
      headers := jsonb_build_object('Content-Type', 'application/json'),
      timeout_milliseconds := 15000);
    update private.teams_links set last_out_at = now() where service_id = p_service;
  exception when others then
    return false;
  end;
  return true;
end;
$$;
revoke execute on function private.teams_post(bigint, text) from public, anon, authenticated;

/** «Enviar una prueba»: a line in the Teams chat, to check the second flow. */
create or replace function public.test_teams_link(p_service bigint)
returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  me public.profiles := private.require_profile();
  s public.school_services;
  l private.teams_links;
begin
  select * into s from public.school_services x where x.id = p_service;
  if not private.teams_link_ok(me, s) then raise exception 'No tienes permiso para conectar este servicio con Teams.'; end if;
  select * into l from private.teams_links x where x.service_id = s.id;
  if l.post_url is null then raise exception 'Primero pega la dirección del flujo «De Hallway a Teams».'; end if;
  if not l.enabled then raise exception 'Primero enciende la conexión.'; end if;
  return private.teams_post(s.id, format('🎫 Prueba de Hallway: %s ya está conectado con este chat. La envió %s.', s.name, me.full_name));
end;
$$;

/** «🎫 #51 · Ana Torres: …»: how each post about a ticket starts. */
create or replace function private.teams_head(r public.service_requests)
returns text
language sql stable set search_path = ''
as $$
  select format('🎫 #%s · %s: ', r.ticket_no, coalesce(r.created_by_name, 'Ticket'))
$$;

/** A ticket from Teams: its news go back there (received, on the way, called to the office, solved, cancelled). */
create or replace function private.teams_ticket_news()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  s public.school_services;
  v_what text;
  v_who text := coalesce(new.handled_by_name, new.closed_by_name, new.received_by_name);
begin
  if new.channel is distinct from 'teams' or new.ticket_no is null then return null; end if;
  select * into s from public.school_services x where x.id = new.service_id;
  if tg_op = 'INSERT' then
    v_what := format('Recibimos tu pedido en %s (ticket #%s). Te avisamos aquí, y también lo ves en Hallway.', s.name, new.ticket_no);
  elsif new.status is distinct from old.status then
    v_what := case new.status
      when 'on_the_way' then format('%s va en camino.', coalesce(new.handled_by_name, s.name))
      when 'called' then case when new.visitor = 'student'
        then format('%s pide que envíes a un estudiante a la oficina de %s.', coalesce(new.handled_by_name, s.name), s.name)
        else format('%s pide que vengas a la oficina de %s.', coalesce(new.handled_by_name, s.name), s.name) end
      when 'done' then case when new.outcome = 'referred'
        then format('Queda pendiente (necesita seguimiento). Lo marcó %s.', coalesce(new.closed_by_name, s.name))
        else format('✅ Resuelto. Lo marcó %s.', coalesce(new.closed_by_name, s.name)) end
        || coalesce(' ' || nullif((select d.resolution from public.service_request_details d where d.request_id = new.id), ''), '')
      when 'cancelled' then format('Se canceló el ticket. Lo canceló %s.', coalesce(new.closed_by_name, s.name))
      when 'waiting' then 'Volvió a la fila.'
      else null end;
  elsif new.received_at is not null and old.received_at is null then
    v_what := format('%s recibió tu pedido.', coalesce(new.received_by_name, s.name));
  end if;
  if v_what is not null then perform private.teams_post(new.service_id, private.teams_head(new) || v_what); end if;
  return null;
exception when others then
  return null;
end;
$$;
drop trigger if exists service_requests_teams on public.service_requests;
create trigger service_requests_teams after insert or update of status, received_at on public.service_requests
  for each row execute function private.teams_ticket_news();

/** What is written in a Teams ticket's chat in the app goes to Teams too (what came from Teams doesn't go back). */
create or replace function private.teams_message_news()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  r public.service_requests;
begin
  if new.teams_id is not null or new.request_id is null then return null; end if;
  select * into r from public.service_requests x where x.id = new.request_id;
  if r.channel is distinct from 'teams' then return null; end if;
  perform private.teams_post(r.service_id, private.teams_head(r)
    || case when new.kind = 'cancel' then 'Por qué se canceló: ' else '' end
    || new.author_name || ' escribió: ' || new.body);
  return null;
exception when others then
  return null;
end;
$$;
drop trigger if exists service_request_messages_teams on public.service_request_messages;
create trigger service_request_messages_teams after insert on public.service_request_messages
  for each row execute function private.teams_message_news();

-- ---------------------------------------------------------------------------
-- Teams → Hallway
-- ---------------------------------------------------------------------------

/** A Teams message's HTML as plain text: lines kept, quotes and tags out, the usual entities decoded. */
create or replace function private.teams_text(p_html text)
returns text
language sql immutable set search_path = ''
as $$
  select nullif(btrim(regexp_replace(regexp_replace(
    replace(replace(replace(replace(replace(replace(
      regexp_replace(regexp_replace(regexp_replace(coalesce(p_html, ''),
        '<attachment[^>]*>.*?</attachment>|<attachment[^>]*/?>', '', 'gi'),
        '<br\s*/?>|</p>|</div>|</li>', E'\n', 'gi'),
        '<[^>]+>', '', 'g'),
      '&nbsp;', ' '), '&lt;', '<'), '&gt;', '>'), '&quot;', '"'), '&#39;', ''''), '&amp;', '&'),
    '[ \t]+', ' ', 'g'), '\n\s*\n+', E'\n', 'g'), E' \n\r\t'), '')
$$;

/**
 * A new message of the Teams chat (sent by the first flow). p_key: the service's key; p_message: the message as
 * Teams gives it («Obtener detalles del mensaje»); p_email: the sender's email («Obtener perfil de usuario (V2)»).
 * Returns what was done: { done: 'ticket' | 'message' | 'ignored', ticket, why }.
 */
create or replace function public.teams_incoming(p_key text, p_message jsonb, p_email text default null)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  l private.teams_links;
  s public.school_services;
  r public.service_requests;
  p public.profiles;
  v_id text := nullif(p_message ->> 'id', '');
  v_name text := nullif(btrim(p_message #>> '{from,user,displayName}'), '');
  v_html text := p_message #>> '{body,content}';
  v_text text;
  v_email text := lower(nullif(btrim(coalesce(p_email, '')), ''));
  v_teams_user text;
  v_refs text[];
  v_ref_text text;
  v_no int;
  v_serves boolean;
  v_body text;
begin
  if coalesce(p_key, '') = '' then raise exception 'Falta la clave.'; end if;
  select * into l from private.teams_links x where x.key_hash = encode(extensions.digest(p_key, 'sha256'), 'hex');
  if l.service_id is null then raise exception 'La clave no es válida.'; end if;
  update private.teams_links set last_in_at = now() where service_id = l.service_id;
  if not l.enabled then return jsonb_build_object('done', 'ignored', 'why', 'La conexión está apagada en Hallway.'); end if;
  select * into s from public.school_services x where x.id = l.service_id;

  -- Not from a person (a bot, an app, the system), or already seen.
  if v_id is null or p_message #> '{from,user}' is null or jsonb_typeof(p_message #> '{from,user}') <> 'object' then
    return jsonb_build_object('done', 'ignored', 'why', 'No es de una persona.');
  end if;
  if exists (select 1 from public.service_requests x where x.service_id = s.id and x.teams_message_id = v_id)
     or exists (select 1 from public.service_request_messages m where m.service_id = s.id and m.teams_id = v_id) then
    return jsonb_build_object('done', 'ignored', 'why', 'Ya estaba.');
  end if;
  v_text := private.teams_text(v_html);
  if v_text is null and v_html ~* '<img' then v_text := '(Envió una imagen en Teams)'; end if;
  -- Hallway's own posts, coming back.
  if v_text is null or v_text like '🎫%' then return jsonb_build_object('done', 'ignored', 'why', 'Sin texto o de Hallway.'); end if;
  v_text := left(v_text, 1000);

  -- What it answers («Responder» in Teams): the quoted message, and «#51» in it or in the text.
  select coalesce(array_agg(a ->> 'id'), '{}'), string_agg(coalesce(a ->> 'content', ''), ' ')
    into v_refs, v_ref_text
  from jsonb_array_elements(case when jsonb_typeof(p_message -> 'attachments') = 'array' then p_message -> 'attachments' else '[]'::jsonb end) a
  where a ->> 'contentType' = 'messageReference';
  select * into r from public.service_requests x
  where x.service_id = s.id and (x.teams_message_id = any(v_refs)
    or x.id in (select m.request_id from public.service_request_messages m where m.service_id = s.id and m.teams_id = any(v_refs)))
  order by x.id desc limit 1;
  if r.id is null then
    v_no := coalesce(substring(v_text from '#(\d{1,7})'), substring(coalesce(v_ref_text, '') from '#(\d{1,7})'))::int;
    if v_no is not null then select * into r from public.service_requests x where x.service_id = s.id and x.ticket_no = v_no; end if;
  end if;

  if v_email is not null then
    -- Two accounts with the same email (Admin and IT): the one that attends the service first.
    select * into p from public.profiles x where x.school_id = s.school_id and x.active and lower(x.email) = v_email
    order by (private.roles_of(x) && s.roles) desc, x.created_at limit 1;
  end if;
  v_serves := p.id is not null and private.roles_of(p) && s.roles;
  v_teams_user := coalesce(v_email, p_message #>> '{from,user,id}');
  v_name := coalesce(p.full_name, v_name, 'Alguien en Teams');
  v_body := v_text;

  -- Whoever attends the service answers a ticket.
  if v_serves then
    if r.id is null then
      return jsonb_build_object('done', 'ignored', 'why', 'Respuesta sin ticket: usa «Responder» en Teams o escribe «#número».');
    end if;
    insert into public.service_request_messages
      (request_id, school_id, service_id, requester_id, student_name, turn_day, author_id, author_name, author_side, kind, body, teams_id)
    values (r.id, r.school_id, r.service_id, r.created_by, r.student_name, (r.created_at at time zone 'America/Puerto_Rico')::date,
      p.id, p.full_name, 'service', 'message', v_body, v_id);
    if r.created_by is not null and r.created_by <> p.id then
      perform private.notify_tagged(array[r.created_by], format('💬 %s · Ticket #%s', s.name, r.ticket_no),
        format('%s: %s', p.full_name, left(v_body, 200)), '#/turns/' || r.id, 'turn-msg-' || r.id, false);
    end if;
    return jsonb_build_object('done', 'message', 'ticket', r.ticket_no);
  end if;

  -- The person's ticket from Teams that is still open (or the one their message answers).
  if r.id is null or r.status in ('done', 'cancelled') or r.teams_user is distinct from v_teams_user then
    select * into r from public.service_requests x
    where x.service_id = s.id and x.channel = 'teams' and x.teams_user = v_teams_user and x.status not in ('done', 'cancelled')
    order by x.id desc limit 1;
  end if;
  if r.id is not null then
    insert into public.service_request_messages
      (request_id, school_id, service_id, requester_id, student_name, turn_day, author_id, author_name, author_side, kind, body, teams_id)
    values (r.id, r.school_id, r.service_id, r.created_by, r.student_name, (r.created_at at time zone 'America/Puerto_Rico')::date,
      p.id, v_name, 'teacher', 'message', v_body, v_id);
    perform private.notify_tagged(
      case when r.handled_by is not null then array[r.handled_by] else private.service_staff_ids(s.id, null) end,
      format('💬 %s · Ticket #%s', s.name, r.ticket_no), format('%s (Teams): %s', v_name, left(v_body, 200)),
      '#/turns/' || r.id, 'turn-msg-' || r.id, false);
    return jsonb_build_object('done', 'message', 'ticket', r.ticket_no);
  end if;

  -- A new ticket.
  insert into public.service_requests (
    school_id, service_id, room, severity, status, teacher_id, teacher_name, created_by, created_by_name, created_at,
    channel, teams_user, teams_message_id
  ) values (
    s.school_id, s.id, p.room, 2, 'waiting', p.id, case when p.id is not null then v_name end, p.id, v_name, now(),
    'teams', v_teams_user, v_id
  )
  returning * into r;
  insert into public.service_request_details (request_id, school_id, service_id, created_by, created_at, reason, note)
  values (r.id, r.school_id, s.id, p.id, now(), 'Pedido por Teams', left(v_body, 500));
  perform private.notify_tagged(private.service_staff_ids(s.id, null),
    format('📋 %s: Pedido por Teams', s.name),
    concat_ws(' · ', 'Ticket #' || r.ticket_no, left(v_body, 160), 'pidió ' || v_name) || '.',
    '#/turns/' || r.id, 'turn-' || r.id, false);
  return jsonb_build_object('done', 'ticket', 'ticket', r.ticket_no);
end;
$$;

revoke execute on function public.teams_link(bigint) from public, anon;
grant execute on function public.teams_link(bigint) to authenticated;
revoke execute on function public.save_teams_link(bigint, boolean, text) from public, anon;
grant execute on function public.save_teams_link(bigint, boolean, text) to authenticated;
revoke execute on function public.new_teams_key(bigint) from public, anon;
grant execute on function public.new_teams_key(bigint) to authenticated;
revoke execute on function public.test_teams_link(bigint) from public, anon;
grant execute on function public.test_teams_link(bigint) to authenticated;
-- Power Automate calls it with the app's public key: the service's key is what lets it in.
revoke execute on function public.teams_incoming(text, jsonb, text) from public;
grant execute on function public.teams_incoming(text, jsonb, text) to anon, authenticated;
