-- Higo Club: private analytics and support cases. No new commercial offers,
-- payment effects, or changes to existing redemption/membership contracts.
begin;
create table if not exists higo_club.cases (
    id uuid primary key default gen_random_uuid(),
    claim_id uuid not null unique references higo_club.claims(id),
    category text not null check(category in ('discount','delivery','other')),
    description text not null check(length(btrim(description)) between 10 and 500),
    status text not null default 'open' check(status in ('open','in_review','resolved')),
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    response text check(response is null or length(btrim(response)) between 3 and 200)
);
alter table higo_club.cases enable row level security;
revoke all on table higo_club.cases from public, anon, authenticated;
create index if not exists hc_cases_status_updated on higo_club.cases(status,updated_at desc,id);
-- Existing claims indexes support date/driver/offer lookups; keep direct access private.

-- Statistics are based on confirmed deliveries, not asserted payments or
-- pending PINs. No driver identifiers, private receipts or subsidy details
-- are returned to merchants. Each row is one venue, even if it has no canjes.
create or replace function higo_club.venue_metrics(p_venue uuid,p_from timestamptz,p_to timestamptz,p_admin boolean)
returns jsonb language sql stable security invoker set search_path='' as $$
  with used as (
    select o.venue_id,x.driver_id,count(*) n,count(*) filter(where o.kind='event') tickets,
           sum(x.price-x.saving) net,sum(x.saving) saving,sum(x.subsidy) subsidy
    from higo_club.claims x join higo_club.offers o on o.id=x.offer_id
    where x.redeemed_at>=p_from and x.redeemed_at<p_to and (p_venue is null or o.venue_id=p_venue)
    group by o.venue_id,x.driver_id
  ), totals as (
    select venue_id,sum(n) confirmed,sum(tickets) tickets,count(*) drivers,
           count(*) filter(where n>1) repeat_drivers,sum(net) net,sum(saving) saving,sum(subsidy) subsidy
    from used group by venue_id
  )
  select coalesce(jsonb_agg(
    jsonb_build_object('id',z.id,'shop',z.shop,'municipality',m.name,'address',z.address,
      'confirmed',coalesce(a.confirmed,0),'tickets',coalesce(a.tickets,0),'drivers',coalesce(a.drivers,0),
      'repeat_drivers',coalesce(a.repeat_drivers,0),'net',coalesce(a.net,0),'saving',coalesce(a.saving,0))
    ||case when p_admin then jsonb_build_object('subsidy',coalesce(a.subsidy,0),
            'merchant',coalesce(a.saving-a.subsidy,0)) else '{}'::jsonb end order by m.name,z.shop,z.id),'[]'::jsonb)
  from higo_club.venues z join public.higo_municipalities m on m.id=z.municipality_id
  left join totals a on a.venue_id=z.id where p_venue is null or z.id=p_venue
$$;
revoke all on function higo_club.venue_metrics(uuid,timestamptz,timestamptz,boolean) from public, anon, authenticated;

-- Inventory is a current snapshot (not historical for the selected month).
-- Confirmed deliveries and still-valid reservations consume the same caps
-- as the existing club redemption RPC; expired/cancelled holds do not.
create or replace function higo_club.inventory(p_venue uuid,p_at timestamptz,p_admin boolean)
returns jsonb language sql stable security invoker set search_path='' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id',o.id,'venue',z.id,'shop',z.shop,'municipality',m.name,'title',o.title,'kind',o.kind,
    'starts',o.starts,'ends',o.ends,'capacity',o.capacity,'confirmed',r.confirmed,
    'held',r.held,'remaining',greatest(0,o.capacity-r.confirmed-r.held),
    'days_left',o.ends-(p_at at time zone 'America/Caracas')::date,
    'state',case when o.ends<(p_at at time zone 'America/Caracas')::date then 'expired'
      when not o.active then 'paused'
      when not m.active or not exists(select 1 from higo_club.operators op
          join public.profiles pr on pr.id=op.user_id join auth.users au on au.id=op.user_id
          where op.venue_id=z.id and pr.role in ('merchant','passenger') and pr.archived_at is null and pr.suspended_at is null
          and au.email_confirmed_at is not null and au.deleted_at is null and au.is_anonymous is not true
          and (au.banned_until is null or au.banned_until<=p_at)) then 'unavailable'
      when o.starts>(p_at at time zone 'America/Caracas')::date then 'scheduled'
      when o.capacity<=r.confirmed+r.held then 'sold_out' else 'active' end
    ) order by o.ends,z.shop,o.title,o.id),'[]'::jsonb)
  from higo_club.offers o join higo_club.venues z on z.id=o.venue_id
  join public.higo_municipalities m on m.id=z.municipality_id cross join lateral (
    select count(*) filter(where x.redeemed_at is not null) confirmed,
           count(*) filter(where x.redeemed_at is null and x.valid_until>p_at and x.cancelled_at is null) held
    from higo_club.claims x where x.offer_id=o.id
  ) r where (p_venue is null or z.id=p_venue) and (p_admin or o.active or r.confirmed+r.held>0)
$$;
revoke all on function higo_club.inventory(uuid,timestamptz,boolean) from public, anon, authenticated;

-- Observational renewal cohort (not a causal attribution). One first paid
-- weekly/monthly expiry per driver per month, with a complete 7-day followup.
-- A subsequent paid non-refunded/non-voided plan must extend that expiry.
-- Grouped by confirmed club use in the preceding 30 days (before expiry).
create or replace function higo_club.renewal_metrics(p_from timestamptz,p_to timestamptz,p_at timestamptz)
returns jsonb language sql stable security invoker set search_path='' as $$
  with first_expiry as (
    select distinct on (dm.driver_id) dm.id,dm.driver_id,dm.paid_at,dm.expires_at
    from public.driver_memberships dm
    where dm.period in ('weekly','monthly') and dm.amount>0 and dm.paid_at is not null
      and dm.paid_at<=dm.expires_at and dm.status in ('active','expired') and dm.voided_at is null
      and dm.expires_at>=p_from and dm.expires_at<p_to and dm.expires_at<=p_at-interval '7 days'
    order by dm.driver_id,dm.expires_at,dm.id
  ), classified as (
    select exists(select 1 from higo_club.claims x where x.driver_id=b.driver_id
      and x.redeemed_at>=b.expires_at-interval '30 days' and x.redeemed_at<b.expires_at) used,
      exists(select 1 from public.driver_memberships n where n.driver_id=b.driver_id and n.id<>b.id
      and n.period in ('weekly','monthly') and n.amount>0 and n.status in ('active','expired') and n.voided_at is null
      and n.paid_at>b.paid_at and n.paid_at>=b.expires_at-interval '7 days' and n.paid_at<=b.expires_at+interval '7 days'
      and n.expires_at>b.expires_at and n.paid_at<=n.expires_at) renewed
    from first_expiry b
  )
  select jsonb_build_object('club_total',count(*) filter(where used),'club_renewed',count(*) filter(where used and renewed),
    'other_total',count(*) filter(where not used),'other_renewed',count(*) filter(where not used and renewed))
  from classified
$$;
revoke all on function higo_club.renewal_metrics(timestamptz,timestamptz,timestamptz) from public, anon, authenticated;

create or replace function higo_club.insights(p_action text,p_data jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  actor uuid:=auth.uid();
  a public.profiles%rowtype;
  t timestamptz:=clock_timestamp(); today date; this_month date; month_day date;
  month_arg text; from_time timestamptz; to_time timestamptz;
  venue uuid; ref uuid; case_key uuid;
  row_case higo_club.cases%rowtype;
  category_arg text; desc_arg text; state_arg text; expected text; note text;
  metrics jsonb; cases_json jsonb; month_stats jsonb; status_counts jsonb;
begin
  if actor is null or coalesce(auth.jwt()->>'is_anonymous','false')='true' or p_action is null or
     p_data is null or jsonb_typeof(p_data)<>'object' or p_action not in ('driver','venue','admin','case_create','case_list','case_state') then
    raise exception 'club_access_denied' using errcode='42501';
  end if;
  select * into a from public.profiles where id=actor;
  if not found or a.archived_at is not null or a.suspended_at is not null or not exists(
    select 1 from auth.users au where au.id=actor and au.deleted_at is null and au.is_anonymous is not true
      and (au.banned_until is null or au.banned_until<=t)) then
    raise exception 'club_access_denied' using errcode='42501';
  end if;
  today:=(t at time zone 'America/Caracas')::date;
  this_month:=date_trunc('month',today::timestamp)::date;
  if p_action in ('admin','case_list','case_state') then
    if a.role is distinct from 'admin' then raise exception 'admin_permission_denied' using errcode='42501'; end if;
    perform public.higo_assert_admin('manage_promos',true);
  elsif p_action in ('driver','case_create') then
    if higo_club.eligibility(actor,t) is null then raise exception 'club_driver_required' using errcode='42501'; end if;
  elsif p_action='venue' then
    venue:=(p_data->>'venue')::uuid;
    if a.role is null or a.role not in ('merchant','passenger') or not exists(
      select 1 from auth.users u where u.id=actor and u.email_confirmed_at is not null and u.deleted_at is null
        and (u.banned_until is null or u.banned_until<=t) and u.is_anonymous is not true)
      or not exists(select 1 from higo_club.operators op where op.user_id=actor and op.venue_id=venue) then
      raise exception 'club_operator_required' using errcode='42501';
    end if;
  end if;

  if p_action in ('admin','venue','driver') then
    month_arg:=coalesce(nullif(p_data->>'month',''),to_char(this_month,'YYYY-MM'));
    if month_arg!~'^[0-9]{4}-(0[1-9]|1[0-2])$' then raise exception 'Mes inválido.'; end if;
    month_day:=(month_arg||'-01')::date;
    if month_day>this_month or month_day<(this_month-interval '11 months')::date then
      raise exception 'Consulta un mes de los últimos 12 meses.';
    end if;
    from_time:=month_day::timestamp at time zone 'America/Caracas';
    to_time:=(month_day+interval '1 month') at time zone 'America/Caracas';
  end if;

  if p_action='driver' then
    select jsonb_build_object(
      'saving',coalesce(sum(x.saving) filter(where x.redeemed_at>=from_time and x.redeemed_at<to_time),0),
      'confirmed',count(*) filter(where x.redeemed_at>=from_time and x.redeemed_at<to_time),
      'tickets',count(*) filter(where o.kind='event' and x.redeemed_at>=from_time and x.redeemed_at<to_time),
      'total_saving',coalesce(sum(x.saving),0),'total_confirmed',count(*))
    into metrics from higo_club.claims x join higo_club.offers o on o.id=x.offer_id
    where x.driver_id=actor and x.redeemed_at is not null;
    select coalesce(jsonb_agg(to_jsonb(y) order by y.updated_at desc,y.id),'[]'::jsonb) into cases_json from (
      select k.id,k.claim_id,k.category,k.description,k.status,k.created_at,k.updated_at,k.response,o.title,z.shop
      from higo_club.cases k join higo_club.claims x on x.id=k.claim_id join higo_club.offers o on o.id=x.offer_id
      join higo_club.venues z on z.id=o.venue_id where x.driver_id=actor order by k.updated_at desc,k.id limit 50
    ) y;
    return jsonb_build_object('month',month_arg,'today',today,'metrics',metrics,'cases',cases_json);
  elsif p_action='venue' then
    return jsonb_build_object('month',month_arg,'today',today,
       'site',higo_club.venue_metrics(venue,from_time,to_time,false)->0,'inventory',higo_club.inventory(venue,t,false));
  elsif p_action='admin' then
    select jsonb_build_object('confirmed',count(*),'drivers',count(distinct x.driver_id),
      'tickets',count(*) filter(where o.kind='event'),'saving',coalesce(sum(x.saving),0),
      'subsidy',coalesce(sum(x.subsidy),0),'merchant',coalesce(sum(x.saving-x.subsidy),0),
      'net',coalesce(sum(x.price-x.saving),0))
    into month_stats from higo_club.claims x join higo_club.offers o on o.id=x.offer_id
    where x.redeemed_at>=from_time and x.redeemed_at<to_time;
    select jsonb_build_object('open',count(*) filter(where status='open'),
      'in_review',count(*) filter(where status='in_review'),'resolved',count(*) filter(where status='resolved'))
    into status_counts from higo_club.cases;
    return jsonb_build_object('month',month_arg,'today',today,'metrics',month_stats,
      'sites',higo_club.venue_metrics(null,from_time,to_time,true),'inventory',higo_club.inventory(null,t,true),
      'renewal',higo_club.renewal_metrics(from_time,to_time,t),'case_counts',status_counts);
  elsif p_action='case_create' then
    ref:=(p_data->>'claim')::uuid;
    category_arg:=p_data->>'category'; desc_arg:=nullif(btrim(p_data->>'description'),'');
    if not exists(select 1 from higo_club.claims x where x.id=ref and x.driver_id=actor and x.redeemed_at is not null) then
      raise exception 'No se encontró un canje confirmado de tu cuenta.' using errcode='42501';
    end if;
    if category_arg is null or category_arg not in ('discount','delivery','other') or desc_arg is null or length(desc_arg) not between 10 and 500 then
      raise exception 'Selecciona un motivo y describe lo ocurrido (10 a 500 caracteres).';
    end if;
    insert into higo_club.cases(claim_id,category,description) values(ref,category_arg,desc_arg)
      on conflict(claim_id) do nothing;
    select * into row_case from higo_club.cases where claim_id=ref;
    return jsonb_build_object('ok',true,'id',row_case.id,'status',row_case.status);
  elsif p_action='case_list' then
    ref:=nullif(p_data->>'reference','')::uuid;
    state_arg:=coalesce(p_data->>'status','pending');
    if state_arg not in ('pending','open','in_review','resolved','all') then raise exception 'Estado inválido.'; end if;
    select coalesce(jsonb_agg(to_jsonb(y) order by y.updated_at desc,y.id),'[]'::jsonb) into cases_json from (
      select k.id,k.claim_id,k.category,k.description,k.status,k.created_at,k.updated_at,k.response,o.title,z.shop,m.name municipality
      from higo_club.cases k join higo_club.claims x on x.id=k.claim_id join higo_club.offers o on o.id=x.offer_id
      join higo_club.venues z on z.id=o.venue_id join public.higo_municipalities m on m.id=z.municipality_id
      where (ref is null or k.claim_id=ref or k.id=ref) and
        (ref is not null or state_arg='all' or (state_arg='pending' and k.status in ('open','in_review')) or k.status=state_arg)
      order by k.updated_at desc,k.id limit 51
    ) y;
    return jsonb_build_object('cases',cases_json,'more',jsonb_array_length(cases_json)>50);
  elsif p_action='case_state' then
    case_key:=(p_data->>'case')::uuid; state_arg:=p_data->>'status'; expected:=p_data->>'expected';
    note:=nullif(btrim(p_data->>'reason'),'');
    if note is null or length(note) not between 3 and 200 then raise exception 'Indica una respuesta de 3 a 200 caracteres.'; end if;
    select * into row_case from higo_club.cases where id=case_key for update;
    if not found then raise exception 'Reclamo inexistente.'; end if;
    if row_case.status is distinct from expected then raise exception 'El reclamo cambió. Actualiza antes de continuar.'; end if;
    if state_arg is null or not (
      (row_case.status='open' and state_arg in ('in_review','resolved')) or
      (row_case.status='in_review' and state_arg='resolved') or
      (row_case.status='resolved' and state_arg='in_review')) then
      raise exception 'Cambio de estado no permitido.';
    end if;
    update higo_club.cases set status=state_arg,response=note,updated_at=t where id=case_key;
    insert into public.admin_audit_log(actor_id,action,entity_type,entity_id,before_data,after_data,reason)
    values(actor,'club.case_state','higo_club',case_key::text,jsonb_build_object('status',row_case.status),
      jsonb_build_object('status',state_arg),note);
    return jsonb_build_object('ok',true,'id',case_key,'status',state_arg);
  end if;
  raise exception 'club_access_denied' using errcode='42501';
end;
$$;
create or replace function public.higo_club_insights(p_action text,p_data jsonb default '{}'::jsonb)
returns jsonb language sql security invoker set search_path='' as $$
  select higo_club.insights(p_action,p_data)
$$;
revoke all on function higo_club.insights(text,jsonb) from public, anon, authenticated;
revoke all on function public.higo_club_insights(text,jsonb) from public, anon, authenticated;
grant execute on function higo_club.insights(text,jsonb) to authenticated;
grant execute on function public.higo_club_insights(text,jsonb) to authenticated;
notify pgrst, 'reload schema';
commit;
