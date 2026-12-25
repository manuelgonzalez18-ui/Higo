-- Isolated invitations, rolled back at end. No email or Auth API side effects.
begin;
insert into auth.users(id,email,email_confirmed_at,role,aud,raw_app_meta_data)
values
 ('ba100000-0010-4000-a100-000000000001','hc-invite-admin@example.invalid',now(),'authenticated','authenticated','{}'),
 ('ba100000-0010-4000-a100-000000000002','hc-invite-existing@example.invalid',now(),'authenticated','authenticated','{}'),
 ('ba100000-0010-4000-a100-000000000003','hc-invite-new@example.invalid',now(),'authenticated','authenticated','{"higo_club_enrollment":true}'),
 ('ba100000-0010-4000-a100-000000000004','hc-invite-driver@example.invalid',now(),'authenticated','authenticated','{}');
insert into public.profiles(id,full_name,role,status)
values ('ba100000-0010-4000-a100-000000000001','Invite test admin','admin','offline'),
 ('ba100000-0010-4000-a100-000000000002','Invite test ally','passenger','offline'),
 ('ba100000-0010-4000-a100-000000000004','Invite test driver','driver','offline');
insert into public.admin_staff_roles(user_id,staff_role,active) values
 ('ba100000-0010-4000-a100-000000000001','super_admin',true);

do $$
declare
  adm uuid:='ba100000-0010-4000-a100-000000000001';
  existing uuid:='ba100000-0010-4000-a100-000000000002';
  newcomer uuid:='ba100000-0010-4000-a100-000000000003';
  driver uuid:='ba100000-0010-4000-a100-000000000004';
  v1 uuid; v2 uuid; city bigint; t1 text:=repeat('a',64);t2 text:=repeat('b',64);
  t3 text:=repeat('c',64); t4 text:=repeat('d',64);
  h1 text; h2 text; h3 text; h4 text; r jsonb; id1 uuid; id2 uuid;
  payload jsonb;
begin
  if has_function_privilege('authenticated','public.higo_club_invite_service(text,jsonb)','execute')
    or has_function_privilege('anon','public.higo_club_invite_accept(text)','execute')
    or has_function_privilege('anon','public.higo_club_invite_admin(text,jsonb)','execute')
    or has_table_privilege('authenticated','higo_club.invitations','select,insert,update,delete') then
    raise exception 'Invitation access controls missing';
  end if;
  select id into city from public.higo_municipalities where name='Brión' limit 1;
  insert into higo_club.venues(municipality_id,shop,address,hours) values(city,'Invite CI A','CI A','Lunes') returning id into v1;
  insert into higo_club.venues(municipality_id,shop,address,hours) values(city,'Invite CI B','CI B','Lunes') returning id into v2;
  h1:=encode(sha256(convert_to(t1,'UTF8')),'hex'); h2:=encode(sha256(convert_to(t2,'UTF8')),'hex');
  h3:=encode(sha256(convert_to(t3,'UTF8')),'hex'); h4:=encode(sha256(convert_to(t4,'UTF8')),'hex');
  payload:=jsonb_build_object('actor',adm,'venue',v1,'email','hc-invite-existing@example.invalid','name','Test ally','hash',h1,'reason','Control de calidad');
  r:=public.higo_club_invite_service('issue',payload);id1:=(r->>'id')::uuid;
  perform public.higo_club_invite_service('delivery',jsonb_build_object('id',id1,'hash',h1,'sent',true));
  r:=public.higo_club_invite_service('inspect',jsonb_build_object('hash',h1));
  if r->>'existing'<>'true' or r->>'shop'<>'Invite CI A' then raise exception 'Existing invite inspect'; end if;
  -- Role and permission checked for listing and cancellation.
  perform set_config('request.jwt.claim.sub',driver::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',driver,'role','authenticated','aal','aal2')::text,true);
  begin
    perform public.higo_club_invite_admin('list',jsonb_build_object('venue',v1));
    raise exception 'unexpected admin access';
  exception when insufficient_privilege then null; end;
  begin
    perform public.higo_club_invite_accept(t1);
    raise exception 'unexpected wrong recipient';
  exception when others then if sqlerrm not like 'Ingresa con el correo%' then raise; end if; end;
  perform set_config('request.jwt.claim.sub',adm::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',adm,'role','authenticated','aal','aal2')::text,true);
  r:=public.higo_club_invite_admin('list',jsonb_build_object('venue',v1));
  if r::text like '%'||h1||'%' or r->'invitations'->0->>'delivery'<>'sent' then raise exception 'Invitation secret or delivery'; end if;
  -- Rotation: resend after cooldown, old secret unusable.
  update higo_club.invitations set created_at=now()-interval '2 minutes' where id=id1;
  r:=public.higo_club_invite_service('issue',payload||jsonb_build_object('hash',h2,'id',id1));id2:=(r->>'id')::uuid;
  perform set_config('request.jwt.claim.sub',existing::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',existing,'role','authenticated','aal','aal2')::text,true);
  begin
    perform public.higo_club_invite_accept(t1);
    raise exception 'unexpected rotated token access';
  exception when others then if sqlerrm not like 'Invitación vencida%' then raise; end if; end;
  perform public.higo_club_invite_accept(t2);
  perform public.higo_club_invite_accept(t2); -- same user, same active operator: idempotent
  if not exists(select 1 from higo_club.operators where venue_id=v1 and user_id=existing)
    or exists(select 1 from higo_club.operators where venue_id=v2 and user_id=existing)
    or (select role from public.profiles where id=existing)<>'passenger' then raise exception 'Wrong scope or role'; end if;
  delete from higo_club.operators where venue_id=v1 and user_id=existing;
  begin
    perform public.higo_club_invite_accept(t2);
    raise exception 'unexpected revoked operator reactivation';
  exception when others then if sqlerrm not like 'Invitación vencida%' then raise; end if; end;
  -- Existing verified Auth identity from the Club provisioning endpoint, no passenger profile.
  r:=public.higo_club_invite_service('issue',payload||jsonb_build_object('venue',v2,'email','hc-invite-new@example.invalid','hash',h3));
  perform set_config('request.jwt.claim.sub',newcomer::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',newcomer,'role','authenticated','aal','aal2')::text,true);
  perform public.higo_club_invite_accept(t3);
  if (select role from public.profiles where id=newcomer)<>'merchant' or
    not exists(select 1 from higo_club.operators where venue_id=v2 and user_id=newcomer) then raise exception 'Merchant profile/binding'; end if;
  -- Cancel and verify denial.
  r:=public.higo_club_invite_service('issue',payload||jsonb_build_object('venue',v2,'email','hc-invite-cancel@example.invalid','hash',h4));
  perform set_config('request.jwt.claim.sub',adm::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',adm,'role','authenticated','aal','aal2')::text,true);
  perform public.higo_club_invite_admin('cancel',jsonb_build_object('venue',v2,'id',r->>'id','reason','Cancel test'));
  begin
    perform public.higo_club_invite_service('inspect',jsonb_build_object('hash',h4));
    raise exception 'unexpected cancelled inspection';
  exception when others then if sqlerrm not like 'Invitación vencida%' then raise; end if; end;
end $$;
rollback;
