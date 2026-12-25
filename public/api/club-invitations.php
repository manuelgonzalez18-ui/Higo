<?php
declare(strict_types=1);
require_once __DIR__ . '/_driver_applications.php';
require_once __DIR__ . '/_cors.php';
require_once __DIR__ . '/_ratelimit.php';
// The request may contain a new password or an invitation secret. Never emit
// stack traces, HTTP bodies, tokens, or request arguments into web output/logs.
ini_set('display_errors', '0');
set_exception_handler(static function (Throwable $e): void {
    error_log('[club-invitations] request failed');
    da_send(503,['ok'=>false,'error'=>'No se pudo confirmar la operación. Consulta el estado antes de reintentar.']);
});

$cfg = da_config();
api_apply_cors($cfg, 'POST, OPTIONS');
if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST') da_send(405, ['ok'=>false,'error'=>'method_not_allowed']);
if ((int)($_SERVER['CONTENT_LENGTH'] ?? 0) > 8192) da_send(413, ['ok'=>false,'error'=>'request_too_large']);
api_rate_limit('club-invitations', 30);
$input = da_json_input();
$action = (string)($input['action'] ?? '');
function ci_rpc(array $cfg, string $rpc, array $args, array $headers): array {
    [$status, $body] = bl_http_post($cfg['_supabase_url'] . '/rest/v1/rpc/' . $rpc,
        (string)json_encode($args, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE), $headers);
    $data = json_decode($body, true);
    if ($status < 200 || $status >= 300 || !is_array($data)) {
        // Only expected operational errors are returned; never log bodies or secrets.
        $safe = ['Invitación no disponible','Invitación vencida, utilizada o cancelada','Sede inexistente',
            'Datos de invitación inválidos','La cuenta ya tiene acceso','Espera antes de volver a enviar',
            'Usa una cuenta separada, habilitada y sin perfil de conductor o administrador','Indica un motivo válido'];
        $msg = (string)($data['message'] ?? '');
        da_send($status === 401 || $status === 403 ? 403 : 422,
            ['ok'=>false,'error'=>in_array($msg,$safe,true) ? $msg : 'No se pudo completar la operación. Revisa los permisos o intenta nuevamente.']);
    }
    return $data;
}
function ci_service(array $cfg, string $action, array $data): array {
    return ci_rpc($cfg,'higo_club_invite_service',['p_action'=>$action,'p_data'=>$data],da_service_headers($cfg));
}
function ci_escape(string $s): string { return htmlspecialchars($s, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8'); }

if ($action === 'send') {
    [$actor,$jwt] = da_require_admin($cfg,'manage_promos',true);
    api_rate_limit('club-invitations-admin-'.$actor, 10);
    $venue = (string)($input['venue'] ?? '');
    $reason = trim((string)($input['reason'] ?? ''));
    $id = (string)($input['id'] ?? '');
    $email = strtolower(trim((string)($input['email'] ?? '')));
    $name = trim((string)($input['name'] ?? ''));
    $uuid = '/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iD';
    if (!preg_match($uuid,$venue) || ($id !== '' && !preg_match($uuid,$id))
        || strlen($reason)<3 || strlen($reason)>200 || ($id === '' && (strlen($email)>160 ||
          !filter_var($email,FILTER_VALIDATE_EMAIL) || strlen($name)<2 || strlen($name)>100))) {
        da_send(400,['ok'=>false,'error'=>'Datos de invitación inválidos']);
    }
    // Same database guard as the Club admin page, including AAL2.
    ci_rpc($cfg,'higo_club_invite_admin',['p_action'=>'authorize','p_data'=>['venue'=>$venue,'reason'=>$reason]],
        ['apikey: '.$cfg['_supabase_anon'],'Authorization: Bearer '.$jwt,'Content-Type: application/json','Accept: application/json']);
    $token = bin2hex(random_bytes(32));
    $hash = hash('sha256',$token);
    $args = ['actor'=>$actor,'venue'=>$venue,'reason'=>$reason,'hash'=>$hash];
    if ($id !== '') $args['id']=$id;
    else { $args['name']=$name; $args['email']=$email; }
    $invite = ci_service($cfg,'issue',$args);
    $link = 'https://higodriver.com/club/#/club/invitacion?token='.$token;
    $body = da_email_shell('Bienvenido a Higo Club',
        '<p>Hola '.ci_escape((string)$invite['name']).',</p><p>Higo ha autorizado tu incorporación como operador de <strong>'.
        ci_escape((string)$invite['shop']).'</strong> ('.ci_escape((string)$invite['address']).').</p>'.
        '<p>Activa tu acceso personal y crea tu contraseña o utiliza tu cuenta Higo existente. Podrás validar los beneficios de los conductores y consultar el historial de tu sede.</p>'.
        '<p><a style="display:inline-block;background:#155dfb;color:white;border-radius:10px;padding:14px 20px;text-decoration:none" href="'.ci_escape($link).'">Activar mi acceso</a></p>'.
        '<p>El enlace vence en 72 horas y es personal. Si no esperabas esta invitación, ignora este correo.</p>'.
        '<p>Si el botón no funciona, copia el enlace completo: '.ci_escape($link).'</p>');
    $sent = false;
    try { $sent = da_send_email((string)$invite['email'],'Bienvenido a Higo Club · Activa tu acceso',$body); }
    catch (Throwable $e) { error_log('[club-invitations] SMTP delivery failed'); }
    ci_service($cfg,'delivery',['id'=>$invite['id'],'hash'=>$hash,'sent'=>$sent]);
    da_send(200,['ok'=>true,'email_sent'=>$sent,'id'=>$invite['id']]);
}

if (!in_array($action,['inspect','create'],true)) da_send(400,['ok'=>false,'error'=>'Acción no disponible']);
$token = (string)($input['token'] ?? '');
if (!preg_match('/^[a-f0-9]{64}$/D',$token)) da_send(400,['ok'=>false,'error'=>'Invitación no disponible']);
$hash = hash('sha256',$token);
$info = ci_service($cfg,'inspect',['hash'=>$hash]);
if ($action === 'inspect') da_send(200,['ok'=>true,'invitation'=>$info]);
// The invite proves possession of the intended email address. No caller-supplied
// email, role, profile ID, or entitlement is accepted. Existing users must log
// in with their own password; this endpoint never resets or overwrites one.
if ($info['existing'] ?? false) da_send(409,['ok'=>false,'error'=>'La cuenta ya existe. Inicia sesión con tu contraseña.']);
$password = (string)($input['password'] ?? '');
if (strlen($password)<10 || strlen($password)>72) da_send(400,['ok'=>false,'error'=>'La clave debe tener entre 10 y 72 caracteres.']);
[$status,$body] = bl_http_post($cfg['_supabase_url'].'/auth/v1/admin/users',
    (string)json_encode(['email'=>$info['email'],'password'=>$password,'email_confirm'=>true,
        'app_metadata'=>['higo_club_enrollment'=>true],
        'user_metadata'=>['full_name'=>$info['name']]],JSON_UNESCAPED_SLASHES|JSON_UNESCAPED_UNICODE),da_service_headers($cfg));
unset($password,$input);
$created = json_decode($body,true);
unset($body);
if ($status<200 || $status>=300 || !is_array($created) || empty($created['id'])) {
    // An uncertain response may have created an identity. Inspect again before retry.
    da_send(409,['ok'=>false,'error'=>'No se pudo confirmar la creación. Consulta de nuevo la invitación; si la cuenta existe, inicia sesión.']);
}
// The authenticated acceptance RPC creates the merchant profile atomically with
// the venue binding. An interrupted enrollment can resume without a duplicate account.
da_send(200,['ok'=>true]);
