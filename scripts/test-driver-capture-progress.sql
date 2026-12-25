begin;
do $$
declare
  app uuid; outside_app uuid; code text := 'HD-20991231-'||upper(substr(md5(gen_random_uuid()::text),1,8));
  other_code text := 'HD-20991231-'||upper(substr(md5(gen_random_uuid()::text),1,8));
  h text := md5(gen_random_uuid()::text)||md5(gen_random_uuid()::text);
  h2 text := md5(gen_random_uuid()::text)||md5(gen_random_uuid()::text);
  claim jsonb; result jsonb; doc text; suffix text; docid uuid; count_docs int;
begin
  if has_function_privilege('anon','public.higo_capture_progress(text)','execute') or
     has_function_privilege('authenticated','public.higo_capture_issue_link(text,text,text,boolean)','execute') or
     has_function_privilege('anon','public.higo_capture_save_document(text,uuid,text,text,text,bigint,text)','execute') or
     not has_function_privilege('service_role','public.higo_capture_finish(text,uuid)','execute') then
     raise exception 'capture permissions are wrong';
  end if;
  insert into public.driver_applications(application_code,idempotency_hash,full_name,cedula,phone,phone_digits,email,email_hash,
      city,vehicle_type,vehicle_brand,vehicle_model,vehicle_color,license_plate,license_plate_hash,terms_version,privacy_version,accept_terms,accept_privacy,source,status)
    values(code,md5(code)||md5(code),'QA Captura Ficticia','V-9999912345','04129999999','04129999999','capture-qa@example.invalid',
      md5(code)||md5(code),'Higuerote','carro','QA','QA','blanco','QA99ABC',md5(code)||md5(code),'2026-05-19','2026-05-19',true,true,'higodriver.com:qa','received') returning id into app;
  insert into public.driver_applications(application_code,idempotency_hash,full_name,cedula,phone,phone_digits,email,email_hash,
      city,vehicle_type,vehicle_brand,vehicle_model,vehicle_color,license_plate,license_plate_hash,terms_version,privacy_version,accept_terms,accept_privacy,source,status)
    values(other_code,md5(other_code)||md5(other_code),'QA Otra Zona','V-9999912346','04129999998','04129999998','capture-outside@example.invalid',
      md5(other_code)||md5(other_code),'Caracas','moto','QA','QA','blanco','QA99ABD',md5(other_code)||md5(other_code),'2026-05-19','2026-05-19',true,true,'higodriver.com:qa','received') returning id into outside_app;
  if public.higo_capture_issue_link(other_code,'capture-outside@example.invalid',h2,true) is not null then raise exception 'out of zone auto invited';end if;
  if public.higo_capture_issue_link(code,'wrong@example.invalid',h,true) is not null then raise exception 'wrong email accepted';end if;
  result:=public.higo_capture_issue_link(code,'capture-qa@example.invalid',h,true);
  if result is null then raise exception 'valid pilot invitation failed';end if;
  if public.higo_capture_issue_link(code,'capture-qa@example.invalid',h2,false) is not null then raise exception 'resend cooldown failed';end if;
  if public.higo_capture_progress(h2) is not null then raise exception 'unknown token access';end if;
  claim:=public.higo_claim_driver_application_upload_token(h);
  result:=public.higo_capture_finish(h,(claim->>'upload_claim_id')::uuid);
  if (result->>'completed')::boolean is not false then raise exception 'incomplete dossier finalized';end if;
  foreach doc in array array['profile_photo','identity','driver_license','vehicle_registration','rcv','vehicle_photo'] loop
    claim:=public.higo_claim_driver_application_upload_token(h);
    if claim is null then raise exception 'claim not released';end if;
    suffix:=md5(gen_random_uuid()::text);
    result:=public.higo_capture_save_document(h,(claim->>'upload_claim_id')::uuid,doc,'synthetic.jpg','image/jpeg',10,code||'/'||doc||'/'||suffix||'.jpg');
    if (result->>'saved')::boolean is not true then raise exception 'individual document not saved';end if;
  end loop;
  select count(*) into count_docs from public.driver_application_documents where application_id=app;
  if count_docs<>6 then raise exception 'incorrect document count';end if;
  claim:=public.higo_claim_driver_application_upload_token(h);
  result:=public.higo_capture_save_document(h,(claim->>'upload_claim_id')::uuid,'identity','synthetic.jpg','image/jpeg',10,code||'/identity/'||md5(gen_random_uuid()::text)||'.jpg');
  if (result->>'already_saved')::boolean is not true then raise exception 'duplicate not rejected';end if;
  -- Simulate reviewer rejecting exactly one file. All other documents must remain intact.
  update public.driver_application_documents set review_status='rejected',review_notes='QA file only' where application_id=app and document_type='identity';
  select id into docid from public.driver_application_documents where application_id=app and document_type='profile_photo';
  update public.driver_application_documents set review_status='approved' where id=docid;
  claim:=public.higo_claim_driver_application_upload_token(h);
  result:=public.higo_capture_finish(h,(claim->>'upload_claim_id')::uuid);
  if (result->>'completed')::boolean is not false then raise exception 'rejected file finalized';end if;
  claim:=public.higo_claim_driver_application_upload_token(h);
  result:=public.higo_capture_save_document(h,(claim->>'upload_claim_id')::uuid,'identity','synthetic-new.jpg','image/jpeg',10,code||'/identity/'||md5(gen_random_uuid()::text)||'.jpg');
  if (result->>'saved')::boolean is not true then raise exception 'correction failed';end if;
  result:=public.higo_capture_progress(h);
  if result->'documents'->'profile_photo'->>'status'<>'approved' then raise exception 'approved document lost';end if;
  claim:=public.higo_claim_driver_application_upload_token(h);
  result:=public.higo_capture_finish(h,(claim->>'upload_claim_id')::uuid);
  if (result->>'completed')::boolean is not true then raise exception 'complete dossier rejected';end if;
  if (select status from public.driver_applications where id=app)<>'documents_submitted' then raise exception 'status not documents submitted';end if;
  if public.higo_claim_driver_application_upload_token(h) is not null then raise exception 'consumed token reused';end if;
  if not (public.higo_capture_progress(h)->>'closed')::boolean then raise exception 'closed state not recoverable';end if;
end $$;
select 'PASS: contact, area, cooldown, permissions, partial, correction, finalization and consumed link; rollback' as result;
rollback;