-- Use an isolated database (CI or staging). Nothing in this transaction persists.
begin;
insert into auth.users(id,email,email_confirmed_at,role,aud)
select ('ba000000-0010-4000-a100-00000000000'||i)::uuid,'hc-test-'||i||'@example.invalid',now(),'authenticated','authenticated'
from generate_series(1,6) as i;
-- CI's historical fixture has no legacy subscription sync trigger.
-- Set the same initial state as the active weekly and monthly plans below.
insert into public.profiles(id,full_name,role,status,vehicle_type,subscription_status)
select ('ba000000-0010-4000-a100-00000000000'||i)::uuid,'Club test '||i,
  case when i=1 then 'admin' when i in (2,4,6) then 'driver' else 'passenger' end,
  'offline',case when i=2 then 'moto' else 'standard' end,
  case when i in (2,4) then 'active' else 'suspended' end from generate_series(1,6) as i;
insert into public.admin_staff_roles(user_id,staff_role,active)
values ('ba000000-0010-4000-a100-000000000001','super_admin',true);
insert into public.driver_memberships(driver_id,plan,period,amount,paid_at,expires_at,status,payment_method)
values ('ba000000-0010-4000-a100-000000000002','moto','weekly',4,now(),now()+interval '7 days','active','cash'),
 ('ba000000-0010-4000-a100-000000000004','standard','monthly',25,now(),now()+interval '30 days','active','cash'),
 ('ba000000-0010-4000-a100-000000000006','standard','monthly',25,now()-interval '32 days',now()-interval '2 days','expired','cash');
insert into public.rides(user_id,driver_id,status,service_type,pickup,dropoff,price,payment_method,completed_at)
values ('ba000000-0010-4000-a100-000000000003','ba000000-0010-4000-a100-000000000002','completed','ride','test A','test B',3,'cash',now());

-- Role switching is confined to this transaction. Never install test functions in the API schema.
create function pg_temp.hc_as(i int) returns void language plpgsql as $$
declare uid text:='ba000000-0010-4000-a100-00000000000'||i;
begin
 perform set_config('request.jwt.claim.sub',uid,true);
 perform set_config('request.jwt.claims',json_build_object('sub',uid,'role','authenticated','aal','aal2')::text,true);
end $$;
create function pg_temp.hc_denied(a text,d jsonb,expected text) returns void language plpgsql as $$
begin
 begin
   perform public.higo_club_rpc(a,d);
 exception when others then
   if position(expected in sqlerrm)=0 then raise; end if;
   return;
 end;
 raise exception 'Club test expected denial on %',a;
end $$;
create function pg_temp.hc_receipt_denied(p_venue uuid,p_reference uuid,expected text) returns void language plpgsql as $$
begin
 begin
   perform public.higo_club_receipts(p_venue,p_reference);
 exception when others then
   if position(expected in sqlerrm)=0 then raise; end if;
   return;
 end;
 raise exception 'Club receipt test expected denial';
end $$;
create function pg_temp.hc_insight_denied(a text,d jsonb,expected text) returns void language plpgsql as $$
begin
 begin
   perform public.higo_club_insights(a,d);
 exception when others then
   if position(expected in sqlerrm)=0 then raise; end if;
   return;
 end;
 raise exception 'Club insights expected denial on %',a;
end $$;
set local role authenticated;
do $$
declare
  admin jsonb; v jsonb; f jsonb; c jsonb; ticket jsonb; check1 jsonb; result jsonb;
  note jsonb:='{"reason":"Control de calidad"}'; venue text; other_venue text; offid text; second text; city text;
  event_id text; campaign text; d date; testop text:='hc-test-3@example.invalid';
  receipt jsonb; confirmed_id uuid; report jsonb; ticket_case jsonb; cid text;
begin
 if has_function_privilege('anon','public.higo_club_rpc(text,jsonb)','execute') or
    has_function_privilege('anon','public.higo_club_insights(text,jsonb)','execute') or
    has_function_privilege('anon','higo_club.insights(text,jsonb)','execute') or
    has_function_privilege('authenticated','higo_club.renewal_metrics(timestamptz,timestamptz,timestamptz)','execute') or
    has_function_privilege('authenticated','higo_club.venue_metrics(uuid,timestamptz,timestamptz,boolean)','execute') or
    has_table_privilege('authenticated','higo_club.cases','select,insert,update,delete') or
    has_function_privilege('anon','public.higo_club_receipts(uuid,uuid)','execute') or
    has_function_privilege('anon','higo_club.receipts(uuid,uuid)','execute') or
    has_table_privilege('authenticated','higo_club.claims','select,insert,update,delete') or
    has_function_privilege('authenticated','higo_club.eligibility(uuid,timestamptz)','execute') then
    raise exception 'Club access controls missing';
 end if;
 perform pg_temp.hc_as(1);
 admin:=public.higo_club_rpc('admin');
 select x->>'id' into city from jsonb_array_elements(admin->'cities') x where x->>'name'='Brión';
 d:=(admin->>'today')::date;
 if (admin->>'ceiling')::int<>0 or city is null then raise exception 'Club defaults'; end if;
 v:=note||jsonb_build_object('municipality',city,'shop','Club CI','address','Sede de prueba','hours','Lunes','independent',true);
 venue:=public.higo_club_rpc('venue',v)->>'id';
 other_venue:=public.higo_club_rpc('venue',v||'{"shop":"Otro comercio CI","address":"Otra sede"}'::jsonb)->>'id';
 perform public.higo_club_rpc('assign',note||jsonb_build_object('venue',other_venue,'email','hc-test-5@example.invalid'));
 f:=note||jsonb_build_object('venue',venue,'kind','wash','title','Lavado CI','rate',20,'vehicles',array['standard','moto'],
 'car',1000,'moto',500,'capacity',3,'min_trips',1,'active',true,'starts',d,'ends',d,'campaign_limit',0);
 perform pg_temp.hc_denied('offer',f,'Para activar');
 perform pg_temp.hc_denied('assign',jsonb_build_object('venue',venue,'email',testop),'motivo');
 perform public.higo_club_rpc('assign',note||jsonb_build_object('venue',venue,'email',testop));
 offid:=public.higo_club_rpc('offer',f)->>'id';
 second:=public.higo_club_rpc('offer',f||'{"title":"Otro lavado CI"}'::jsonb)->>'id';
 event_id:=public.higo_club_rpc('offer',f||'{"kind":"event","title":"Evento CI","car":0,"moto":0,"rate":100}'::jsonb)->>'id';
 perform pg_temp.hc_denied('offer',f||'{"kind":"oil","title":"Aceite CI","campaign_limit":300}'::jsonb,'límite global');
 perform public.higo_club_rpc('budget',note||'{"amount":200}'::jsonb);
 campaign:=public.higo_club_rpc('offer',f||'{"kind":"oil","title":"Aceite CI","campaign_limit":300}'::jsonb)->>'id';
 perform public.higo_club_rpc('cost',note||jsonb_build_object('municipality',city,'amount',3000));
 perform pg_temp.hc_as(6);
 perform pg_temp.hc_denied('issue',jsonb_build_object('offer',offid),'Renueva');
 perform pg_temp.hc_as(1);
 perform public.higo_club_rpc('trial',note||'{"email":"hc-test-6@example.invalid"}'::jsonb);
 perform pg_temp.hc_as(6);
 if not (public.higo_club_rpc('catalog')->>'eligible')::boolean then raise exception 'Trial'; end if;
 perform pg_temp.hc_denied('reserve',jsonb_build_object('offer',event_id),'plan pagado');
 perform pg_temp.hc_as(2);
 perform pg_temp.hc_denied('admin','{}','admin_permission_denied');
 c:=public.higo_club_rpc('issue',jsonb_build_object('offer',offid));
 if (c->>'saving')::int<>100 or length(c->>'pin')<>6 or
    public.higo_club_rpc('issue',jsonb_build_object('offer',offid))->>'id'<>c->>'id' then raise exception 'Issue'; end if;
 perform pg_temp.hc_denied('issue',jsonb_build_object('offer',second),'plazo');
 perform pg_temp.hc_as(5);
 if not (public.higo_club_rpc('check',jsonb_build_object('venue',other_venue,'pin',c->>'pin'))?'error') then
    raise exception 'Cross-store validation';
 end if;
 perform pg_temp.hc_denied('check',jsonb_build_object('venue',venue,'pin',c->>'pin'),'club_operator_required');
 perform pg_temp.hc_as(1);
 perform public.higo_club_rpc('pause',note||jsonb_build_object('offer',offid));
 perform pg_temp.hc_as(3);
 if jsonb_array_length(public.higo_club_rpc('stores')->'stores')<>1 then raise exception 'Stores'; end if;
 check1:=public.higo_club_rpc('check',jsonb_build_object('venue',venue,'pin',c->>'pin'));
 if check1?'error' or not check1?'proof' or check1?'driver_id' then raise exception 'Check failed'; end if;
 v:=jsonb_build_object('venue',venue,'claim',c->>'id');
 if not public.higo_club_rpc('confirm',v)?'error' then raise exception 'Missing proof'; end if;
 v:=v||jsonb_build_object('proof',check1->>'proof');
 result:=public.higo_club_rpc('confirm',v);
 if (result->>'confirmed')::boolean is distinct from true or not public.higo_club_rpc('confirm',v)?'error' then
    raise exception 'Duplicate redemption';
 end if;
 confirmed_id:=(result->>'id')::uuid;
 receipt:=public.higo_club_receipts(venue::uuid,confirmed_id);
 if jsonb_array_length(receipt->'receipts')<>1 or receipt#>>'{receipts,0,id}'<>confirmed_id::text
    or (receipt#>>'{receipts,0,price}')::int<>500
    or (receipt#>>'{receipts,0,saving}')::int<>100
    or (receipt#>>'{receipts,0,confirmed}')::boolean is distinct from true
    or (receipt->'receipts'->0) ?| array['driver_id','pin','proof','checked_by','subsidy'] then
    raise exception 'Scoped receipt fields or amount';
 end if;
 if jsonb_array_length(public.higo_club_receipts(venue::uuid,null)->'receipts')<>1 then raise exception 'Store history'; end if;
 report:=public.higo_club_insights('venue',jsonb_build_object('venue',venue));
 if (report#>>'{site,confirmed}')::int<>1 or (report#>>'{site,saving}')::int<>100 or
    (report#>>'{site,net}')::int<>400 or (report#>>'{site,drivers}')::int<>1 or
    (report->'site') ?| array['driver_id','subsidy','merchant','proof','pin'] or not exists (
      select 1 from jsonb_array_elements(report->'inventory') x where x->>'id'=offid
        and (x->>'confirmed')::int=1 and (x->>'held')::int=0 and (x->>'remaining')::int=2) then
    raise exception 'Venue insights scope, cost or capacity';
 end if;
 perform pg_temp.hc_insight_denied('venue',jsonb_build_object('venue',other_venue),'club_operator_required');
 perform pg_temp.hc_insight_denied('admin','{}','admin_permission_denied');
 perform pg_temp.hc_insight_denied('case_list','{}','admin_permission_denied');
 perform pg_temp.hc_receipt_denied(null,confirmed_id,'club_operator_required');
 perform pg_temp.hc_as(5);
 if jsonb_array_length(public.higo_club_receipts(other_venue::uuid,confirmed_id)->'receipts')<>0 then
    raise exception 'Receipt leaked across venues';
 end if;
 perform pg_temp.hc_receipt_denied(venue::uuid,confirmed_id,'club_operator_required');
 perform pg_temp.hc_as(1);
 receipt:=public.higo_club_receipts(null,confirmed_id);
 if jsonb_array_length(receipt->'receipts')<>1 or (receipt#>>'{receipts,0,subsidy}')::int<>0 then raise exception 'Admin receipt'; end if;
 perform pg_temp.hc_receipt_denied(null,null,'referencia exacta');
 perform pg_temp.hc_as(2);
 perform pg_temp.hc_receipt_denied(venue::uuid,confirmed_id,'club_operator_required');
 if (public.higo_club_rpc('catalog')->>'savings')::int<>100 then raise exception 'Savings'; end if;
 report:=public.higo_club_insights('driver');
 if (report#>>'{metrics,saving}')::int<>100 or (report#>>'{metrics,confirmed}')::int<>1
    or (report#>>'{metrics,total_confirmed}')::int<>1 or jsonb_array_length(report->'cases')<>0 then
    raise exception 'Driver insights';
 end if;
 ticket_case:=public.higo_club_insights('case_create',jsonb_build_object('claim',confirmed_id,'category','discount','description','El descuento no fue respetado.'));
 cid:=ticket_case->>'id';
 if cid is null or public.higo_club_insights('case_create',jsonb_build_object('claim',confirmed_id,'category','other','description','Un segundo intento de registro.'))->>'id'<>cid then
    raise exception 'Case creation idempotency';
 end if;
 if jsonb_array_length(public.higo_club_insights('driver')->'cases')<>1 then raise exception 'Driver case list'; end if;
 perform pg_temp.hc_as(4);
 perform pg_temp.hc_insight_denied('case_create',jsonb_build_object('claim',confirmed_id,'category','discount','description','Un canje de otra cuenta.'),'No se encontró');
 if jsonb_array_length(public.higo_club_insights('driver')->'cases')<>0 then raise exception 'Driver case isolation'; end if;
 perform pg_temp.hc_insight_denied('case_state',jsonb_build_object('case',cid,'status','resolved','expected','open','reason','No permitido'),'admin_permission_denied');
 perform pg_temp.hc_as(1);
 report:=public.higo_club_insights('case_list',jsonb_build_object('reference',confirmed_id));
 if jsonb_array_length(report->'cases')<>1 or report#>>'{cases,0,description}'<>'El descuento no fue respetado.' then raise exception 'Case search'; end if;
 perform pg_temp.hc_insight_denied('case_state',jsonb_build_object('case',cid,'status','in_review','expected','open'),'respuesta');
 perform public.higo_club_insights('case_state',jsonb_build_object('case',cid,'status','in_review','expected','open','reason','Estamos revisando el caso.'));
 perform pg_temp.hc_insight_denied('case_state',jsonb_build_object('case',cid,'status','resolved','expected','open','reason','Cambio obsoleto'),'cambió');
 perform public.higo_club_insights('case_state',jsonb_build_object('case',cid,'status','resolved','expected','in_review','reason','Se revisó con el aliado.'));
 report:=public.higo_club_insights('admin');
 if not exists(select 1 from jsonb_array_elements(report->'sites') x where x->>'id'=venue and (x->>'confirmed')::int=1
    and (x->>'merchant')::int=100 and (x->>'subsidy')::int=0) or (report#>>'{case_counts,resolved}')::int<1 then
    raise exception 'Admin insights';
 end if;
 perform pg_temp.hc_as(2);
 report:=public.higo_club_insights('driver');
 if report#>>'{cases,0,status}'<>'resolved' or report#>>'{cases,0,response}'<>'Se revisó con el aliado.' or
    (report#>>'{metrics,total_saving}')::int<>100 then raise exception 'Driver resolution or unchanged saving'; end if;

 perform pg_temp.hc_denied('issue',jsonb_build_object('offer',second),'plazo');
 ticket:=public.higo_club_rpc('reserve',jsonb_build_object('offer',event_id));
 perform public.higo_club_rpc('issue',jsonb_build_object('offer',event_id));
 perform public.higo_club_rpc('release',jsonb_build_object('offer',event_id,'claim',ticket->>'id'));
 perform pg_temp.hc_as(4);
 perform pg_temp.hc_denied('reserve',jsonb_build_object('offer',event_id),'viajes');
 c:=public.higo_club_rpc('issue',jsonb_build_object('offer',campaign));
 perform pg_temp.hc_as(2);
 perform pg_temp.hc_denied('issue',jsonb_build_object('offer',campaign),'presupuesto');
 perform pg_temp.hc_as(1);
 admin:=public.higo_club_rpc('admin');
 if (admin->>'held')::int<>200 or (admin->>'spent')::int<>0 or not exists(
    select 1 from jsonb_array_elements(admin->'cities') as m where m->>'id'=city and (m->>'merchant')::int=100
      and (m->>'subsidy')::int=0 and (m->>'cost')::int=3000) then raise exception 'Municipal accounting'; end if;
 perform pg_temp.hc_as(4);
 perform public.higo_club_rpc('cancel',jsonb_build_object('offer',campaign,'claim',c->>'id'));
 perform pg_temp.hc_as(1);
 if (public.higo_club_rpc('admin')->>'held')::int<>0 then raise exception 'Release funds'; end if;
 perform pg_temp.hc_as(3);
 if not (public.higo_club_rpc('check',jsonb_build_object('venue',venue,'pin',c->>'pin'))?'error') then
    raise exception 'Cancelled PIN';
 end if;
 perform pg_temp.hc_as(4);
 c:=public.higo_club_rpc('issue',jsonb_build_object('offer',campaign));
 perform pg_temp.hc_as(3);
 check1:=public.higo_club_rpc('check',jsonb_build_object('venue',venue,'pin',c->>'pin'));
 if not check1?'proof' then raise exception 'Could not issue proof'; end if;
 perform pg_temp.hc_as(1);
 perform public.higo_club_rpc('revoke',note||jsonb_build_object('venue',venue,'user','ba000000-0010-4000-a100-000000000003'));
 perform pg_temp.hc_as(3);
 perform pg_temp.hc_denied('confirm',jsonb_build_object('venue',venue,'claim',c->>'id','proof',check1->>'proof'),'club_operator_required');
 if jsonb_array_length(public.higo_club_rpc('stores')->'stores')<>0 then raise exception 'Revocation'; end if;
 perform pg_temp.hc_receipt_denied(venue::uuid,confirmed_id,'club_operator_required');
 perform pg_temp.hc_insight_denied('venue',jsonb_build_object('venue',venue),'club_operator_required');
end $$;
reset role;
-- Verify renewal math with a complete earlier month and baseline deltas.
do $$
declare
  first_day timestamptz; end_day timestamptz; expiration timestamptz; o uuid; before_stats jsonb; after_stats jsonb; d2 uuid:='ba000000-0010-4000-a100-000000000002'; d4 uuid:='ba000000-0010-4000-a100-000000000004';
begin
  first_day:=(date_trunc('month',now() at time zone 'America/Caracas')-interval '1 month') at time zone 'America/Caracas';
  end_day:=date_trunc('month',now() at time zone 'America/Caracas') at time zone 'America/Caracas';
  expiration:=first_day+interval '10 days';
  before_stats:=higo_club.renewal_metrics(first_day,end_day,now());
  select id into o from higo_club.offers where title='Lavado CI' limit 1;
  insert into higo_club.claims(offer_id,driver_id,vehicle,price,saving,subsidy,reserved_at,valid_until,redeemed_at)
  values(o,d2,'moto',500,100,0,expiration-interval '1 day',expiration-interval '1 day'+interval '5 minutes',expiration-interval '1 day');
  insert into public.driver_memberships(driver_id,plan,period,amount,paid_at,expires_at,status,payment_method)
  values(d2,'moto','weekly',4,expiration-interval '7 days',expiration,'expired','cash'),
        (d2,'moto','weekly',4,expiration+interval '1 day',expiration+interval '8 days','expired','cash'),
        (d4,'standard','monthly',25,expiration-interval '30 days',expiration,'expired','cash');
  after_stats:=higo_club.renewal_metrics(first_day,end_day,now());
  if (after_stats->>'club_total')::int<>(before_stats->>'club_total')::int+1 or
     (after_stats->>'club_renewed')::int<>(before_stats->>'club_renewed')::int+1 or
     (after_stats->>'other_total')::int<>(before_stats->>'other_total')::int+1 or
     (after_stats->>'other_renewed')::int<>(before_stats->>'other_renewed')::int then
     raise exception 'Renewal cohort: before %, after %', before_stats, after_stats;
  end if;
end $$;
select 'club_behavior_passed' as test, count(*) as confirmed, sum(saving) as savings_cents,
       sum(subsidy) as higo_cents, (select count(*) from higo_club.venues) as venues
from higo_club.claims where redeemed_at is not null;
rollback;
