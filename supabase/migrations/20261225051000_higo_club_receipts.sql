-- Cierre de caja: lectura de comprobantes confirmados, sin mutar canjes.
-- Mantiene el historial accesible cuando la respuesta posterior al cobro se pierde.
begin;

create or replace function higo_club.receipts(p_venue uuid default null, p_reference uuid default null)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  actor uuid:=auth.uid();
  actor_role text;
  admin_access boolean;
  t timestamptz:=statement_timestamp();
  records jsonb;
begin
  if actor is null or coalesce(auth.jwt()->>'is_anonymous','false')='true' then
    raise exception 'club_access_denied' using errcode='42501';
  end if;
  select p.role into actor_role
  from public.profiles p join auth.users au on au.id=p.id
  where p.id=actor and p.suspended_at is null and p.archived_at is null
    and au.deleted_at is null and au.is_anonymous is not true
    and (au.banned_until is null or au.banned_until<=t);
  if not found then
    raise exception 'club_access_denied' using errcode='42501';
  end if;
  admin_access:=actor_role='admin';
  if admin_access then
    perform public.higo_assert_admin('manage_promos',true);
    -- The admin already has a recent feed. Older receipts require an exact reference.
    if p_reference is null then raise exception 'Indica la referencia exacta del canje.'; end if;
  else
    if actor_role is null or actor_role not in ('merchant','passenger') or p_venue is null or not exists(
        select 1 from higo_club.operators op join auth.users au on au.id=op.user_id
        where op.venue_id=p_venue and op.user_id=actor and au.email_confirmed_at is not null
      ) then
      raise exception 'club_operator_required' using errcode='42501';
    end if;
  end if;

  select coalesce(jsonb_agg(
    case when admin_access then to_jsonb(r) else to_jsonb(r)-'subsidy' end
    order by r.redeemed_at desc,r.id
  ),'[]'::jsonb) into records from (
    select x.id,true as confirmed,x.redeemed_at,x.vehicle,x.price,x.saving,x.subsidy,
      o.title,o.kind,z.shop,m.name as municipality
    from higo_club.claims x
    join higo_club.offers o on o.id=x.offer_id
    join higo_club.venues z on z.id=o.venue_id
    join public.higo_municipalities m on m.id=z.municipality_id
    where x.redeemed_at is not null
      and (p_venue is null or z.id=p_venue)
      and (p_reference is null or x.id=p_reference)
    order by x.redeemed_at desc,x.id
    limit 30
  ) r;
  return jsonb_build_object('receipts',records);
end;
$$;

-- Keep the SECURITY DEFINER function in the private schema, and expose an
-- authenticated-only invoker wrapper. No new table grants, no driver IDs or PINs.
create or replace function public.higo_club_receipts(p_venue uuid default null,p_reference uuid default null)
returns jsonb language sql stable security invoker set search_path='' as $$
  select higo_club.receipts(p_venue,p_reference);
$$;
revoke all on function higo_club.receipts(uuid,uuid) from public,anon,authenticated;
revoke all on function public.higo_club_receipts(uuid,uuid) from public,anon,authenticated;
grant execute on function higo_club.receipts(uuid,uuid) to authenticated;
grant execute on function public.higo_club_receipts(uuid,uuid) to authenticated;
notify pgrst, 'reload schema';
commit;
