-- Phase 1 financing bookkeeping for municipal expansion.
-- This migration depends on 20261215190000_municipal_membership_revenue.sql (PR #194).
-- No preset investment amount, no promised return rate and NO automatic transfers.
-- Separates money contributed, cash outflows and capital/return actually paid.
begin;

create table if not exists public.higo_municipal_financing_projects (
    id uuid primary key default gen_random_uuid(),
    municipality_id bigint not null references public.higo_municipalities(id) on delete restrict,
    name text not null check (char_length(btrim(name)) between 3 and 160),
    partner_label text not null default 'Socio estratégico'
        check (char_length(btrim(partner_label)) between 2 and 160),
    contract_reference text,
    created_by uuid not null references public.profiles(id) on delete restrict,
    created_at timestamptz not null default now(),
    constraint higo_financing_contract_reference_length check (
        contract_reference is null or char_length(btrim(contract_reference)) between 6 and 240
    )
);

create index if not exists higo_financing_projects_municipality
on public.higo_municipal_financing_projects(municipality_id, created_at desc);

create table if not exists public.higo_municipal_finance_entries (
    id uuid primary key default gen_random_uuid(),
    project_id uuid not null references public.higo_municipal_financing_projects(id) on delete restrict,
    kind text not null check (kind in (
        'capital_contribution',
        'launch_expense',
        'operating_expense',
        'central_cost_allocation',
        'tax_payment',
        'expense_refund',
        'capital_recovered',
        'partner_return_paid'
    )),
    occurred_on date not null,
    amount_original numeric(18,2) not null check (amount_original > 0),
    currency text not null check (currency in ('USD','VES')),
    bcv_rate numeric(18,6),
    fx_rate_date date,
    fx_source text,
    amount_usd numeric(18,2) generated always as (
        case when currency='USD' then amount_original
             else round(amount_original / nullif(bcv_rate,0),2)
        end
    ) stored,
    document_reference text not null check (char_length(btrim(document_reference)) between 6 and 200),
    description text not null check (char_length(btrim(description)) between 6 and 800),
    status text not null default 'pending' check (status in ('pending','approved','rejected')),
    entered_by uuid not null references public.profiles(id) on delete restrict,
    entered_at timestamptz not null default now(),
    reviewed_by uuid references public.profiles(id) on delete restrict,
    reviewed_at timestamptz,
    review_note text,
    constraint higo_finance_exchange_requirements check (
        (currency='USD' and bcv_rate is null and fx_rate_date is null and fx_source is null)
        or
        (currency='VES' and bcv_rate > 0 and fx_rate_date is not null
         and fx_source is not null and char_length(btrim(fx_source)) >= 3)
    ),
    constraint higo_finance_review_coherence check (
        (status='pending' and reviewed_by is null and reviewed_at is null)
        or
        (status in ('approved','rejected') and reviewed_by is not null and reviewed_at is not null
         and reviewed_by <> entered_by)
    ),
    unique (project_id, document_reference)
);

create index if not exists higo_financing_entries_project_created
on public.higo_municipal_finance_entries(project_id, entered_at desc);
create index if not exists higo_financing_entries_pending
on public.higo_municipal_finance_entries(status, entered_at)
where status='pending';

alter table public.higo_municipal_financing_projects enable row level security;
alter table public.higo_municipal_finance_entries enable row level security;
revoke all on public.higo_municipal_financing_projects from public, anon, authenticated;
revoke all on public.higo_municipal_finance_entries from public, anon, authenticated;

-- Both tables are private; authenticated clients can only access strictly
-- authorized SECURITY DEFINER RPCs, never update or delete ledger rows.
create or replace function public.admin_open_municipal_financing_project(
    p_municipality_id bigint,
    p_name text,
    p_partner_label text default 'Socio estratégico',
    p_contract_reference text default null
)
returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare
    v_id uuid;
begin
    perform public.higo_assert_admin('manage_memberships',true);
    if not exists (
        select 1 from public.higo_municipalities
        where id=p_municipality_id and active
    ) then
        raise exception 'municipality_not_found_or_inactive' using errcode='22023';
    end if;
    if char_length(btrim(coalesce(p_name,''))) < 3
       or char_length(btrim(coalesce(p_partner_label,''))) < 2 then
        raise exception 'invalid_financing_project' using errcode='22023';
    end if;

    insert into public.higo_municipal_financing_projects(
        municipality_id,name,partner_label,contract_reference,created_by
    ) values (
        p_municipality_id, btrim(p_name), btrim(p_partner_label),
        nullif(btrim(p_contract_reference),''),auth.uid()
    ) returning id into v_id;

    insert into public.admin_audit_log(actor_id,action,entity_type,entity_id,after_data)
    values(auth.uid(),'financing.project_created','municipal_financing_project',v_id::text,
        jsonb_build_object('municipality_id',p_municipality_id,'name',btrim(p_name),
                           'contract_reference',nullif(btrim(p_contract_reference),'')));
    return v_id;
end;
$$;

-- A project can start in planning without a signed agreement.
-- Attach its contract reference later, only once, before any partner payout is approved.
create or replace function public.admin_attach_municipal_financing_contract(
    p_project_id uuid, p_contract_reference text
)
returns void
language plpgsql security definer
set search_path = ''
as $
declare
    v_updated uuid;
begin
    perform public.higo_assert_admin('manage_memberships',true);
    if char_length(btrim(coalesce(p_contract_reference,''))) < 6 then
        raise exception 'signed_contract_reference_required' using errcode='22023';
    end if;

    update public.higo_municipal_financing_projects
    set contract_reference=btrim(p_contract_reference)
    where id=p_project_id and contract_reference is null
    returning id into v_updated;

    if v_updated is null then
        raise exception 'project_not_found_or_contract_already_registered'
            using errcode='23514';
    end if;

    insert into public.admin_audit_log(actor_id,action,entity_type,entity_id,after_data)
    values(auth.uid(),'financing.contract_registered','municipal_financing_project',
           p_project_id::text,jsonb_build_object('contract_reference',btrim(p_contract_reference)));
end;
$;

create or replace function public.admin_register_municipal_finance_entry(
    p_project_id uuid,
    p_kind text,
    p_occurred_on date,
    p_amount numeric,
    p_currency text,
    p_document_reference text,
    p_description text,
    p_bcv_rate numeric default null,
    p_fx_rate_date date default null,
    p_fx_source text default null
)
returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare
    v_id uuid;
    v_currency text := upper(btrim(coalesce(p_currency,'')));
begin
    perform public.higo_assert_admin('manage_memberships',true);
    if not exists(select 1 from public.higo_municipal_financing_projects where id=p_project_id) then
        raise exception 'financing_project_not_found' using errcode='22023';
    end if;
    if p_kind not in (
        'capital_contribution','launch_expense','operating_expense','central_cost_allocation',
        'tax_payment','expense_refund','capital_recovered','partner_return_paid'
    ) or p_kind is null then
        raise exception 'invalid_financial_kind' using errcode='22023';
    end if;
    if p_amount is null or p_amount <= 0 or p_amount > 1000000000000 then
        raise exception 'invalid_amount' using errcode='22023';
    end if;
    if p_occurred_on is null or p_occurred_on > current_date then
        raise exception 'invalid_financial_date' using errcode='22023';
    end if;
    if char_length(btrim(coalesce(p_document_reference,''))) < 6 or
       char_length(btrim(coalesce(p_description,''))) < 6 then
        raise exception 'document_and_description_required' using errcode='22023';
    end if;
    if v_currency not in ('USD','VES') then
        raise exception 'unsupported_currency' using errcode='22023';
    end if;
    if v_currency='VES' and (
         p_bcv_rate is null or p_bcv_rate <= 0 or
         p_fx_rate_date is null or p_fx_rate_date > p_occurred_on or
         char_length(btrim(coalesce(p_fx_source,''))) < 3
    ) then
        raise exception 'documented_exchange_rate_required' using errcode='22023';
    end if;
    if v_currency='USD' and
       (p_bcv_rate is not null or p_fx_rate_date is not null or p_fx_source is not null) then
        raise exception 'usd_must_not_have_fx_rate' using errcode='22023';
    end if;

    insert into public.higo_municipal_finance_entries(
        project_id,kind,occurred_on,amount_original,currency,bcv_rate,fx_rate_date,fx_source,
        document_reference,description,entered_by
    ) values (
        p_project_id,p_kind,p_occurred_on,p_amount,v_currency,p_bcv_rate,p_fx_rate_date,
        nullif(btrim(p_fx_source),''),
        btrim(p_document_reference),btrim(p_description),auth.uid()
    ) returning id into v_id;

    insert into public.admin_audit_log(actor_id,action,entity_type,entity_id,after_data)
    values(auth.uid(),'financing.entry_submitted','municipal_finance_entry',v_id::text,
        jsonb_build_object('project_id',p_project_id,'kind',p_kind,
                           'currency',v_currency,'amount_original',p_amount,
                           'document_reference',btrim(p_document_reference)));
    return v_id;
end;
$$;

create or replace function public.admin_review_municipal_finance_entry(
    p_entry_id uuid,
    p_approve boolean,
    p_note text default null
)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
    v_entry public.higo_municipal_finance_entries%rowtype;
    v_capital numeric;
    v_recovered numeric;
    v_contract text;
begin
    perform public.higo_assert_admin('manage_memberships',true);
    select * into v_entry from public.higo_municipal_finance_entries
    where id=p_entry_id for update;
    if not found then raise exception 'financing_entry_not_found' using errcode='22023'; end if;
    if v_entry.status<>'pending' then raise exception 'financing_entry_already_reviewed' using errcode='23514'; end if;
    if v_entry.entered_by=auth.uid() then
        raise exception 'financial_self_approval_forbidden' using errcode='42501';
    end if;
    if p_approve is null then raise exception 'decision_required' using errcode='22023'; end if;
    if not p_approve and char_length(btrim(coalesce(p_note,''))) < 8 then
        raise exception 'rejection_reason_required' using errcode='22023';
    end if;

    -- Two concurrent reviews of capital and payouts are serialized by project.
    perform 1 from public.higo_municipal_financing_projects
      where id=v_entry.project_id for update;

    if p_approve and v_entry.kind in ('capital_recovered','partner_return_paid') then
        select contract_reference into v_contract
        from public.higo_municipal_financing_projects
        where id=v_entry.project_id;
        if coalesce(btrim(v_contract),'')='' then
            raise exception 'signed_contract_reference_required_for_partner_payments'
                using errcode='23514';
        end if;
    end if;

    if p_approve and v_entry.kind='capital_recovered' then
        select
            coalesce(sum(amount_usd) filter (where kind='capital_contribution'),0),
            coalesce(sum(amount_usd) filter (where kind='capital_recovered'),0)
        into v_capital,v_recovered
        from public.higo_municipal_finance_entries
        where project_id=v_entry.project_id and status='approved';
        if v_recovered + v_entry.amount_usd > v_capital then
            raise exception 'capital_recovery_exceeds_documented_contributions'
                using errcode='23514';
        end if;
    end if;

    update public.higo_municipal_finance_entries
    set status=case when p_approve then 'approved' else 'rejected' end,
        reviewed_by=auth.uid(),reviewed_at=now(),review_note=nullif(btrim(p_note),'')
    where id=p_entry_id;

    insert into public.admin_audit_log(actor_id,action,entity_type,entity_id,after_data,reason)
    values(auth.uid(),
        case when p_approve then 'financing.entry_approved' else 'financing.entry_rejected' end,
        'municipal_finance_entry',p_entry_id::text,
        jsonb_build_object('kind',v_entry.kind,'project_id',v_entry.project_id,
                           'amount_usd',v_entry.amount_usd,'document_reference',v_entry.document_reference),
        nullif(btrim(p_note),''));
end;
$$;

create or replace function public.admin_municipal_finance_overview(p_project_id uuid default null)
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
    v_projects jsonb;
    v_entries jsonb;
begin
    perform public.higo_assert_admin('view_analytics');

    with sums as (
        select project_id,
            sum(amount_usd) filter (where status='approved' and kind='capital_contribution') as capital_usd,
            sum(amount_usd) filter (where status='approved' and kind='launch_expense') as launch_usd,
            sum(amount_usd) filter (where status='approved' and kind='operating_expense') as operating_usd,
            sum(amount_usd) filter (where status='approved' and kind='central_cost_allocation') as central_usd,
            sum(amount_usd) filter (where status='approved' and kind='tax_payment') as taxes_usd,
            sum(amount_usd) filter (where status='approved' and kind='expense_refund') as refunds_usd,
            sum(amount_usd) filter (where status='approved' and kind='capital_recovered') as capital_recovered_usd,
            sum(amount_usd) filter (where status='approved' and kind='partner_return_paid') as return_paid_usd,
            count(*) filter (where status='pending') as pending_count
        from public.higo_municipal_finance_entries
        group by project_id
    )
    select coalesce(jsonb_agg(jsonb_build_object(
        'id',p.id,'municipality_id',p.municipality_id,
        'municipality',m.state||' · '||m.name,
        'name',p.name,'partner_label',p.partner_label,
        'contract_reference',p.contract_reference,'created_at',p.created_at,
        'capital_usd',coalesce(s.capital_usd,0),
        'launch_usd',coalesce(s.launch_usd,0),
        'operating_usd',coalesce(s.operating_usd,0),
        'central_usd',coalesce(s.central_usd,0),
        'taxes_usd',coalesce(s.taxes_usd,0),
        'refunds_usd',coalesce(s.refunds_usd,0),
        'capital_recovered_usd',coalesce(s.capital_recovered_usd,0),
        'return_paid_usd',coalesce(s.return_paid_usd,0),
        'principal_pending_usd',
             greatest(coalesce(s.capital_usd,0)-coalesce(s.capital_recovered_usd,0),0),
        'pending_count',coalesce(s.pending_count,0)
    ) order by m.state,m.name,p.created_at),'[]'::jsonb)
    into v_projects
    from public.higo_municipal_financing_projects p
    join public.higo_municipalities m on m.id=p.municipality_id
    left join sums s on s.project_id=p.id;

    select coalesce(jsonb_agg(to_jsonb(e) order by e.entered_at desc),'[]'::jsonb)
    into v_entries
    from (
        select id,project_id,kind,occurred_on,amount_original,currency,
               bcv_rate,fx_rate_date,fx_source,amount_usd,
               document_reference,description,status,entered_by,entered_at,
               reviewed_by,reviewed_at,review_note
        from public.higo_municipal_finance_entries
        where p_project_id is not null and project_id=p_project_id
        order by entered_at desc limit 250
    ) e;

    return jsonb_build_object(
        'projects',v_projects,
        'entries',v_entries,
        'generatedAt',now(),
        'notice','Movimientos documentales aprobados: NO representan saldo bancario, utilidad neta fiscal ni obligación de pago.'
    );
end;
$$;

revoke execute on function public.admin_open_municipal_financing_project(bigint,text,text,text)
from public,anon,authenticated;
revoke execute on function public.admin_attach_municipal_financing_contract(uuid,text)
from public,anon,authenticated;
revoke execute on function public.admin_register_municipal_finance_entry(uuid,text,date,numeric,text,text,text,numeric,date,text)
from public,anon,authenticated;
revoke execute on function public.admin_review_municipal_finance_entry(uuid,boolean,text)
from public,anon,authenticated;
revoke execute on function public.admin_municipal_finance_overview(uuid)
from public,anon,authenticated;

grant execute on function public.admin_open_municipal_financing_project(bigint,text,text,text)
to authenticated;
grant execute on function public.admin_attach_municipal_financing_contract(uuid,text)
to authenticated;
grant execute on function public.admin_register_municipal_finance_entry(uuid,text,date,numeric,text,text,text,numeric,date,text)
to authenticated;
grant execute on function public.admin_review_municipal_finance_entry(uuid,boolean,text)
to authenticated;
grant execute on function public.admin_municipal_finance_overview(uuid)
to authenticated;

commit;
