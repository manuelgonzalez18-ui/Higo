-- Higo Club. No sample offers or operators. Money is always USD cents.
begin;
create schema if not exists higo_club;
revoke all on schema higo_club from public, anon, authenticated;
grant usage on schema higo_club to authenticated;

-- Trial access is explicitly authorized by a club administrator. A profile
-- override alone never entitles a user to spend a merchant's inventory.
create table if not exists higo_club.trials (
    driver_id uuid primary key references auth.users(id) on delete cascade,
    starts_at timestamptz not null, revoked_at timestamptz
);
alter table higo_club.trials enable row level security;
create table if not exists higo_club.venues (
    id uuid primary key default gen_random_uuid(),
    municipality_id bigint not null references public.higo_municipalities(id),
    shop text not null check (length(trim(shop)) between 2 and 80),
    address text not null check (length(trim(address)) between 2 and 150),
    hours text not null check (length(trim(hours)) between 2 and 100),
    independent boolean not null default true,
    unique (municipality_id, shop, address)
);
create table if not exists higo_club.operators (
    venue_id uuid not null references higo_club.venues(id),
    user_id uuid not null references auth.users(id) on delete cascade,
    primary key (venue_id,user_id)
);
create index if not exists hc_operators_user on higo_club.operators(user_id);
create table if not exists higo_club.offers (
    id uuid primary key default gen_random_uuid(),
    venue_id uuid not null references higo_club.venues(id),
    title text not null check (length(trim(title)) between 2 and 90),
    kind text not null check (kind in ('wash','oil','tyre','shop','event')),
    vehicles text[] not null check (cardinality(vehicles)>0 and vehicles <@ array['moto','standard','van']),
    starts date not null, ends date not null check (ends>=starts),
    capacity integer not null check (capacity between 1 and 5000),
    rate integer not null check (rate between 1 and 100),
    car integer not null, moto integer not null,
    min_trips integer not null default 5 check (min_trips between 1 and 500),
    active boolean not null default false,
    campaign_limit integer not null default 0 check (campaign_limit between 0 and 100000000),
    check ((kind='event' and car=0 and moto=0 and campaign_limit=0) or
           (kind<>'event' and car between 100 and 10000000 and moto between 100 and 10000000)),
    unique(venue_id,title)
);
create table if not exists higo_club.budgets (
    period date primary key, ceiling integer not null check (ceiling between 0 and 100000000)
);
create table if not exists higo_club.costs (
    period date not null, municipality_id bigint not null references public.higo_municipalities(id),
    amount integer not null check (amount between 0 and 100000000),primary key (period,municipality_id)
);
create index if not exists hc_costs_municipality on higo_club.costs(municipality_id);
create table if not exists higo_club.claims (
    id uuid primary key default gen_random_uuid(),
    offer_id uuid not null references higo_club.offers(id),
    driver_id uuid not null, vehicle text not null,
    price integer not null, saving integer not null, subsidy integer not null,
    check (price>=saving and saving>=subsidy and subsidy>=0),
    reserved_at timestamptz not null, valid_until timestamptz not null,
    pin text check(pin ~ '^[0-9]{6}$'), pin_until timestamptz, checked_by uuid, proof uuid,
    cancelled_at timestamptz, redeemed_at timestamptz,
    check (redeemed_at is null or cancelled_at is null)
);
create index if not exists hc_claim_offer on higo_club.claims(offer_id,valid_until);
create index if not exists hc_claim_driver on higo_club.claims(driver_id,redeemed_at);
create unique index if not exists hc_claim_pin on higo_club.claims(pin) where pin is not null;
create index if not exists hc_claim_lock_expiry on higo_club.claims(pin_until) where pin is not null;
create index if not exists hc_claim_spend on higo_club.claims(reserved_at) where subsidy>0;
create index if not exists hc_claim_month on higo_club.claims(redeemed_at) where redeemed_at is not null;
create table if not exists higo_club.attempts (
    operator_id uuid primary key, since timestamptz not null, attempts integer not null
);
alter table higo_club.venues enable row level security;
alter table higo_club.operators enable row level security;
alter table higo_club.offers enable row level security;
alter table higo_club.budgets enable row level security;
alter table higo_club.costs enable row level security;
alter table higo_club.claims enable row level security;
alter table higo_club.attempts enable row level security;
revoke all on all tables in schema higo_club from public, anon, authenticated;

-- Server-side membership rules; an override or a zero-cost plan is not a paid ticket.
create or replace function higo_club.eligibility(p_user uuid,p_at timestamptz) returns jsonb
language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object(
    'vehicle',coalesce(p.vehicle_type,'standard'),
    'paid',m.paid,
    'eligible',m.current_plan or exists(select 1 from higo_club.trials tr
        where tr.driver_id=p.id and tr.revoked_at is null and tr.starts_at<=p_at and tr.starts_at+interval '30 days'>p_at),
    'trips',(select count(*) from public.rides r where r.driver_id=p.id and r.user_id<>p.id
      and r.status='completed' and r.service_type='ride' and r.completed_at between p_at-interval '30 days' and p_at)
  ) from public.profiles p cross join lateral (
    select coalesce(bool_or(dm.amount>0 and dm.paid_at is not null),false) paid,count(*)>0 current_plan
    from public.driver_memberships dm where dm.driver_id=p.id and dm.status='active'
      and dm.period in ('weekly','monthly') and p.subscription_status='active'
      and dm.voided_at is null and dm.expires_at>p_at and (dm.paid_at is null or dm.paid_at<=p_at)
  ) m where p.id=p_user and p.role='driver' and p.suspended_at is null and p.archived_at is null
    and exists(select 1 from auth.users au where au.id=p.id and au.deleted_at is null
      and (au.banned_until is null or au.banned_until<=p_at) and au.is_anonymous is not true)
$$;
revoke all on function higo_club.eligibility(uuid,timestamptz) from public, anon, authenticated;

-- Only the invoker wrapper is published. Every action derives its actor from Auth.
create or replace function higo_club.run(p_action text,p_data jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  actor uuid:=auth.uid();
  a public.profiles%rowtype;
  t timestamptz; local_day date; period_start date; cutoff timestamptz; start_time timestamptz;
  offrow higo_club.offers%rowtype; v higo_club.venues%rowtype; c higo_club.claims%rowtype;
  eligibility jsonb; info jsonb; before_value jsonb; details jsonb; object_id text;
  note text:=nullif(btrim(p_data->>'reason'),'');
  venue uuid:=(p_data->>'venue')::uuid; oid_arg uuid:=(p_data->>'offer')::uuid;
  uid uuid; qty integer; cost integer; ceiling_cents integer; held bigint; spent bigint;
  price_cents integer; discount_cents integer; subsidy_cents integer; code text; token uuid;
  is_admin boolean:=false;
begin
  if actor is null or coalesce(auth.jwt()->>'is_anonymous','false')='true' or p_action is null
     or p_data is null or jsonb_typeof(p_data)<>'object' then
    raise exception 'club_access_denied' using errcode='42501';
  end if;
  -- Serialize only club writes for the pilot. This lock never touches the ride/payment path.
  if p_action not in ('admin','catalog','stores','venue','assign','revoke','offer','pause','budget','cost','trial',
    'end_trial','issue','reserve','release','cancel','check','confirm') then
    raise exception 'club_access_denied' using errcode='42501';
  end if;
  if p_action not in ('admin','catalog','stores') then
    perform pg_advisory_xact_lock(19462026,1312);
  end if;
  t:=clock_timestamp();
  local_day:=(t at time zone 'America/Caracas')::date;
  period_start:=date_trunc('month',local_day::timestamp)::date;
  start_time:=period_start::timestamp at time zone 'America/Caracas';
  cutoff:=(period_start+interval '1 month') at time zone 'America/Caracas';
  select * into a from public.profiles where id=actor;
  if not found or a.archived_at is not null or a.suspended_at is not null or not exists(
    select 1 from auth.users au where au.id=actor and au.deleted_at is null and au.is_anonymous is not true
      and (au.banned_until is null or au.banned_until<=t)) then
    raise exception 'club_access_denied' using errcode='42501';
  end if;
  is_admin:=p_action in ('admin','venue','assign','revoke','offer','pause','budget','cost','trial','end_trial');
  if is_admin then
    if a.role is distinct from 'admin' then raise exception 'admin_permission_denied' using errcode='42501'; end if;
    perform public.higo_assert_admin('manage_promos',true);
    if p_action<>'admin' and (note is null or length(note) not between 3 and 200) then
      raise exception 'Indica un motivo de 3 a 200 caracteres.';
    end if;
  end if;
  if is_admin or p_action='issue' then
    select coalesce((select b.ceiling from higo_club.budgets b where b.period=period_start),0) into ceiling_cents;
    select coalesce(sum(x.subsidy) filter(where x.redeemed_at is not null),0),
           coalesce(sum(x.subsidy) filter(where x.redeemed_at is null and x.valid_until>t),0)
    into spent,held from higo_club.claims x where x.reserved_at>=start_time and x.reserved_at<cutoff
        and x.cancelled_at is null and x.subsidy>0;
  end if;

  if p_action='admin' then
    return jsonb_build_object('today',local_day,'ceiling',ceiling_cents,'spent',spent,'held',held,
      'cities',coalesce((select jsonb_agg(jsonb_build_object('id',m.id,'name',m.name,'state',m.state,
        'cost',(select k.amount from higo_club.costs k where k.period=period_start and k.municipality_id=m.id),
        'count',r.n,'subsidy',r.higo,'merchant',r.ally,'tickets',r.tickets,'active',m.active) order by m.name)
        from public.higo_municipalities m cross join lateral (
          select count(*) n,coalesce(sum(x.subsidy),0) higo,coalesce(sum(x.saving-x.subsidy),0) ally,
                 count(*) filter(where o.kind='event') tickets
          from higo_club.claims x join higo_club.offers o on o.id=x.offer_id
            join higo_club.venues z on z.id=o.venue_id
          where z.municipality_id=m.id and x.redeemed_at>=start_time and x.redeemed_at<cutoff
        ) r),'[]'::jsonb),
      'venues',coalesce((select jsonb_agg(to_jsonb(z)||jsonb_build_object('operators',coalesce((
         select jsonb_agg(jsonb_build_object('id',op.user_id,'email',u.email)) from higo_club.operators op
            join auth.users u on u.id=op.user_id where op.venue_id=z.id),'[]'::jsonb)) order by z.shop)
         from higo_club.venues z),'[]'::jsonb),
      'offers',coalesce((select jsonb_agg(to_jsonb(o)||to_jsonb(r) order by o.starts desc,o.title) from higo_club.offers o
        cross join lateral (
          select count(*) as occupied,count(x.redeemed_at) as confirmed,coalesce(sum(x.subsidy),0) as committed
          from higo_club.claims x where x.offer_id=o.id and x.cancelled_at is null
            and (x.redeemed_at is not null or x.valid_until>t)
        ) r),'[]'::jsonb),
      'recent',coalesce((select jsonb_agg(to_jsonb(y)) from (
        select x.id,x.redeemed_at,o.title,z.shop,x.saving,x.subsidy,o.kind
        from higo_club.claims x join higo_club.offers o on x.offer_id=o.id join higo_club.venues z on z.id=o.venue_id
        where x.redeemed_at is not null order by x.redeemed_at desc limit 40) y),'[]'::jsonb),
      'audit',coalesce((select jsonb_agg(to_jsonb(y)) from (select created_at,action,reason from public.admin_audit_log
          where entity_type='higo_club' order by created_at desc limit 30) y),'[]'::jsonb));
  end if;

  if is_admin then
    if venue is not null then
      select * into v from higo_club.venues z where z.id=venue;
      if not found then raise exception 'Sede inexistente.'; end if;
    end if;
    if p_action in ('trial','end_trial') then
      select u.id into uid from auth.users u join public.profiles p on p.id=u.id
        where lower(u.email)=lower(btrim(p_data->>'email')) and u.email_confirmed_at is not null
          and u.deleted_at is null and u.is_anonymous is not true and p.role='driver'
          and (p_action='end_trial' or (p.suspended_at is null and p.archived_at is null));
      if uid is null then raise exception 'Revisa la cuenta de conductor.'; end if;
      if p_action='trial' then
        insert into higo_club.trials(driver_id,starts_at) values(uid,t) on conflict do nothing;
        if not found then raise exception 'Ya se otorgó la prueba de fundador a esta cuenta.'; end if;
      else
        update higo_club.trials set revoked_at=t where driver_id=uid and revoked_at is null;
        if not found then raise exception 'No hay prueba de fundador para cancelar.'; end if;
      end if;
      object_id:=uid::text;
      details:=jsonb_build_object('action',p_action);
    elsif p_action='venue' then
      if not exists(select 1 from public.higo_municipalities m where m.id=(p_data->>'municipality')::bigint and m.active) then
        raise exception 'Selecciona un municipio activo.';
      end if;
      if venue is not null then
        before_value:=to_jsonb(v);
        if v.municipality_id<>(p_data->>'municipality')::bigint or v.shop<>btrim(p_data->>'shop') then
          raise exception 'Crea otra sede para cambiar el comercio o municipio.';
        end if;
        if exists(select 1 from higo_club.claims x join higo_club.offers o on x.offer_id=o.id
           where o.venue_id=venue and x.cancelled_at is null and x.redeemed_at is null and x.valid_until>t) then
           raise exception 'La sede tiene canjes pendientes.';
        end if;
        update higo_club.venues set address=btrim(p_data->>'address'),hours=btrim(p_data->>'hours'),
          independent=(p_data->>'independent')::boolean where id=venue returning * into v;
      else
        insert into higo_club.venues(municipality_id,shop,address,hours,independent)
        values((p_data->>'municipality')::bigint,btrim(p_data->>'shop'),btrim(p_data->>'address'),btrim(p_data->>'hours'),
          (p_data->>'independent')::boolean) returning * into v;
      end if;
      details:=to_jsonb(v); object_id:=v.id::text;
    elsif p_action in ('assign','revoke') then
      if venue is null then raise exception 'Selecciona una sede.'; end if;
      if p_action='assign' then
        select u.id into uid from auth.users u join public.profiles p on p.id=u.id
        where lower(u.email)=lower(btrim(p_data->>'email')) and u.email_confirmed_at is not null
          and u.deleted_at is null and (u.banned_until is null or u.banned_until<t) and u.is_anonymous is not true
          and p.role in ('merchant','passenger') and p.suspended_at is null and p.archived_at is null;
        if uid is null then raise exception 'Usa una cuenta Higo separada, habilitada y con correo confirmado.'; end if;
        insert into higo_club.operators values (venue,uid) on conflict do nothing;
      else
        uid:=(p_data->>'user')::uuid;
        delete from higo_club.operators where venue_id=venue and user_id=uid;
        if not found then raise exception 'El acceso ya fue retirado.'; end if;
        update higo_club.claims x set proof=null,checked_by=null where x.checked_by=uid and x.redeemed_at is null
          and x.offer_id in (select id from higo_club.offers o where o.venue_id=venue);
        if not exists(select 1 from higo_club.operators where venue_id=venue) then
          update higo_club.offers set active=false where venue_id=venue;
        end if;
      end if;
      details:=jsonb_build_object('venue',venue,'user',uid);object_id:=venue::text;
    elsif p_action in ('offer','pause') then
      if oid_arg is not null then
        select * into offrow from higo_club.offers o where o.id=oid_arg;
        if not found then raise exception 'Convenio inexistente.'; end if;
        before_value:=to_jsonb(offrow);
      end if;
      if p_action='pause' then
        update higo_club.offers set active=false where id=oid_arg returning * into offrow;
        if not found then raise exception 'Convenio inexistente.'; end if;
      else
        if venue is null or (oid_arg is not null and (offrow.venue_id<>venue or offrow.kind<>p_data->>'kind'
             or offrow.title<>btrim(p_data->>'title'))) then raise exception 'Crea otro convenio para cambiar su identidad.'; end if;
        if (p_data->>'active')::boolean and (not exists(select 1 from higo_club.operators op
            join public.profiles pr on pr.id=op.user_id join auth.users au on au.id=op.user_id
            where op.venue_id=venue and pr.role in ('merchant','passenger') and pr.archived_at is null and pr.suspended_at is null
              and au.email_confirmed_at is not null and au.deleted_at is null and (au.banned_until is null or au.banned_until<=t))
          or not exists(select 1 from public.higo_municipalities where id=v.municipality_id and active)
          or (p_data->>'ends')::date<local_day) then
          raise exception 'Para activar el convenio, revisa la fecha de cierre, el municipio y el operador de la sede.';
        end if;
        select count(*),coalesce(sum(x.subsidy),0) into qty,cost from higo_club.claims x where x.offer_id=oid_arg
          and x.cancelled_at is null and (x.redeemed_at is not null or x.valid_until>t);
        if qty>(p_data->>'capacity')::integer then raise exception 'Los cupos no cubren los compromisos existentes.'; end if;
        if (p_data->>'campaign_limit')::integer<cost then raise exception 'El tope debe cubrir los compromisos de la campaña.'; end if;
        if (p_data->>'campaign_limit')::integer>0 and (
          (p_data->>'ends')::date>=((period_start+interval '1 month')::date) or
          ((p_data->>'active')::boolean and ceiling_cents=0)) then
          raise exception 'Revisa el tope de la campaña, el límite global y la fecha de cierre dentro del mes.';
        end if;
        insert into higo_club.offers(id,venue_id,title,kind,vehicles,starts,ends,capacity,rate,car,moto,min_trips,active,campaign_limit)
        values(coalesce(oid_arg,gen_random_uuid()),venue,btrim(p_data->>'title'),p_data->>'kind',
         array(select jsonb_array_elements_text(p_data->'vehicles')),(p_data->>'starts')::date,(p_data->>'ends')::date,
         (p_data->>'capacity')::integer,(p_data->>'rate')::integer,(p_data->>'car')::integer,(p_data->>'moto')::integer,
         (p_data->>'min_trips')::integer,(p_data->>'active')::boolean,(p_data->>'campaign_limit')::integer)
        on conflict(id) do update set vehicles=excluded.vehicles,starts=excluded.starts,ends=excluded.ends,capacity=excluded.capacity,
          rate=excluded.rate,car=excluded.car,moto=excluded.moto,min_trips=excluded.min_trips,
          active=excluded.active,campaign_limit=excluded.campaign_limit returning * into offrow;
      end if;
      object_id:=offrow.id::text;details:=to_jsonb(offrow);
    elsif p_action='budget' then
      cost:=(p_data->>'amount')::integer;
      if cost<spent+held then raise exception 'El tope debe cubrir los subsidios gastados y apartados.'; end if;
      before_value:=jsonb_build_object('ceiling',ceiling_cents);
      insert into higo_club.budgets values(period_start,cost) on conflict(period) do update set ceiling=excluded.ceiling;
      object_id:=period_start::text;details:=jsonb_build_object('ceiling',cost);
    elsif p_action='cost' then
      cost:=(p_data->>'amount')::integer;
      select to_jsonb(y) into before_value from higo_club.costs y where y.period=period_start and y.municipality_id=(p_data->>'municipality')::bigint;
      insert into higo_club.costs values(period_start,(p_data->>'municipality')::bigint,cost)
        on conflict(period,municipality_id) do update set amount=excluded.amount;
      object_id:=period_start::text||'/'||(p_data->>'municipality');details:=jsonb_build_object('amount',cost);
    end if;
    insert into public.admin_audit_log(actor_id,action,entity_type,entity_id,before_data,after_data,reason)
    values(actor,'club.'||p_action,'higo_club',object_id,before_value,details,note);
    return jsonb_build_object('ok',true,'id',object_id);
  end if;

  if p_action in ('catalog','reserve','issue','cancel','release') then
    eligibility:=higo_club.eligibility(actor,t);
    if eligibility is null then raise exception 'club_driver_required' using errcode='42501'; end if;
    if p_action='catalog' then
      return eligibility||jsonb_build_object('today',local_day,
        'offers',coalesce((select jsonb_agg(jsonb_build_object(
          'id',o.id,'title',o.title,'kind',o.kind,'vehicles',o.vehicles,'ends',o.ends,'rate',o.rate,
          'price',case when eligibility->>'vehicle'='moto' then o.moto else o.car end,'min_trips',o.min_trips,
          'remaining',o.capacity-r.taken,'shop',z.shop,'hours',z.hours,'address',z.address,'municipality',m.name,
          'current',r.current_claim,'last',(
            select max(x.redeemed_at) from higo_club.claims x join higo_club.offers f on f.id=x.offer_id
            where x.driver_id=actor and (f.id=o.id or (o.kind='wash' and f.kind='wash'))
              and x.redeemed_at is not null)
        ) order by m.name,z.shop,o.title)
        from higo_club.offers o join higo_club.venues z on z.id=o.venue_id
        join public.higo_municipalities m on m.id=z.municipality_id
        cross join lateral (
          select count(*) taken,(jsonb_agg(jsonb_build_object('id',x.id,'expires',x.valid_until,
            'pin',case when x.pin_until>t then x.pin end,'pin_until',x.pin_until,'price',x.price,'saving',x.saving))
            filter(where x.driver_id=actor and x.redeemed_at is null))->0 current_claim
          from higo_club.claims x where x.offer_id=o.id and x.cancelled_at is null and (x.valid_until>t or x.redeemed_at is not null)
        ) r where (o.active and m.active and local_day between o.starts and o.ends) or r.current_claim is not null),'[]'::jsonb),
        'history',coalesce((select jsonb_agg(to_jsonb(y)) from (select x.id,x.redeemed_at,x.saving,o.title,z.shop,m.name municipality,o.kind
         from higo_club.claims x join higo_club.offers o on o.id=x.offer_id join higo_club.venues z on z.id=o.venue_id
         join public.higo_municipalities m on m.id=z.municipality_id where x.driver_id=actor and x.redeemed_at is not null
         order by x.redeemed_at desc limit 50) y),'[]'::jsonb),
        'savings',coalesce((select sum(x.saving) from higo_club.claims x where x.driver_id=actor and x.redeemed_at is not null),0));
    end if;
    select * into offrow from higo_club.offers where id=oid_arg;
    if not found then raise exception 'Beneficio no disponible.'; end if;
    select * into c from higo_club.claims x where x.offer_id=oid_arg and x.driver_id=actor and x.cancelled_at is null
      and x.redeemed_at is null and x.valid_until>t for update;
    if p_action in ('cancel','release') then
      if c.id is distinct from (p_data->>'claim')::uuid or c.id is null then raise exception 'El código o reserva ya caducó.'; end if;
      update higo_club.claims set pin=null,pin_until=null,proof=null,checked_by=null,
         cancelled_at=case when p_action='release' or offrow.kind<>'event' then t end where id=c.id;
      return jsonb_build_object('ok',true);
    end if;
    if c.id is null then
      if not (eligibility->>'eligible')::boolean then raise exception 'Renueva tu membresía en Higo Pay.'; end if;
      if not offrow.active or local_day not between offrow.starts and offrow.ends or
        not exists(select 1 from higo_club.venues z join public.higo_municipalities m on m.id=z.municipality_id
          where z.id=offrow.venue_id and m.active and exists(select 1 from higo_club.operators op where op.venue_id=z.id)) then
        raise exception 'El convenio no está disponible.';
      end if;
      if not coalesce(eligibility->>'vehicle'=any(offrow.vehicles),false) then raise exception 'Vehículo no admitido.'; end if;
      if offrow.kind='event' then
        if p_action<>'reserve' then raise exception 'Primero reserva tu entrada.'; end if;
        if not (eligibility->>'paid')::boolean or (eligibility->>'trips')::integer<offrow.min_trips then
          raise exception 'Revisa tu plan pagado y los viajes completados en 30 días.';
        end if;
      elsif p_action='reserve' then raise exception 'Solo se reservan entradas.';
      end if;
      if exists(select 1 from higo_club.claims x join higo_club.offers f on f.id=x.offer_id
        where x.driver_id=actor and x.cancelled_at is null and (f.id=oid_arg or (offrow.kind='wash' and f.kind='wash'))
        and ((x.redeemed_at is null and x.valid_until>t) or x.redeemed_at>t-interval '30 days'
          or (offrow.kind='event' and x.redeemed_at is not null))) then
        raise exception 'Ya tienes un canje o reserva dentro del plazo de este beneficio.';
      end if;
      select count(*),coalesce(sum(x.subsidy),0) into qty,cost from higo_club.claims x where x.offer_id=oid_arg
        and x.cancelled_at is null and (x.redeemed_at is not null or x.valid_until>t);
      if qty>=offrow.capacity then raise exception 'Se agotaron los cupos.'; end if;
      price_cents:=case when eligibility->>'vehicle'='moto' then offrow.moto else offrow.car end;
      discount_cents:=round(price_cents*offrow.rate/100.0);
      subsidy_cents:=case when offrow.campaign_limit>0 then discount_cents else 0 end;
      if subsidy_cents>0 and (cost+subsidy_cents>offrow.campaign_limit or spent+held+subsidy_cents>ceiling_cents) then
        raise exception 'Se agotó el presupuesto de esta campaña.';
      end if;
      insert into higo_club.claims(offer_id,driver_id,vehicle,price,saving,subsidy,reserved_at,valid_until)
      values(oid_arg,actor,eligibility->>'vehicle',price_cents,discount_cents,subsidy_cents,t,
        case when offrow.kind='event' then least(t+interval '24 hours',(offrow.ends+1)::timestamp at time zone 'America/Caracas') when subsidy_cents>0 then least(t+interval '5 minutes',cutoff)
        else t+interval '5 minutes' end) returning * into c;
    end if;
    if p_action='reserve' then
      if offrow.kind<>'event' then raise exception 'Solo se reservan entradas.'; end if;
      return jsonb_build_object('id',c.id,'expires',c.valid_until);
    end if;
    if offrow.kind<>'event' and (not (eligibility->>'eligible')::boolean or c.vehicle<>eligibility->>'vehicle') then
      raise exception 'Revisa la membresía y el vehículo antes de continuar.';
    end if;
    if c.pin is null or c.pin_until<=t then
      update higo_club.claims set pin=null,proof=null,checked_by=null where pin_until<=t and pin is not null;
      for i in 1..20 loop
        code:=(100000+(('x'||left(gen_random_uuid()::text,8))::bit(32)::bigint % 900000))::text;
        exit when not exists(select 1 from higo_club.claims x where x.pin=code);
        code:=null;
      end loop;
      if code is null then raise exception 'Intenta generar el código más tarde.'; end if;
      update higo_club.claims set pin=code,pin_until=least(t+interval '5 minutes',valid_until),proof=null,checked_by=null
         where id=c.id returning * into c;
    end if;
    return jsonb_build_object('pin',c.pin,'id',c.id,'pin_until',c.pin_until,'price',c.price,'saving',c.saving);
  end if;

  if p_action in ('stores','check','confirm') then
    if a.role is null or a.role not in ('merchant','passenger') or not exists (
      select 1 from auth.users u where u.id=actor and u.email_confirmed_at is not null and u.deleted_at is null
      and (u.banned_until is null or u.banned_until<t) and u.is_anonymous is not true) then
      raise exception 'club_operator_required' using errcode='42501';
    end if;
    if p_action='stores' then
      return jsonb_build_object('stores',coalesce((select jsonb_agg(jsonb_build_object(
         'id',z.id,'shop',z.shop,'address',z.address,'municipality',m.name) order by z.shop)
         from higo_club.operators op join higo_club.venues z on z.id=op.venue_id
         join public.higo_municipalities m on m.id=z.municipality_id where op.user_id=actor),'[]'::jsonb));
    end if;
    if not exists(select 1 from higo_club.operators op where op.user_id=actor and op.venue_id=venue) then
      raise exception 'club_operator_required' using errcode='42501';
    end if;
    if p_action='check' then
      insert into higo_club.attempts as lim values(actor,t,1) on conflict(operator_id) do update
        set since=case when lim.since<=t-interval '1 minute' then t else lim.since end,
            attempts=case when lim.since<=t-interval '1 minute' then 1 else least(20,lim.attempts+1) end
        returning attempts into qty;
      if qty>8 then return jsonb_build_object('error','Demasiados intentos. Espera un minuto.'); end if;
    end if;
    select x.* into c from higo_club.claims x join higo_club.offers o on o.id=x.offer_id
      where o.venue_id=venue and x.driver_id<>actor and x.cancelled_at is null and x.redeemed_at is null
        and x.pin_until>t and x.valid_until>t and x.pin is not null and
        ((p_action='check' and x.pin=p_data->>'pin') or (p_action='confirm' and x.id=(p_data->>'claim')::uuid
          and x.checked_by=actor and x.proof=(p_data->>'proof')::uuid)) for update of x;
    if c.id is null then return jsonb_build_object('error','Código no válido para esta sede, vencido o ya utilizado.'); end if;
    select * into offrow from higo_club.offers where id=c.offer_id;
    eligibility:=higo_club.eligibility(c.driver_id,t);
    if eligibility is null or (offrow.kind<>'event' and (not (eligibility->>'eligible')::boolean or eligibility->>'vehicle'<>c.vehicle)) then
       return jsonb_build_object('error','El beneficio ya no está habilitado.');
    end if;
    info:=jsonb_build_object('id',c.id,'title',offrow.title,'kind',offrow.kind,'vehicle',c.vehicle,
      'price',c.price,'saving',c.saving,'pin_until',c.pin_until);
    if p_action='check' then
      token:=gen_random_uuid();
      update higo_club.claims set proof=token,checked_by=actor where id=c.id;
      return info||jsonb_build_object('proof',token);
    end if;
    update higo_club.claims set redeemed_at=t,proof=null,pin=null,pin_until=null where id=c.id;
    return info||jsonb_build_object('confirmed',true,'redeemed_at',t);
  end if;
  raise exception 'club_access_denied' using errcode='42501';
end;
$$;

create or replace function public.higo_club_rpc(p_action text,p_data jsonb default '{}'::jsonb)
returns jsonb language sql security invoker set search_path = '' as $$
  select higo_club.run(p_action,p_data)
$$;
revoke all on function higo_club.run(text,jsonb) from public, anon, authenticated;
revoke all on function public.higo_club_rpc(text,jsonb) from public, anon, authenticated;
grant execute on function higo_club.run(text,jsonb) to authenticated;
grant execute on function public.higo_club_rpc(text,jsonb) to authenticated;
notify pgrst, 'reload schema';
commit;
