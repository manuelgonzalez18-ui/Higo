<?php
declare(strict_types=1);
require_once __DIR__.'/_driver_applications.php';
require_once __DIR__.'/_driver_capture.php';
require_once __DIR__.'/_cors.php';
require_once __DIR__.'/_ratelimit.php';
$cfg=da_config();
api_apply_cors($cfg,'POST, OPTIONS');
api_rate_limit('driver-capture-resend',6,'/tmp/higo_driver_capture_resend.log');
if (($_SERVER['REQUEST_METHOD']??'')!=='POST') da_send(405,['ok'=>false,'error'=>'method_not_allowed']);
if ((int)($_SERVER['CONTENT_LENGTH']??0)>4096) da_send(413,['ok'=>false,'error'=>'request_too_large']);
$input=da_json_input();
$code=strtoupper(trim((string)($input['application_id']??'')));
$email=strtolower(trim((string)($input['email']??'')));
if (preg_match('/^HD-\d{8}-[A-F0-9]{8}$/D',$code) && strlen($email)<=160 && filter_var($email,FILTER_VALIDATE_EMAIL)) {
    // No disclosure whether account exists, status, or mail delivery. Mail only goes to stored address.
    if (!dc_issue_email($cfg,$code,$email,false)) dc_issue_email($cfg,$code,$email,true);
}
da_send(200,['ok'=>true,'message'=>'Si la solicitud permite cargar recaudos, recibirás un enlace en el correo registrado. Revisa también correo no deseado.']);
