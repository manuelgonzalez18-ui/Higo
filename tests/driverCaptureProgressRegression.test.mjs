import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const read = path => readFileSync(new URL('../'+path,import.meta.url),'utf8');
test('new applicant RPCs grant execute only to service role and preserve admin approval',()=>{
 const sql=read('supabase/migrations/20261225022000_driver_capture_progress.sql');
 for(const fn of ['higo_capture_issue_link','higo_capture_progress','higo_capture_save_document','higo_capture_finish']){
  assert.match(sql,new RegExp('revoke all on function public\\.'+fn+'\\([^\\n]+from public,anon,authenticated'));
 }
 assert.match(sql,/if n<>6 then/);
 assert.match(sql,/review_status in \('pending','approved'\)/);
 assert.match(sql,/status='documents_submitted'/);
 assert.doesNotMatch(sql,/set status='approved'|set status='converted'/);
 assert.match(sql,/perform public\.higo_assert_admin\('manage_drivers'\)/);
});
test('upload uses exclusive token claim, server MIME validation, and explicit finalization',()=>{
 const php=read('public/api/driver-application-progress.php');
 assert.match(php,/higo_claim_driver_application_upload_token/);
 assert.match(php,/higo_capture_save_document/);
 assert.match(php,/higo_capture_finish/);
 assert.match(php,/FILEINFO_MIME_TYPE/);
 assert.match(php,/confirm_accuracy/);
 assert.match(php,/12000001/);
 assert.match(php,/if \(\$result\['already_saved'\]\?\?false\) dc_remove_object/);
});
test('invitation gated to persisted consent, area, duplicates and recovery throttling',()=>{
 const sql=read('supabase/migrations/20261225022000_driver_capture_progress.sql');
 const php=read('public/api/driver-applications-ingest.php');
 assert.match(sql,/a\.status <> 'received'/);
 assert.match(sql,/a\.accept_terms or not a\.accept_privacy/);
 assert.match(sql,/b\.id <> a\.id/);
 assert.match(sql,/interval '2 minutes'/);
 assert.match(sql,/interval '1 hour'/);
 assert.match(php,/auto_invite/);
 assert.match(php,/application_identity_conflict/);
 assert.match(read('public/api/_driver_capture.php'),/documents\/#token=/);
});
test('admin shows aggregate date range and requires six approved documents',()=>{
 const admin=read('src/pages/AdminDriverApplicationsPage.jsx');
 assert.match(admin,/admin_driver_capture_funnel/);
 assert.match(admin,/p_from: fromDate/);
 assert.match(admin,/!allRequiredApproved/);
 assert.match(admin,/detail\.accept_contact/);
 assert.match(admin,/Cuentas creadas/);
});
