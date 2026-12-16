-- Disposable local database only. Ensures municipality RPCs actually execute,
-- returns the expected fields, and reject a non-administrator.
begin;

-- Existing operational coverage zones must remain unverified by default.
do $$
begin
    if exists(select 1 from public.coverage_zones where reporting_verified) then
        raise exception 'municipal_ci_error: pre-existing coverage zones were incorrectly certified';
    end if;
    if public.higo_analytics_municipality_for_coordinates(10.4653, -65.9711) is not null then
        raise exception 'municipal_ci_error: uncertified coverage zone assigned a municipality';
    end if;
end;
$$;

insert into public.profiles(id,full_name,role,status,created_at,updated_at)
values
 ('00000000-0000-4000-8000-000000009991', 'Municipal Analytics CI Admin', 'admin', 'offline', now(), now()),
 ('00000000-0000-4000-8000-000000009992', 'Municipal Analytics CI Passenger', 'passenger', 'offline', now(), now())
on conflict (id) do nothing;

insert into public.admin_staff_roles(user_id,staff_role,active)
values ('00000000-0000-4000-8000-000000009991','super_admin',true)
on conflict (user_id) do update set staff_role='super_admin',active=true;

-- Exercise the authenticated RPC path, not a privileged postgres bypass.
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000009991',true);
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-4000-8000-000000009991","role":"authenticated","aal":"aal2"}',true);
set local role authenticated;

do $$
declare
    v_report jsonb;
    v_income jsonb;
begin
    v_report := public.admin_municipal_operational_kpis(30);
    v_income := public.admin_municipal_membership_revenue(30);

    if jsonb_typeof(v_report->'rows') is distinct from 'array'
       or jsonb_typeof(v_income->'rows') is distinct from 'array' then
        raise exception 'municipal_ci_error: report did not return array rows';
    end if;

    if not exists (
        select 1 from jsonb_array_elements(v_report->'rows') x
        where x->>'municipality'='Sin asignar'
          and x ? 'drivers_moto'
          and x ? 'rides_requested'
          and x ? 'deliveries_completed'
          and x ? 'shop_orders'
    ) then
        raise exception 'municipal_ci_error: unknown municipality or operational KPIs missing';
    end if;

    if not exists (
        select 1 from jsonb_array_elements(v_report->'rows') x
        where x->>'municipality'='Miranda · Brión'
    ) then
        raise exception 'municipal_ci_error: initial municipality missing';
    end if;
end;
$$;

-- Changing the session identity to a passenger must deny the same RPCs.
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000009992',true);
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-4000-8000-000000009992","role":"authenticated","aal":"aal1"}',true);

do $$
begin
    begin
        perform public.admin_municipal_operational_kpis(30);
        raise exception 'municipal_ci_error: non-admin accessed operational report';
    exception when others then
        if sqlerrm not like '%admin_permission_denied%' then raise; end if;
    end;

    begin
        perform public.admin_municipal_membership_revenue(30);
        raise exception 'municipal_ci_error: non-admin accessed membership revenue report';
    exception when others then
        if sqlerrm not like '%admin_permission_denied%' then raise; end if;
    end;
end;
$$;

rollback;
select 'municipal_analytics_behavior' as test_suite, true as passed;
