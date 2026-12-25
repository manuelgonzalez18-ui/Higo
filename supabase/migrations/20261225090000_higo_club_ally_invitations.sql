-- Higo Club onboarding: invitation secrets are never visible to administrators
-- or stored in plaintext. Grant access only after verified email + authentication.
begin;
create table if not exists higo_club.invitations (
  id uuid primary key default gen_random_uuid(),
  venue_id uuid not null references higo_club.venues(id),
  email text not null check (email=lower(btrim(email)) and length(email) between 3 and 160),
  contact_name text not null check (length(contact_name) between 2 and 100),
  secret_hash text not null unique check (secret_hash ~ '^[a-f0-9]{64}$'),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  sent_at timestamptz,
  delivery text not null default 'pending' check (delivery in ('pending','sent','failed')),
  expires_at timestamptz not null,
  claimed_by uuid,
  claimed_at timestamptz,
  revoked_at timestamptz
);
alter table higo_club.invitations enable row level security;
revoke all on higo_club.invitations from public, anon, authenticated;
create index if not exists hc_invitations_venue on higo_club.invitations(venue_id,created_at desc);
create index if not exists hc_invitations_email on higo_club.invitations(email,created_at desc);
create unique index if not exists hc_invitations_pending on higo_club.invitations(venue_id,email)
  where claimed_at is null and revoked_at is null;

create or replace function higo_club.invite_admin(p_action text,p_data jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  actor uuid:=auth.uid(); venue uuid:=(p_data->>'venue')::uuid;
  id_arg uuid:=(p_data->>'id')::uuid; note text:=btrim(p_data->>'reason');
  i higo_club.invitations%rowtype;
begin
  if actor is null or not exists(select 1 from public.profiles p join auth.users u on u.id=p.id
     where p.id=actor and p.role='admin' and p.suspended_at is null and p.archived_at is null
     and u.deleted_at is null and u.is_anonymous is not true and (u.banned_until is null or u.banned_until<=now()))
     then raise exception 'admin_permission_denied' using errcode='42501'; end if;
  perform public.higo_assert_admin('manage_promos',true);
  if not exists(select 1 from higo_club.venues v where v.id=venue) then raise exception 'Sede inexistente'; end if;
  if p_action='list' then
    return jsonb_build_object('invitations',coalesce((select jsonb_agg(jsonb_build_object(
      'id',x.id,'email',x.email,'name',x.contact_name,'created_at',x.created_at,'sent_at',x.sent_at,
      'expires_at',x.expires_at,'delivery',x.delivery,'status',case when x.claimed_at is not null then 'accepted'
        when x.revoked_at is not null then 'cancelled' when x.expires_at<=now() then 'expired' else 'pending' end
    ) order by x.created_at desc) from (select * from higo_club.invitations where venue_id=venue order by created_at desc limit 100) x),'[]'::jsonb));
  end if;
  if note is null or length(note) not between 3 and 200 then raise exception 'Indica un motivo válido'; end if;
  -- Used only to validate the caller's actual JWT before the SMTP service issues a secret.
  if p_action='authorize' then return jsonb_build_object('ok',true); end if;
  if p_action<>'cancel' then raise exception 'club_access_denied' using errcode='42501'; end if;
  perform pg_advisory_xact_lock(19462026,1312);
  update higo_club.invitations set revoked_at=clock_timestamp()
    where id=id_arg and venue_id=venue and claimed_at is null and revoked_at is null returning * into i;
  if not found then raise exception 'Invitación no disponible'; end if;
  insert into public.admin_audit_log(actor_id,action,entity_type,entity_id,before_data,after_data,reason)
    values(actor,'invite_cancel','higo_club',venue::text,null,jsonb_build_object('invitation',i.id),note);
  return jsonb_build_object('ok',true);
end $$;

-- This function is ONLY callable by the SMTP / provisioning backend.
-- The caller was verified using the regular admin JWT before issue.
create or replace function higo_club.invite_service(p_action text,p_data jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  h text:=p_data->>'hash'; venue uuid:=(p_data->>'venue')::uuid;
  actor uuid:=(p_data->>'actor')::uuid; id_arg uuid:=(p_data->>'id')::uuid;
  email_arg text:=lower(btrim(p_data->>'email')); name_arg text:=btrim(p_data->>'name');
  note text:=btrim(p_data->>'reason'); i higo_club.invitations%rowtype;
  v higo_club.venues%rowtype; u auth.users%rowtype; pr public.profiles%rowtype;
  t timestamptz:=clock_timestamp();
begin
  if h is null or h !~ '^[a-f0-9]{64}$' then raise exception 'Invitación no disponible'; end if;
  if p_action='issue' then
    if actor is null or note is null or length(note) not between 3 and 200 or not exists(
      select 1 from public.profiles p join auth.users au on au.id=p.id
      where p.id=actor and p.role='admin' and p.suspended_at is null and p.archived_at is null
      and au.deleted_at is null and au.is_anonymous is not true and (au.banned_until is null or au.banned_until<=t)
    ) then raise exception 'admin_permission_denied' using errcode='42501'; end if;
    perform pg_advisory_xact_lock(19462026,1312);
    select * into v from higo_club.venues where id=venue;
    if not found then raise exception 'Sede inexistente'; end if;
    if id_arg is not null then
      select * into i from higo_club.invitations where id=id_arg and venue_id=venue
        and claimed_at is null and revoked_at is null;
      if not found then raise exception 'Invitación no disponible'; end if;
      email_arg:=i.email; name_arg:=i.contact_name;
    end if;
    if email_arg is null or length(email_arg)>160 or email_arg !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
      or name_arg is null or length(name_arg) not between 2 and 100 then raise exception 'Datos de invitación inválidos'; end if;
    if exists(select 1 from higo_club.operators op join auth.users au on au.id=op.user_id
      where op.venue_id=venue and lower(au.email)=email_arg) then raise exception 'La cuenta ya tiene acceso'; end if;
    if exists(select 1 from higo_club.invitations x where x.email=email_arg and x.created_at>t-interval '60 seconds')
      or (select count(*) from higo_club.invitations x where x.created_by=actor and x.created_at>t-interval '1 day')>=100
      then raise exception 'Espera antes de volver a enviar'; end if;
    -- Keep existing accounts intact; drivers/admins cannot be invited as operators.
    select * into u from auth.users au where lower(au.email)=email_arg and au.deleted_at is null;
    if found then
      select * into pr from public.profiles where id=u.id;
      if (pr.id is not null and (pr.role not in ('merchant','passenger') or pr.archived_at is not null or pr.suspended_at is not null))
        or u.is_anonymous is true or (u.banned_until is not null and u.banned_until>t) then
        raise exception 'Usa una cuenta separada, habilitada y sin perfil de conductor o administrador';
      end if;
    end if;
    update higo_club.invitations set revoked_at=t where venue_id=venue and email=email_arg and revoked_at is null and claimed_at is null;
    insert into higo_club.invitations(venue_id,email,contact_name,secret_hash,created_by,created_at,expires_at)
      values(venue,email_arg,name_arg,h,actor,t,t+interval '72 hours') returning * into i;
    insert into public.admin_audit_log(actor_id,action,entity_type,entity_id,before_data,after_data,reason)
      values(actor,'invite_issue','higo_club',venue::text,null,jsonb_build_object('invitation',i.id),note);
    return jsonb_build_object('id',i.id,'email',i.email,'name',i.contact_name,'shop',v.shop,'address',v.address);
  elsif p_action='delivery' then
    update higo_club.invitations set delivery=case when p_data->>'sent'='true' then 'sent' else 'failed' end,
      sent_at=case when p_data->>'sent'='true' then t else null end
      where id=id_arg and secret_hash=h and delivery='pending';
    return jsonb_build_object('ok',found);
  elsif p_action='inspect' then
    select * into i from higo_club.invitations x where x.secret_hash=h and x.revoked_at is null
      and x.claimed_at is null and x.expires_at>t;
    if not found then raise exception 'Invitación vencida, utilizada o cancelada'; end if;
    select * into v from higo_club.venues where id=i.venue_id;
    select * into u from auth.users au where lower(au.email)=i.email and au.deleted_at is null;
    if found then
      select * into pr from public.profiles where id=u.id;
      if (pr.id is not null and (pr.role not in ('merchant','passenger') or pr.archived_at is not null or pr.suspended_at is not null))
        or u.is_anonymous is true or (u.banned_until is not null and u.banned_until>t) then
        raise exception 'Usa una cuenta separada, habilitada y sin perfil de conductor o administrador';
      end if;
    end if;
    return jsonb_build_object('email',i.email,'name',i.contact_name,'shop',v.shop,'address',v.address,
      'existing',u.id is not null,'confirmed',u.email_confirmed_at is not null);
  end if;
  raise exception 'club_access_denied' using errcode='42501';
end $$;

create or replace function higo_club.invite_accept(p_token text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  actor uuid:=auth.uid(); i higo_club.invitations%rowtype; u auth.users%rowtype; pr public.profiles%rowtype;
  h text; t timestamptz:=clock_timestamp();
begin
  if actor is null or p_token is null or p_token !~ '^[a-f0-9]{64}$'
    then raise exception 'club_access_denied' using errcode='42501'; end if;
  h:=encode(sha256(convert_to(p_token,'UTF8')),'hex');
  perform pg_advisory_xact_lock(19462026,1312);
  select * into i from higo_club.invitations where secret_hash=h and revoked_at is null;
  if not found then raise exception 'Invitación vencida, utilizada o cancelada'; end if;
  select * into u from auth.users where id=actor and deleted_at is null and is_anonymous is not true
    and email_confirmed_at is not null and (banned_until is null or banned_until<=t);
  if not found or lower(u.email) is distinct from i.email then raise exception 'Ingresa con el correo confirmado que recibió la invitación'; end if;
  if i.claimed_at is not null then
    if i.claimed_by=actor and exists(select 1 from higo_club.operators where venue_id=i.venue_id and user_id=actor)
      then return jsonb_build_object('ok',true,'venue',i.venue_id); end if;
    raise exception 'Invitación vencida, utilizada o cancelada';
  end if;
  if i.expires_at<=t then raise exception 'Invitación vencida, utilizada o cancelada'; end if;
  -- Only service-created Club identities may receive a new merchant profile.
  -- Never trust user-editable metadata and never change an existing account role.
  if u.raw_app_meta_data->>'higo_club_enrollment'='true' then
    insert into public.profiles(id,full_name,email,role,status)
      values(actor,i.contact_name,i.email,'merchant','offline') on conflict(id) do nothing;
  end if;
  select * into pr from public.profiles where id=actor;
  if not found or pr.role not in ('merchant','passenger') or pr.archived_at is not null or pr.suspended_at is not null
    then raise exception 'Usa una cuenta separada, habilitada y sin perfil de conductor o administrador'; end if;
  insert into higo_club.operators values(i.venue_id,actor) on conflict do nothing;
  update higo_club.invitations set claimed_by=actor,claimed_at=t where id=i.id;
  insert into public.admin_audit_log(actor_id,action,entity_type,entity_id,before_data,after_data,reason)
    values(actor,'invite_accept','higo_club',i.venue_id::text,null,jsonb_build_object('invitation',i.id,'user',actor),'Invitación aceptada por el titular del correo');
  return jsonb_build_object('ok',true,'venue',i.venue_id);
end $$;

create or replace function public.higo_club_invite_admin(p_action text,p_data jsonb)
returns jsonb language sql security invoker set search_path='' as $$ select higo_club.invite_admin(p_action,p_data) $$;
create or replace function public.higo_club_invite_service(p_action text,p_data jsonb)
returns jsonb language sql security invoker set search_path='' as $$ select higo_club.invite_service(p_action,p_data) $$;
create or replace function public.higo_club_invite_accept(p_token text)
returns jsonb language sql security invoker set search_path='' as $$ select higo_club.invite_accept(p_token) $$;
revoke all on function higo_club.invite_admin(text,jsonb), public.higo_club_invite_admin(text,jsonb),
  higo_club.invite_accept(text),public.higo_club_invite_accept(text),
  higo_club.invite_service(text,jsonb),public.higo_club_invite_service(text,jsonb) from public,anon,authenticated,service_role;
grant execute on function higo_club.invite_admin(text,jsonb),public.higo_club_invite_admin(text,jsonb),
  higo_club.invite_accept(text),public.higo_club_invite_accept(text) to authenticated;
grant usage on schema higo_club to service_role;
grant execute on function higo_club.invite_service(text,jsonb),public.higo_club_invite_service(text,jsonb) to service_role;
-- A manual removal must also invalidate any unaccepted link for the same
-- venue and email, including links issued before a manual operator binding.
create or replace function higo_club.revoke_operator_invites()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  update higo_club.invitations x set revoked_at=clock_timestamp()
    where x.venue_id=old.venue_id and x.claimed_at is null and x.revoked_at is null
      and exists(select 1 from auth.users u where u.id=old.user_id and lower(u.email)=x.email);
  return old;
end $$;
revoke all on function higo_club.revoke_operator_invites() from public,anon,authenticated,service_role;
drop trigger if exists hc_revoke_operator_invites on higo_club.operators;
create trigger hc_revoke_operator_invites after delete on higo_club.operators
for each row execute function higo_club.revoke_operator_invites();
notify pgrst,'reload schema';
commit;
