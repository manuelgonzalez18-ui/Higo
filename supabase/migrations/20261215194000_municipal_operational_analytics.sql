-- Phase 2 of municipal analytics: operational KPIs, not partner finance.
-- Requires 20261215190000_municipal_membership_revenue.sql.
-- No historical backfill: municipality attribution begins only when staff
-- verifies a territorial zone or explicitly attributes a driver/application/store.
begin;

alter table public.coverage_zones
    add column if not exists reporting_municipality_id bigint
        references public.higo_municipalities(id) on delete restrict,
    add column if not exists reporting_verified boolean not null default false;

alter table public.rides
    add column if not exists reporting_municipality_id bigint
        references public.higo_municipalities(id) on delete restrict;
create index if not exists idx_rides_reporting_municipality_created
    on public.rides(reporting_municipality_id,created_at desc);

alter table public.driver_applications
    add column if not exists reporting_municipality_id bigint
        references public.higo_municipalities(id) on delete restrict;
create index if not exists idx_driver_applications_reporting_municipality_created
    on public.driver_applications(reporting_municipality_id,created_at desc);

alter table public.stores
    add column if not exists reporting_municipality_id bigint
        references public.higo_municipalities(id) on delete restrict;

alter table public.orders
    add column if not exists reporting_municipality_id bigint
        references public.higo_municipalities(id) on delete restrict;
create index if not exists idx_orders_reporting_municipality_created
    on public.orders(reporting_municipality_id,created_at desc);

-- Drivers and customers must never be able to rewrite historical town tags.
-- These checks run as the caller (SECURITY INVOKER, never SECURITY DEFINER).
create or replace function public.higo_restrict_operational_territory_updates()
returns trigger
language plpgsql set search_path=''
as $territory_guard$
begin
    if new.reporting_municipality_id is distinct from old.reporting_municipality_id then
        if tg_table_name in ('rides','orders')
           or current_user not in ('postgres','supabase_admin','service_role') then
            raise exception 'operational_territory_snapshot_is_immutable'
                using errcode='23514';
        end if;
    end if;
    return new;
end;
$territory_guard$;
revoke execute on function public.higo_restrict_operational_territory_updates()
from public,anon,authenticated;
drop trigger if exists trg_higo_ride_reporting_territory_immutable on public.rides;
create trigger trg_higo_ride_reporting_territory_immutable
before update of reporting_municipality_id on public.rides
for each row execute function public.higo_restrict_operational_territory_updates();
drop trigger if exists trg_higo_order_reporting_territory_immutable on public.orders;
create trigger trg_higo_order_reporting_territory_immutable
before update of reporting_municipality_id on public.orders
for each row execute function public.higo_restrict_operational_territory_updates();
drop trigger if exists trg_higo_store_reporting_territory_restricted on public.stores;
create trigger trg_higo_store_reporting_territory_restricted
before update of reporting_municipality_id on public.stores
for each row execute function public.higo_restrict_operational_territory_updates();
drop trigger if exists trg_higo_application_reporting_territory_restricted on public.driver_applications;
create trigger trg_higo_application_reporting_territory_restricted
before update of reporting_municipality_id on public.driver_applications
for each row execute function public.higo_restrict_operational_territory_updates();

-- A circular coverage zone is NOT, by itself, a municipality boundary.
-- Administrative certification is required separately; all existing zones
-- remain unverified (e.g. Higuerote currently uses a wide operational radius).
create or replace function public.higo_clear_verified_zone_on_geometry_change()
returns trigger
language plpgsql set search_path=''
as $$
begin
    -- Only the audited admin RPC may enable reporting verification.
    if new.reporting_verified and not old.reporting_verified
       and current_user not in ('postgres','supabase_admin','service_role') then
        raise exception 'zone_boundary_verification_requires_audit' using errcode='42501';
    end if;
    if new.center_lat is distinct from old.center_lat
       or new.center_lng is distinct from old.center_lng
       or new.radius_km is distinct from old.radius_km
       or new.reporting_municipality_id is distinct from old.reporting_municipality_id then
        new.reporting_verified := false;
    end if;
    return new;
end;
$$;
revoke execute on function public.higo_clear_verified_zone_on_geometry_change()
from public,anon,authenticated;
drop trigger if exists trg_higo_clear_verified_zone on public.coverage_zones;
create trigger trg_higo_clear_verified_zone
before update on public.coverage_zones
for each row execute function public.higo_clear_verified_zone_on_geometry_change();

-- Admin must certify that this zone is genuinely contained in the municipality.
-- A note with verification methodology is audited; never infer from its name.
create or replace function public.admin_verify_zone_municipality(
    p_zone_id bigint,
    p_municipality_id bigint,
    p_verification_note text
)
returns void
language plpgsql security definer set search_path=''
as $$
declare
    v_before jsonb;
begin
    perform public.higo_assert_admin('manage_zones',true);
    if char_length(btrim(coalesce(p_verification_note,''))) < 20 then
        raise exception 'municipal_boundary_verification_note_required' using errcode='22023';
    end if;
    if not exists (
        select 1 from public.higo_municipalities
        where id=p_municipality_id and active
    ) then
        raise exception 'municipality_not_available' using errcode='22023';
    end if;

    select to_jsonb(z) into v_before
    from public.coverage_zones z where id=p_zone_id for update;
    if not found then raise exception 'coverage_zone_not_found' using errcode='22023'; end if;

    -- First set the association (which clears any previous verification).
    update public.coverage_zones
       set reporting_municipality_id=p_municipality_id
     where id=p_zone_id;

    -- Then certify without modifying the circular geometry or municipality.
    update public.coverage_zones
       set reporting_verified=true
     where id=p_zone_id;

    insert into public.admin_audit_log(
        actor_id,action,entity_type,entity_id,before_data,after_data,reason
    ) values(
        auth.uid(),'analytics.zone_municipality_verified','coverage_zone',p_zone_id::text,
        jsonb_build_object('municipality_id',v_before->'reporting_municipality_id',
                           'verified',v_before->'reporting_verified'),
        jsonb_build_object('municipality_id',p_municipality_id,'verified',true),
        btrim(p_verification_note)
    );
end;
$$;
revoke execute on function public.admin_verify_zone_municipality(bigint,bigint,text)
from public,anon,authenticated;
grant execute on function public.admin_verify_zone_municipality(bigint,bigint,text)
to authenticated;

-- Only correctly certified and non-overlapping circular zones may attribute
-- requests; anything ambiguous or uncovered remains "Sin asignar".
create or replace function public.higo_analytics_municipality_for_coordinates(
    p_lat double precision,
    p_lng double precision
)
returns bigint
language sql stable security definer set search_path=''
as $$
    with matches as (
        select z.reporting_municipality_id
        from public.coverage_zones z
        where z.active and z.reporting_verified
          and z.reporting_municipality_id is not null
          and p_lat between -90 and 90 and p_lng between -180 and 180
          and 6371.0088 * 2 * asin(sqrt(least(1.0,
              power(sin(radians(p_lat-z.center_lat)/2),2)
              + cos(radians(p_lat)) * cos(radians(z.center_lat))
              * power(sin(radians(p_lng-z.center_lng)/2),2)
          ))) <= z.radius_km
    )
    select case when count(*)=1 then min(reporting_municipality_id)
                else null end
    from matches;
$$;
revoke execute on function public.higo_analytics_municipality_for_coordinates(double precision,double precision)
from public,anon,authenticated;

create or replace function public.higo_snapshot_ride_reporting_municipality()
returns trigger
language plpgsql security definer set search_path=''
as $$
begin
    if new.pickup_lat is not null and new.pickup_lng is not null then
        new.reporting_municipality_id :=
            public.higo_analytics_municipality_for_coordinates(new.pickup_lat,new.pickup_lng);
    else
        new.reporting_municipality_id := null;
    end if;
    return new;
end;
$$;
revoke execute on function public.higo_snapshot_ride_reporting_municipality()
from public,anon,authenticated;
drop trigger if exists trg_higo_snapshot_ride_reporting_municipality on public.rides;
create trigger trg_higo_snapshot_ride_reporting_municipality
before insert on public.rides
for each row execute function public.higo_snapshot_ride_reporting_municipality();

-- A store belongs to its trading location, never a delivery destination.
create or replace function public.higo_snapshot_store_reporting_municipality()
returns trigger
language plpgsql security definer set search_path=''
as $$
begin
    new.reporting_municipality_id :=
       public.higo_analytics_municipality_for_coordinates(new.latitude,new.longitude);
    return new;
end;
$$;
revoke execute on function public.higo_snapshot_store_reporting_municipality()
from public,anon,authenticated;
drop trigger if exists trg_higo_snapshot_store_reporting_municipality on public.stores;
create trigger trg_higo_snapshot_store_reporting_municipality
before insert on public.stores
for each row execute function public.higo_snapshot_store_reporting_municipality();

create or replace function public.higo_snapshot_order_reporting_municipality()
returns trigger
language plpgsql security definer set search_path=''
as $$
begin
    select s.reporting_municipality_id into new.reporting_municipality_id
    from public.stores s where s.id=new.store_id;
    return new;
end;
$$;
revoke execute on function public.higo_snapshot_order_reporting_municipality()
from public,anon,authenticated;
drop trigger if exists trg_higo_snapshot_order_reporting_municipality on public.orders;
create trigger trg_higo_snapshot_order_reporting_municipality
before insert on public.orders
for each row execute function public.higo_snapshot_order_reporting_municipality();

-- Existing stores and applications may be attributed only after an individual,
-- documented administrative check. No mass-inference from free-text city.
create or replace function public.admin_assign_application_reporting_municipality(
    p_application_id uuid, p_municipality_id bigint, p_reason text
)
returns void language plpgsql security definer set search_path=''
as $$
declare
    v_previous bigint;
begin
    perform public.higo_assert_admin('manage_drivers',true);
    if char_length(btrim(coalesce(p_reason,''))) < 12 then
        raise exception 'verification_reason_required' using errcode='22023';
    end if;
    if not exists(select 1 from public.higo_municipalities
                  where id=p_municipality_id and active) then
        raise exception 'municipality_not_found' using errcode='22023';
    end if;

    select reporting_municipality_id into v_previous
    from public.driver_applications where id=p_application_id for update;
    if not found then raise exception 'application_not_found' using errcode='22023'; end if;
    if v_previous is not null then
        raise exception 'application_municipality_already_verified' using errcode='23514';
    end if;

    update public.driver_applications
       set reporting_municipality_id=p_municipality_id where id=p_application_id;
    insert into public.admin_audit_log(
        actor_id,action,entity_type,entity_id,after_data,reason
    ) values (
        auth.uid(),'analytics.driver_application_municipality_set',
        'driver_application',p_application_id::text,
        jsonb_build_object('municipality_id',p_municipality_id),btrim(p_reason)
    );
end;
$$;
revoke execute on function public.admin_assign_application_reporting_municipality(uuid,bigint,text)
from public,anon,authenticated;
grant execute on function public.admin_assign_application_reporting_municipality(uuid,bigint,text)
to authenticated;

create or replace function public.admin_assign_store_reporting_municipality(
    p_store_id uuid, p_municipality_id bigint, p_reason text
)
returns void language plpgsql security definer set search_path=''
as $$
declare
    v_previous bigint;
begin
    perform public.higo_assert_admin('manage_shop',true);
    if char_length(btrim(coalesce(p_reason,''))) < 12 then
        raise exception 'verification_reason_required' using errcode='22023';
    end if;
    if not exists(select 1 from public.higo_municipalities
                  where id=p_municipality_id and active) then
        raise exception 'municipality_not_found' using errcode='22023';
    end if;

    select reporting_municipality_id into v_previous
    from public.stores where id=p_store_id for update;
    if not found then raise exception 'store_not_found' using errcode='22023'; end if;
    if v_previous is not null then
        raise exception 'store_municipality_already_verified' using errcode='23514';
    end if;

    update public.stores set reporting_municipality_id=p_municipality_id where id=p_store_id;

    insert into public.admin_audit_log(
        actor_id,action,entity_type,entity_id,after_data,reason
    ) values (
        auth.uid(),'analytics.store_municipality_set','store',p_store_id::text,
        jsonb_build_object('municipality_id',p_municipality_id),btrim(p_reason)
    );
end;
$$;
revoke execute on function public.admin_assign_store_reporting_municipality(uuid,bigint,text)
from public,anon,authenticated;
grant execute on function public.admin_assign_store_reporting_municipality(uuid,bigint,text)
to authenticated;

-- Reporting uses only municipality snapshots, never current driver GPS.
-- Active drivers/stores are CURRENT assignments; ride/order/app metrics
-- use creation timestamps, latest status and their original municipality.
create or replace function public.admin_municipal_operational_kpis(p_days integer default 30)
returns jsonb language plpgsql stable security definer set search_path=''
as $$
declare
    v_days integer := greatest(1,least(coalesce(p_days,30),365));
    v_since timestamptz;
    v_rows jsonb;
begin
    perform public.higo_assert_admin('view_analytics');
    v_since := date_trunc('day',now())-(v_days-1)*interval '1 day';

    with regions as (
        select m.id as municipality_id,m.state||' · '||m.name as municipality
        from public.higo_municipalities m
        union all select null::bigint,'Sin asignar'::text
    ), d as (
        select a.municipality_id,
            count(*)::integer as drivers_registered,
            count(*) filter(where lower(coalesce(nullif(p.vehicle_type,''),p.vehicle_model,'')) in ('moto','motorcycle','motocicleta'))::integer as drivers_moto,
            count(*) filter(where lower(coalesce(nullif(p.vehicle_type,''),p.vehicle_model,'')) in ('carro','car','auto','standard'))::integer as drivers_car,
            count(*) filter(where lower(coalesce(nullif(p.vehicle_type,''),p.vehicle_model,'')) in ('van','camioneta','pickup'))::integer as drivers_van,
            count(*) filter (
                where p.status='online' and p.updated_at > now()-interval '90 seconds'
            )::integer as drivers_online,
            count(*) filter (
                where ads.membership_state in ('active','expiring_soon','grace_period')
            )::integer as drivers_with_membership
        from public.driver_operating_municipalities a
        join public.profiles p on p.id=a.driver_id and p.role='driver'
             and p.archived_at is null
        left join public.admin_driver_membership_status ads on ads.id=p.id
        group by a.municipality_id
    ), unknown_drivers as (
        select count(*)::integer as drivers_registered,
            count(*) filter(where lower(coalesce(nullif(p.vehicle_type,''),p.vehicle_model,'')) in ('moto','motorcycle','motocicleta'))::integer as drivers_moto,
            count(*) filter(where lower(coalesce(nullif(p.vehicle_type,''),p.vehicle_model,'')) in ('carro','car','auto','standard'))::integer as drivers_car,
            count(*) filter(where lower(coalesce(nullif(p.vehicle_type,''),p.vehicle_model,'')) in ('van','camioneta','pickup'))::integer as drivers_van,
            count(*) filter (
                where p.status='online' and p.updated_at > now()-interval '90 seconds'
            )::integer as drivers_online,
            count(*) filter (
                where ads.membership_state in ('active','expiring_soon','grace_period')
            )::integer as drivers_with_membership
        from public.profiles p
        left join public.driver_operating_municipalities a on a.driver_id=p.id
        left join public.admin_driver_membership_status ads on ads.id=p.id
        where p.role='driver' and p.archived_at is null and a.driver_id is null
    ), a as (
        select reporting_municipality_id as municipality_id,
            count(*)::integer as driver_applications,
            count(*) filter(where status='converted')::integer as applications_converted,
            count(*) filter(where status='rejected')::integer as applications_rejected
        from public.driver_applications
        where created_at >= v_since
        group by reporting_municipality_id
    ), r as (
        select reporting_municipality_id as municipality_id,
            count(*) filter(where service_type='ride')::integer as rides_requested,
            count(*) filter(where service_type='ride' and accepted_at is not null)::integer as rides_accepted,
            count(*) filter(where service_type='ride' and status='completed')::integer as rides_completed,
            count(*) filter(where service_type='ride' and status='cancelled')::integer as rides_cancelled,
            count(distinct user_id) filter(where service_type='ride')::integer as passengers_with_requests,
            count(*) filter(where service_type='delivery')::integer as deliveries_requested,
            count(*) filter(where service_type='delivery' and status='completed')::integer as deliveries_completed,
            count(*) filter(where service_type='delivery' and status='cancelled')::integer as deliveries_cancelled,
            count(distinct user_id) filter(where service_type='delivery')::integer as delivery_customers
        from public.rides
        where created_at >= v_since
        group by reporting_municipality_id
    ), o as (
        select reporting_municipality_id as municipality_id,
            count(*)::integer as shop_orders,
            count(*) filter(where status in ('completed','delivered'))::integer as shop_orders_completed,
            count(*) filter(where status='cancelled')::integer as shop_orders_cancelled,
            count(distinct customer_id)::integer as shop_customers
        from public.orders
        where created_at >= v_since
        group by reporting_municipality_id
    ), s as (
        select reporting_municipality_id as municipality_id,
            count(*)::integer as stores_registered
        from public.stores
        group by reporting_municipality_id
    )
    select coalesce(jsonb_agg(
      jsonb_build_object(
        'municipality_id',regions.municipality_id,
        'municipality',regions.municipality,
        'drivers_registered',coalesce(
            case when regions.municipality_id is null then ud.drivers_registered
                 else d.drivers_registered end,0),
        'drivers_moto',coalesce(
            case when regions.municipality_id is null then ud.drivers_moto else d.drivers_moto end,0),
        'drivers_car',coalesce(
            case when regions.municipality_id is null then ud.drivers_car else d.drivers_car end,0),
        'drivers_van',coalesce(
            case when regions.municipality_id is null then ud.drivers_van else d.drivers_van end,0),
        'drivers_online',coalesce(
            case when regions.municipality_id is null then ud.drivers_online
                 else d.drivers_online end,0),
        'drivers_with_membership',coalesce(
            case when regions.municipality_id is null then ud.drivers_with_membership
                 else d.drivers_with_membership end,0),
        'driver_applications',coalesce(a.driver_applications,0),
        'applications_converted',coalesce(a.applications_converted,0),
        'applications_rejected',coalesce(a.applications_rejected,0),
        'rides_requested',coalesce(r.rides_requested,0),
        'rides_accepted',coalesce(r.rides_accepted,0),
        'rides_completed',coalesce(r.rides_completed,0),
        'rides_cancelled',coalesce(r.rides_cancelled,0),
        'passengers_with_requests',coalesce(r.passengers_with_requests,0),
        'deliveries_requested',coalesce(r.deliveries_requested,0),
        'deliveries_completed',coalesce(r.deliveries_completed,0),
        'deliveries_cancelled',coalesce(r.deliveries_cancelled,0),
        'delivery_customers',coalesce(r.delivery_customers,0),
        'shop_orders',coalesce(o.shop_orders,0),
        'shop_orders_completed',coalesce(o.shop_orders_completed,0),
        'shop_orders_cancelled',coalesce(o.shop_orders_cancelled,0),
        'shop_customers',coalesce(o.shop_customers,0),
        'stores_registered',coalesce(s.stores_registered,0)
      ) order by regions.municipality
    ),'[]'::jsonb)
    into v_rows
    from regions
    left join d on d.municipality_id=regions.municipality_id
    cross join unknown_drivers ud
    left join a on a.municipality_id is not distinct from regions.municipality_id
    left join r on r.municipality_id is not distinct from regions.municipality_id
    left join o on o.municipality_id is not distinct from regions.municipality_id
    left join s on s.municipality_id is not distinct from regions.municipality_id;

    return jsonb_build_object(
        'days',v_days,'rows',v_rows,'generatedAt',now(),
        'attribution_basis','For new rides: pickup inside exactly one administrator-verified territorial zone. Orders: store municipality. Driver accounts: current admin assignment.',
        'historical_limit','No historical backfill; unknown or ambiguous municipalities are kept as Sin asignar.'
    );
end;
$$;
revoke execute on function public.admin_municipal_operational_kpis(integer)
from public,anon,authenticated;
grant execute on function public.admin_municipal_operational_kpis(integer)
to authenticated;

commit;
