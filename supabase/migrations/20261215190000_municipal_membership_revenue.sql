-- Municipal membership revenue attribution (safe, non-retroactive).
-- Each membership stores the operational municipality at the time it is created.
-- Historical memberships remain unassigned until an explicit audited reconciliation.
begin;

create table if not exists public.higo_municipalities (
    id bigint generated always as identity primary key,
    code text not null unique,
    name text not null check (char_length(btrim(name)) between 2 and 120),
    state text not null check (char_length(btrim(state)) between 2 and 120),
    active boolean not null default true,
    created_at timestamptz not null default now()
);

insert into public.higo_municipalities(code, name, state)
values ('VE-MIR-BRION', 'Brión', 'Miranda')
on conflict (code) do nothing;

create table if not exists public.driver_operating_municipalities (
    driver_id uuid primary key references public.profiles(id) on delete cascade,
    municipality_id bigint not null references public.higo_municipalities(id) on delete restrict,
    assigned_by uuid references public.profiles(id) on delete set null,
    assigned_at timestamptz not null default now()
);
create index if not exists idx_driver_operating_municipalities_municipality
on public.driver_operating_municipalities(municipality_id);

alter table public.driver_memberships
    add column if not exists municipality_id bigint references public.higo_municipalities(id);
create index if not exists idx_driver_memberships_municipality_paid_at
on public.driver_memberships(municipality_id, paid_at desc)
where voided_at is null;

alter table public.higo_municipalities enable row level security;
alter table public.driver_operating_municipalities enable row level security;

revoke all on public.higo_municipalities from anon, authenticated;
revoke all on public.driver_operating_municipalities from anon, authenticated;
grant select on public.higo_municipalities to authenticated;
grant select on public.driver_operating_municipalities to authenticated;

drop policy if exists admin_read_higo_municipalities on public.higo_municipalities;
create policy admin_read_higo_municipalities
on public.higo_municipalities for select to authenticated
using (public.higo_is_admin());

drop policy if exists admin_read_driver_operating_municipalities on public.driver_operating_municipalities;
create policy admin_read_driver_operating_municipalities
on public.driver_operating_municipalities for select to authenticated
using (public.higo_is_admin());

-- Snapshot assignment when the trusted payment or admin-membership RPC inserts a row.
-- Never infer financial territory from a driver's current GPS coordinates.
create or replace function public.higo_set_membership_territory_at_payment()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
    new.municipality_id := (
        select a.municipality_id
        from public.driver_operating_municipalities a
        where a.driver_id = new.driver_id
    );

    return new;
end;
$$;

revoke execute on function public.higo_set_membership_territory_at_payment()
from public, anon, authenticated;
drop trigger if exists trg_higo_set_membership_territory_at_payment on public.driver_memberships;
create trigger trg_higo_set_membership_territory_at_payment
before insert on public.driver_memberships
for each row execute function public.higo_set_membership_territory_at_payment();

-- Prevent historical revenue from changing merely because a driver changes town.
create or replace function public.higo_reject_membership_territory_change()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
    if new.municipality_id is distinct from old.municipality_id then
        raise exception 'membership_territory_snapshot_is_immutable' using errcode = '23514';
    end if;
    return new;
end;
$$;

revoke execute on function public.higo_reject_membership_territory_change()
from public, anon, authenticated;
drop trigger if exists trg_higo_membership_territory_immutable on public.driver_memberships;
create trigger trg_higo_membership_territory_immutable
before update of municipality_id on public.driver_memberships
for each row execute function public.higo_reject_membership_territory_change();

-- Only admins with membership-management permission can assign a municipality.
create or replace function public.admin_assign_driver_municipality(
    p_driver_id uuid, p_municipality_id bigint
)
returns void
language plpgsql security definer
set search_path = public
as $$
declare
    v_previous bigint;
begin
    perform public.higo_assert_admin('manage_memberships', true);
    if not exists(select 1 from public.profiles where id=p_driver_id and role='driver') then
        raise exception 'driver_not_found' using errcode='22023';
    end if;
    if not exists(select 1 from public.higo_municipalities where id=p_municipality_id and active) then
        raise exception 'municipality_not_found' using errcode='22023';
    end if;

    select municipality_id into v_previous
    from public.driver_operating_municipalities
    where driver_id=p_driver_id;

    insert into public.driver_operating_municipalities
        (driver_id, municipality_id, assigned_by, assigned_at)
    values (p_driver_id, p_municipality_id, auth.uid(), now())
    on conflict (driver_id)
    do update set municipality_id=excluded.municipality_id,
                  assigned_by=excluded.assigned_by,
                  assigned_at=excluded.assigned_at;

    insert into public.admin_audit_log(
        actor_id, action, entity_type, entity_id, before_data, after_data, reason
    ) values (
        auth.uid(), 'driver.operating_municipality_changed', 'profile', p_driver_id::text,
        jsonb_build_object('municipality_id', v_previous),
        jsonb_build_object('municipality_id', p_municipality_id),
        'Asignación operativa para atribución de futuras membresías'
    );
end;
$$;
revoke execute on function public.admin_assign_driver_municipality(uuid,bigint)
from public, anon, authenticated;
grant execute on function public.admin_assign_driver_municipality(uuid,bigint)
to authenticated;

-- Expansion is not restricted to Brión; admins can add municipalities as approved.
create or replace function public.admin_create_higo_municipality(
    p_code text, p_name text, p_state text
)
returns bigint
language plpgsql security definer
set search_path = public
as $$
declare
    v_id bigint;
begin
    perform public.higo_assert_admin('manage_zones', true);
    if char_length(btrim(coalesce(p_code,''))) < 4 or
       char_length(btrim(coalesce(p_name,''))) < 2 or
       char_length(btrim(coalesce(p_state,''))) < 2 then
       raise exception 'invalid_municipality' using errcode='22023';
    end if;

    insert into public.higo_municipalities(code,name,state)
    values (upper(btrim(p_code)), btrim(p_name), btrim(p_state))
    returning id into v_id;

    insert into public.admin_audit_log(
        actor_id, action, entity_type, entity_id, after_data
    ) values (
        auth.uid(), 'municipality.create', 'municipality', v_id::text,
        jsonb_build_object('code', upper(btrim(p_code)),
                           'name', btrim(p_name), 'state', btrim(p_state))
    );
    return v_id;
end;
$$;
revoke execute on function public.admin_create_higo_municipality(text,text,text)
from public, anon, authenticated;
grant execute on function public.admin_create_higo_municipality(text,text,text)
to authenticated;

-- Reporting invariant:
--   verified_banesco: catalog-backed USD membership with a validated bank report
--   admin_unreconciled: catalog-backed admin entry, not yet bank-reconciled
--   needs_review: legacy currency/plan inconsistency or missing bank evidence
--   courtesy: free membership, never revenue
-- Payments without municipality are shown separately, not assigned retroactively.
create or replace function public.admin_municipal_membership_revenue(
    p_days integer default 30
)
returns jsonb
language plpgsql stable security definer
set search_path = public
as $$
declare
    v_days integer := greatest(1, least(coalesce(p_days,30),365));
    v_since timestamptz;
    v_rows jsonb;
begin
    perform public.higo_assert_admin('view_analytics');
    v_since := date_trunc('day', now()) - (v_days-1)*interval '1 day';

    with classified as (
        select
            m.id, m.municipality_id, m.amount, m.driver_id,
            case
                when m.amount = 0 or lower(coalesce(m.payment_method,'')) in ('cortesia','courtesy')
                    then 'courtesy'
                when m.plan_id is null or m.currency is distinct from 'USD' or m.amount < 0
                    then 'needs_review'
                when exists (
                    select 1 from public.payment_reports pr
                    where (
                        pr.membership_id=m.id
                        or (
                            pr.id::text=m.payment_report_id
                            and pr.driver_id=m.driver_id
                        )
                      )
                      and pr.status='validated'
                      and pr.amount_real > 0
                ) then 'verified_banesco'
                when m.source='admin'
                    then 'admin_unreconciled'
                else 'needs_review'
            end as classification
        from public.driver_memberships m
        where m.paid_at>=v_since and m.voided_at is null
          and m.status in ('active','expired')
    ), grouped as (
        select c.municipality_id,
            coalesce(h.state || ' · ' || h.name, 'Sin asignar') as municipality,
            count(*)::integer as memberships,
            count(distinct c.driver_id)::integer as drivers,
            coalesce(sum(c.amount) filter (where c.classification='verified_banesco'),0) as bank_validated_usd,
            count(*) filter (where c.classification='verified_banesco')::integer as bank_validated_payments,
            coalesce(sum(c.amount) filter (where c.classification='admin_unreconciled'),0) as admin_unreconciled_usd,
            count(*) filter (where c.classification='admin_unreconciled')::integer as admin_unreconciled_payments,
            count(*) filter (where c.classification='needs_review')::integer as needs_review_payments,
            count(*) filter (where c.classification='courtesy')::integer as courtesy_memberships
        from classified c
        left join public.higo_municipalities h on h.id=c.municipality_id
        group by c.municipality_id, h.state, h.name
    )
    select coalesce(jsonb_agg(to_jsonb(g) order by g.municipality), '[]'::jsonb)
    into v_rows
    from grouped g;

    return jsonb_build_object(
        'days',v_days,
        'since',v_since,
        'rows',v_rows,
        'generatedAt',now(),
        'revenueBasis','validated_banesco_memberships_usd_only',
        'warning','No corresponde a utilidad neta ni a liquidación fiscal o contractual.'
    );
end;
$$;
revoke execute on function public.admin_municipal_membership_revenue(integer)
from public, anon, authenticated;
grant execute on function public.admin_municipal_membership_revenue(integer)
to authenticated;

commit;
