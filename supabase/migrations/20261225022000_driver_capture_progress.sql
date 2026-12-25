-- Driver capture v2: links remain email-only; service role alone can execute
-- applicant RPCs. Existing admin approval/conversion and legacy upload stay intact.

create or replace function public.higo_capture_issue_link(
    p_code text, p_email text, p_token_hash text, p_auto boolean
) returns jsonb language plpgsql security invoker set search_path = public, pg_temp as $$
declare
    a public.driver_applications%rowtype;
    old_status text;
begin
    if p_token_hash !~ '^[0-9a-f]{64}$' then return null; end if;
    select * into a from public.driver_applications
      where application_code = upper(trim(p_code)) and lower(email) = lower(trim(p_email))
      for update;
    if not found or not a.accept_terms or not a.accept_privacy then return null; end if;
    -- Automatic invitations are only for the launch area and no duplicate open/approved identity.
    -- Other municipalities and potential duplicates stay in the human review queue.
    if p_auto then
        if a.status <> 'received' or lower(trim(a.city)) not in ('higuerote','brion','brión','municipio brion','municipio brión') then return null; end if;
        if exists (select 1 from public.driver_applications b
          where b.id <> a.id and b.status not in ('rejected','delivery_failed')
            and (regexp_replace(upper(b.cedula),'[^A-Z0-9]','','g') = regexp_replace(upper(a.cedula),'[^A-Z0-9]','','g')
              or upper(b.license_plate) = upper(a.license_plate))) then return null; end if;
    elsif a.status not in ('documents_requested','correction_requested') then
        return null;
    end if;
    -- Prevent repeated mail, and never invalidate an upload currently being saved.
    if exists (select 1 from public.driver_application_upload_tokens t where t.application_id = a.id
       and (t.created_at > now() - interval '2 minutes' or
       (t.used_at is null and t.expires_at > now() and t.claimed_at > now() - interval '15 minutes'))) then return null; end if;
    if (select count(*) from public.driver_application_upload_tokens t where t.application_id = a.id
         and t.created_at > now() - interval '1 hour') >= 3 then return null; end if;
    old_status := a.status;
    update public.driver_application_upload_tokens set expires_at = now(), claim_id = null, claimed_at = null
      where application_id = a.id and used_at is null and expires_at > now();
    insert into public.driver_application_upload_tokens(application_id,token_hash,expires_at)
      values(a.id,p_token_hash,now()+interval '7 days');
    if p_auto then
      update public.driver_applications set status='documents_requested',status_reason=null,last_status_changed_at=now(),last_status_changed_by=null
        where id=a.id;
    end if;
    insert into public.driver_application_events(application_id,actor_type,event_type,from_status,to_status,metadata)
      values(a.id,'system',case when p_auto then 'capture_auto_invited' else 'capture_link_renewed' end,
        old_status,case when p_auto then 'documents_requested' else old_status end,jsonb_build_object('via','email'));
    return jsonb_build_object('email',a.email,'application_code',a.application_code);
end;
$$;

create or replace function public.higo_capture_progress(p_token_hash text)
returns jsonb language plpgsql stable security invoker set search_path=public,pg_temp as $$
declare
    t public.driver_application_upload_tokens%rowtype;
    a public.driver_applications%rowtype;
    docs jsonb;
begin
    select * into t from public.driver_application_upload_tokens where token_hash=p_token_hash and expires_at>now();
    if not found then return null; end if;
    select * into a from public.driver_applications where id=t.application_id;
    if not found then return null; end if;
    if t.used_at is not null then
      if a.status in ('documents_submitted','approved','converted') then
        return jsonb_build_object('application_id',a.application_code,'status',a.status,'closed',true,'documents','{}'::jsonb);
      end if;
      return null;
    end if;
    if a.status not in ('documents_requested','correction_requested') then return null; end if;
    select coalesce(jsonb_object_agg(document_type,jsonb_build_object('status',review_status,
      'notes',case when review_status='rejected' then left(coalesce(review_notes,''),500) else null end)),'{}'::jsonb)
    into docs from (select distinct on(document_type) document_type,review_status,review_notes
      from public.driver_application_documents where application_id=a.id order by document_type,created_at desc,id desc) latest;
    return jsonb_build_object('application_id',a.application_code,'status',a.status,'closed',false,'documents',docs,'expires_at',t.expires_at);
end;
$$;

create or replace function public.higo_capture_save_document(
    p_token_hash text,p_claim_id uuid,p_document_type text,p_file_name text,p_mime text,p_size bigint,p_storage_path text
) returns jsonb language plpgsql security invoker set search_path=public,pg_temp as $$
declare
    t public.driver_application_upload_tokens%rowtype;
    a public.driver_applications%rowtype;
    latest public.driver_application_documents%rowtype;
    doc_id uuid;
begin
    select * into t from public.driver_application_upload_tokens where token_hash=p_token_hash
      and claim_id=p_claim_id and used_at is null and expires_at>now() and claimed_at>now()-interval '15 minutes' for update;
    if not found then raise exception 'invalid_or_expired_upload_claim' using errcode='28000'; end if;
    select * into a from public.driver_applications where id=t.application_id for update;
    if not found or a.status not in ('documents_requested','correction_requested') then raise exception 'documents_not_expected'; end if;
    if p_document_type not in ('profile_photo','identity','driver_license','vehicle_registration','rcv','vehicle_photo','health_certificate','payment_details','other')
      or p_mime not in ('image/jpeg','image/png','image/webp','application/pdf')
      or (p_document_type in ('profile_photo','vehicle_photo') and p_mime='application/pdf')
      or p_size not between 1 and 8388608
      or p_storage_path !~ ('^'||a.application_code||'/'||p_document_type||'/[a-f0-9]{32}\.(jpg|png|webp|pdf)$')
      then raise exception 'invalid_document'; end if;
    select * into latest from public.driver_application_documents where application_id=a.id and document_type=p_document_type
      order by created_at desc,id desc limit 1;
    -- Never replace previously accepted or pending files. Only missing/rejected requirements.
    if found and latest.review_status in ('approved','pending') then
      update public.driver_application_upload_tokens set claim_id=null,claimed_at=null,last_used_at=now() where id=t.id;
      return jsonb_build_object('saved',false,'already_saved',true);
    end if;
    insert into public.driver_application_documents(application_id,document_type,file_name,mime_type,size_bytes,storage_path,created_at,updated_at)
      values(a.id,p_document_type,left(coalesce(nullif(p_file_name,''),'documento'),180),p_mime,p_size,p_storage_path,clock_timestamp(),clock_timestamp())
      returning id into doc_id;
    update public.driver_application_upload_tokens set claim_id=null,claimed_at=null,last_used_at=now() where id=t.id;
    insert into public.driver_application_events(application_id,actor_type,event_type,metadata)
      values(a.id,'applicant','capture_document_saved',jsonb_build_object('document_type',p_document_type,'document_id',doc_id));
    return jsonb_build_object('saved',true);
end;
$$;

create or replace function public.higo_capture_finish(p_token_hash text,p_claim_id uuid)
returns jsonb language plpgsql security invoker set search_path=public,pg_temp as $$
declare
    t public.driver_application_upload_tokens%rowtype;
    a public.driver_applications%rowtype;
    n integer;
    old_status text;
begin
    select * into t from public.driver_application_upload_tokens where token_hash=p_token_hash and claim_id=p_claim_id
      and used_at is null and expires_at>now() and claimed_at>now()-interval '15 minutes' for update;
    if not found then raise exception 'invalid_or_expired_upload_claim' using errcode='28000'; end if;
    select * into a from public.driver_applications where id=t.application_id for update;
    if not found or a.status not in ('documents_requested','correction_requested') then raise exception 'documents_not_expected'; end if;
    select count(*) into n from (select distinct on(document_type) document_type,review_status
      from public.driver_application_documents where application_id=a.id
      and document_type in ('profile_photo','identity','driver_license','vehicle_registration','rcv','vehicle_photo')
      order by document_type,created_at desc,id desc) latest where review_status in ('pending','approved');
    if n<>6 then
      update public.driver_application_upload_tokens set claim_id=null,claimed_at=null where id=t.id;
      return jsonb_build_object('completed',false,'missing_required',true);
    end if;
    old_status:=a.status;
    update public.driver_application_upload_tokens set used_at=now(),last_used_at=now(),claim_id=null,claimed_at=null where id=t.id;
    update public.driver_applications set status='documents_submitted',status_reason=null,last_status_changed_at=now(),last_status_changed_by=null where id=a.id;
    insert into public.driver_application_events(application_id,actor_type,event_type,from_status,to_status,metadata)
      values(a.id,'applicant','documents_submitted',old_status,'documents_submitted',jsonb_build_object('documents_count',n,'via','progressive'));
    return jsonb_build_object('completed',true,'application_code',a.application_code,'email',a.email);
end;
$$;

-- No secrets/document URLs/PII leave this aggregate. Reuse the existing admin permission.
create or replace function public.admin_driver_capture_funnel(p_from timestamptz default null)
returns table(source text,city text,applications bigint,started bigint,submitted bigint,approved bigint,converted bigint)
language plpgsql stable security definer set search_path=public,pg_temp as $$
begin
  perform public.higo_assert_admin('manage_drivers');
  return query select
    coalesce(nullif(a.source,''),'higodriver.com'),a.city,
    count(*),
    count(*) filter(where exists(select 1 from public.driver_application_documents d where d.application_id=a.id)),
    count(*) filter(where a.status in ('documents_submitted','approved','converted') or exists(
      select 1 from public.driver_application_events e where e.application_id=a.id and e.event_type='documents_submitted')),
    count(*) filter(where a.status in ('approved','converted')),
    count(*) filter(where a.status='converted')
  from public.driver_applications a where p_from is null or a.created_at >= p_from group by 1,2 order by count(*) desc,1,2;
end;
$$;

revoke all on function public.higo_capture_issue_link(text,text,text,boolean) from public,anon,authenticated;
revoke all on function public.higo_capture_progress(text) from public,anon,authenticated;
revoke all on function public.higo_capture_save_document(text,uuid,text,text,text,bigint,text) from public,anon,authenticated;
revoke all on function public.higo_capture_finish(text,uuid) from public,anon,authenticated;
grant execute on function public.higo_capture_issue_link(text,text,text,boolean),public.higo_capture_progress(text),
  public.higo_capture_save_document(text,uuid,text,text,text,bigint,text),public.higo_capture_finish(text,uuid) to service_role;
revoke all on function public.admin_driver_capture_funnel(timestamptz) from public,anon;
grant execute on function public.admin_driver_capture_funnel(timestamptz) to authenticated;
notify pgrst, 'reload schema';
