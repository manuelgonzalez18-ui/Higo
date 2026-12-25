<?php
declare(strict_types=1);
require_once __DIR__.'/_driver_applications.php';
require_once __DIR__.'/_driver_capture.php';
require_once __DIR__.'/_cors.php';
require_once __DIR__.'/_ratelimit.php';
$cfg=da_config();
api_apply_cors($cfg,'POST, OPTIONS');
api_rate_limit('driver-capture-progress',40,'/tmp/higo_driver_capture_progress.log');
if (($_SERVER['REQUEST_METHOD']??'')!=='POST') da_send(405,['ok'=>false,'error'=>'method_not_allowed']);
if ((int)($_SERVER['CONTENT_LENGTH']??0)>12000000) da_send(413,['ok'=>false,'error'=>'request_too_large']);
$raw=file_get_contents('php://input',false,null,0,12000001);
if (!is_string($raw) || strlen($raw)>12000000) da_send(413,['ok'=>false,'error'=>'request_too_large']);
$input=json_decode($raw,true);
if (!is_array($input)) da_send(400,['ok'=>false,'error'=>'invalid_json']);
$mode=(string)($input['mode']??'status');
$token=(string)($input['token']??'');
if (!preg_match('/^[A-Za-z0-9_-]{40,64}$/D',$token)) da_send(401,['ok'=>false,'error'=>'invalid_or_expired_token']);
if (!in_array($mode,['status','save','finish'],true)) da_send(422,['ok'=>false,'error'=>'invalid_action']);
$hash=hash('sha256',$token);
if ($mode==='status') {
    [$status,$result]=dc_rpc($cfg,'higo_capture_progress',['p_token_hash'=>$hash]);
    if ($status<200 || $status>=300) da_send(503,['ok'=>false,'error'=>'upstream_unavailable']);
    if (!is_array($result) || empty($result['application_id'])) da_send(401,['ok'=>false,'error'=>'invalid_or_expired_token']);
    da_send(200,['ok'=>true]+$result);
}
// Reject malformed files and consent before obtaining an exclusive claim.
$kind=''; $binary=''; $mime=''; $extension=''; $name=''; $size=0;
if (($input['confirm_accuracy']??false)!==true) da_send(422,['ok'=>false,'error'=>'confirmation_required']);
if ($mode==='save') {
    $types=['profile_photo','identity','driver_license','vehicle_registration','rcv','vehicle_photo','health_certificate','payment_details','other'];
    $kind=(string)($input['document_type']??'');
    if (!in_array($kind,$types,true)) da_send(422,['ok'=>false,'error'=>'invalid_document']);
    $file=$input['file']??null;
    if (!is_array($file) || !is_string($file['data_base64']??null)) da_send(422,['ok'=>false,'error'=>'invalid_document']);
    $binary=base64_decode($file['data_base64'],true);
    $size=is_string($binary)?strlen($binary):0;
    if ($size<1 || $size>8388608 || (int)($file['size']??0)!==$size) da_send(422,['ok'=>false,'error'=>'invalid_file_size']);
    $mime=(string)(new finfo(FILEINFO_MIME_TYPE))->buffer($binary);
    $mimes=['image/jpeg'=>'jpg','image/png'=>'png','image/webp'=>'webp','application/pdf'=>'pdf'];
    if (!isset($mimes[$mime]) || ($mime==='application/pdf' && in_array($kind,['profile_photo','vehicle_photo'],true)))
        da_send(422,['ok'=>false,'error'=>'invalid_file_type']);
    // Reject mislabeled or corrupt images. No user-controlled path.
    if (str_starts_with($mime,'image/') && @getimagesizefromstring($binary)===false)
        da_send(422,['ok'=>false,'error'=>'invalid_file_type']);
    $extension=$mimes[$mime];
    $name=substr(preg_replace('/[^a-zA-Z0-9._-]/','_',basename((string)($file['name']??'documento'))) ?: 'documento',0,180);
}
[$claimStatus,$app]=dc_rpc($cfg,'higo_claim_driver_application_upload_token',['p_token_hash'=>$hash]);
if ($claimStatus<200 || $claimStatus>=300) da_send(503,['ok'=>false,'error'=>'upstream_unavailable']);
if (!is_array($app) || empty($app['upload_claim_id'])) da_send(409,['ok'=>false,'error'=>'link_busy_or_expired']);
$claim=(string)$app['upload_claim_id'];
$code=(string)($app['application_code']??'');
if (!preg_match('/^HD-\d{8}-[A-F0-9]{8}$/D',$code)) {
    dc_release($cfg,$hash,$claim); da_send(503,['ok'=>false,'error'=>'upstream_unavailable']);
}
if ($mode==='finish') {
    try {
        [$status,$result]=dc_rpc($cfg,'higo_capture_finish',['p_token_hash'=>$hash,'p_claim_id'=>$claim]);
        if ($status<200 || $status>=300 || !is_array($result)) throw new RuntimeException('finalize_failed');
        if (!($result['completed']??false)) da_send(422,['ok'=>false,'error'=>'missing_required_document']);
        // A mail failure never undoes final submission.
        $sent=false;
        try { $sent=da_send_email((string)$result['email'],'Documentos recibidos Higo Driver - '.$code,
            da_email_shell('Documentos recibidos','<p>Recibimos tus recaudos. El equipo autorizado los revisará antes de aprobar tu solicitud.</p>')); }
        catch (Throwable $e) { error_log('[driver-capture] Confirmation delivery failed'); }
        da_send(200,['ok'=>true,'application_id'=>$code,'status'=>'documents_submitted','closed'=>true,'confirmation_email_sent'=>$sent]);
    } catch (Throwable $e) {
        dc_release($cfg,$hash,$claim); da_send(503,['ok'=>false,'error'=>'upstream_unavailable']);
    }
}
$path=$code.'/'.$kind.'/'.bin2hex(random_bytes(16)).'.'.$extension;
try {
    [$storageStatus,$body]=bl_http_post($cfg['_supabase_url'].'/storage/v1/object/driver-applications/'.$path,$binary,
       ['apikey: '.$cfg['_supabase_service'],'Authorization: Bearer '.$cfg['_supabase_service'],
        'Content-Type: '.$mime,'x-upsert: false'],45);
    if ($storageStatus<200 || $storageStatus>=300) throw new RuntimeException('storage_failed');
    [$saveStatus,$result]=dc_rpc($cfg,'higo_capture_save_document',[
        'p_token_hash'=>$hash,'p_claim_id'=>$claim,'p_document_type'=>$kind,'p_file_name'=>$name,
        'p_mime'=>$mime,'p_size'=>$size,'p_storage_path'=>$path
    ]);
    if ($saveStatus<200 || $saveStatus>=300 || !is_array($result)) {
        // A timeout is ambiguous; do NOT delete storage that could already have committed metadata.
        // Retry status first. Unlinked objects can be reconciled by an authorized operator.
        throw new RuntimeException('metadata_not_confirmed');
    }
    if ($result['already_saved']??false) dc_remove_object($cfg,$path);
    if (!($result['saved']??false) && !($result['already_saved']??false)) throw new RuntimeException('metadata_not_confirmed');
    da_send(200,['ok'=>true,'document_type'=>$kind,'saved'=>true]);
} catch (Throwable $e) {
    error_log('[driver-capture] Individual upload not confirmed');
    dc_release($cfg,$hash,$claim);
    da_send(503,['ok'=>false,'error'=>'upload_not_confirmed']);
}
