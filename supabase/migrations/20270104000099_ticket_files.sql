-- Evidence in a ticket (Soporte IT): photos and files.
--   · Whoever asked for the ticket (or it was entered for) and whoever attends the service can take a photo or attach
--     an image or a file (PDF, Word) to the ticket, while it's open and after it's closed (the evidence at the end).
--   · Up to 10 MB each, 5 at a time, 20 per ticket. They aren't deleted: they're the evidence. Each one stays in the
--     ticket's history (who attached what and when), and the other side gets a notice.
--   · Who sees them: whoever sees the ticket's details (whoever asked, whoever attends the service and whoever sees
--     every turn's detail).
--   · They go with the ticket: when the ticket is deleted (a year later, or with the school year), the daily cleanup
--     removes its files too.

create table if not exists public.service_request_files (
  id bigint generated always as identity primary key,
  request_id bigint not null references public.service_requests (id) on delete cascade,
  school_id uuid not null references public.schools (id) on delete cascade,
  service_id bigint not null references public.school_services (id) on delete cascade,
  uploaded_by uuid references public.profiles (id) on delete set null,
  uploaded_by_name text not null,
  -- In the private «tickets» bucket: {school_id}/{user_id}/{uuid}.{ext}
  path text not null unique,
  original_name text not null check (char_length(original_name) <= 200),
  mime text not null,
  size integer not null default 0,
  created_at timestamptz not null default now()
);
create index if not exists service_request_files_request on public.service_request_files (request_id, id);

alter table public.service_request_files enable row level security;
revoke all on public.service_request_files from anon, authenticated;
grant select on public.service_request_files to authenticated;
drop policy if exists "Ver la evidencia del ticket" on public.service_request_files;
create policy "Ver la evidencia del ticket" on public.service_request_files for select to authenticated using (
  school_id = (select private.my_school_id())
  and exists (
    select 1 from public.service_requests r
    where r.id = request_id and (private.turn_details_ok(r.service_id, r.created_by) or r.teacher_id = (select auth.uid()))
  )
);

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('tickets', 'tickets', false, 10485760, array['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/heic',
  'image/heif', 'application/pdf', 'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document'])
on conflict (id) do nothing;

drop policy if exists "Subir evidencia de tickets a mi carpeta" on storage.objects;
create policy "Subir evidencia de tickets a mi carpeta" on storage.objects for insert to authenticated
  with check (
    bucket_id = 'tickets'
    and (storage.foldername(name))[1] = (select private.my_school_id())::text
    and (storage.foldername(name))[2] = (select auth.uid())::text
  );

drop policy if exists "Ver evidencia de tickets" on storage.objects;
create policy "Ver evidencia de tickets" on storage.objects for select to authenticated
  using (
    bucket_id = 'tickets'
    and (
      ((storage.foldername(name))[1] = (select private.my_school_id())::text
        and (storage.foldername(name))[2] = (select auth.uid())::text)
      or exists (select 1 from public.service_request_files f where f.path = objects.name)
    )
  );

-- Only a file that didn't end up in a ticket (the app removes it when saving fails).
drop policy if exists "Borrar mi evidencia sin ticket" on storage.objects;
create policy "Borrar mi evidencia sin ticket" on storage.objects for delete to authenticated
  using (
    bucket_id = 'tickets'
    and (storage.foldername(name))[1] = (select private.my_school_id())::text
    and (storage.foldername(name))[2] = (select auth.uid())::text
    and not exists (select 1 from public.service_request_files f where f.path = objects.name)
  );

/**
 * Registers the files just uploaded to the «tickets» bucket for a ticket: [{ path, name }]. Whoever asked for it (or
 * it was entered for) and whoever attends the service. The other side gets a notice; the ticket's history keeps it.
 */
create or replace function public.add_ticket_files(p_id bigint, p_files jsonb)
returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  me public.profiles := private.require_profile();
  r public.service_requests;
  s public.school_services;
  f jsonb;
  v_path text;
  v_meta jsonb;
  v_names text[] := '{}';
  v_serves boolean;
  v_to uuid[];
begin
  select * into r from public.service_requests x where x.id = p_id and x.school_id = me.school_id;
  if r.id is null then raise exception 'No se encontró el ticket.'; end if;
  select * into s from public.school_services x where x.id = r.service_id;
  if s.mode <> 'support' then raise exception 'Solo los tickets llevan evidencia.'; end if;
  v_serves := private.roles_of(me) && s.roles;
  if not (v_serves or r.created_by = me.id or r.teacher_id = me.id) then
    raise exception 'Solo quien pidió el ticket y % pueden añadir evidencia.', s.name;
  end if;
  if jsonb_typeof(coalesce(p_files, '[]'::jsonb)) <> 'array' or jsonb_array_length(coalesce(p_files, '[]'::jsonb)) = 0 then
    raise exception 'Elige una foto o un archivo.';
  end if;
  if jsonb_array_length(p_files) > 5 then raise exception 'Puedes añadir hasta 5 archivos a la vez.'; end if;
  if (select count(*) from public.service_request_files x where x.request_id = r.id) + jsonb_array_length(p_files) > 20 then
    raise exception 'Un ticket puede tener hasta 20 fotos o archivos.';
  end if;
  for f in select * from jsonb_array_elements(p_files) loop
    v_path := f ->> 'path';
    if v_path is null or v_path not like me.school_id::text || '/' || me.id::text || '/%' then
      raise exception 'Archivo no válido.';
    end if;
    select o.metadata into v_meta from storage.objects o where o.bucket_id = 'tickets' and o.name = v_path;
    if not found then raise exception 'No se encontró el archivo subido. Inténtalo de nuevo.'; end if;
    insert into public.service_request_files (request_id, school_id, service_id, uploaded_by, uploaded_by_name, path, original_name, mime, size)
    values (r.id, r.school_id, r.service_id, me.id, me.full_name, v_path,
      left(coalesce(nullif(btrim(f ->> 'name'), ''), 'archivo'), 200),
      coalesce(v_meta ->> 'mimetype', 'application/octet-stream'), coalesce((v_meta ->> 'size')::int, 0));
    v_names := v_names || left(coalesce(nullif(btrim(f ->> 'name'), ''), 'archivo'), 60);
  end loop;

  perform private.add_turn_event(r, me.id, me.full_name, 'file',
    format('Añadió evidencia (%s): %s', cardinality(v_names), array_to_string(v_names, ', ')));
  -- The other side: whoever asked hears it from the service; the service (whoever attends it, or all of it), from them.
  v_to := case when v_serves then array_remove(array_remove(array[r.created_by, r.teacher_id], null), me.id)
    else coalesce(nullif(array_remove(array[r.handled_by], me.id), '{}'), private.service_staff_ids(s.id, me.id)) end;
  perform private.notify_tagged(v_to,
    format('📎 Evidencia en el ticket #%s', r.ticket_no),
    format('%s añadió %s.', me.full_name, case when cardinality(v_names) = 1 then 'una foto o archivo' else cardinality(v_names) || ' fotos o archivos' end),
    '#/turns/' || r.id, 'turn-' || r.id, false);
  return cardinality(v_names);
end;
$$;
revoke execute on function public.add_ticket_files(bigint, jsonb) from public, anon;
grant execute on function public.add_ticket_files(bigint, jsonb) to authenticated;

/** For the daily cleanup (notify): files of tickets that no longer exist, or that never made it into one. */
create or replace function public.ticket_orphan_files()
returns setof text
language sql stable security definer set search_path = ''
as $$
  select o.name from storage.objects o
  where o.bucket_id = 'tickets' and o.created_at < now() - interval '1 day'
    and not exists (select 1 from public.service_request_files f where f.path = o.name)
  limit 500
$$;
revoke execute on function public.ticket_orphan_files() from public, anon, authenticated;
grant execute on function public.ticket_orphan_files() to service_role;
