<?php
declare(strict_types=1);
// Server-side helper; never return the bearer token or email to an unverified client.
if (basename((string) ($_SERVER['SCRIPT_FILENAME'] ?? '')) === basename(__FILE__)) {
    http_response_code(403); exit('forbidden');
}
function dc_rpc(array $cfg, string $name, array $params): array {
    [$status, $body] = bl_http_post($cfg['_supabase_url'] . '/rest/v1/rpc/' . $name,
        (string) json_encode($params, JSON_UNESCAPED_UNICODE), da_service_headers($cfg));
    return [$status, json_decode($body, true)];
}
function dc_issue_email(array $cfg, string $code, string $email, bool $auto): bool {
    try {
        $raw = rtrim(strtr(base64_encode(random_bytes(32)), '+/', '-_'), '=');
        [$status, $issued] = dc_rpc($cfg, 'higo_capture_issue_link', [
            'p_code' => $code, 'p_email' => $email, 'p_token_hash' => hash('sha256', $raw), 'p_auto' => $auto
        ]);
        if ($status < 200 || $status >= 300 || !is_array($issued) || empty($issued['email'])) return false;
        // Token in fragment avoids server and referrer logs. Legacy query links continue to work.
        $url = 'https://higodriver.com/documents/#token=' . rawurlencode($raw);
        $safeCode = htmlspecialchars((string) $issued['application_code'], ENT_QUOTES, 'UTF-8');
        $subject = 'Continúa tu solicitud Higo Driver - ' . $safeCode;
        $html = da_email_shell('Continúa tu solicitud Higo Driver',
            '<p>Tu solicitud <strong>' . $safeCode . '</strong> está habilitada para cargar recaudos.</p>'
            . '<p>Abre tu enlace privado, válido durante 7 días. Puedes cargar un documento a la vez y regresar cuando quieras.</p>'
            . '<p><a style="display:inline-block;padding:14px;background:#315ef4;color:white;border-radius:10px" href="'
            . htmlspecialchars($url, ENT_QUOTES, 'UTF-8') . '">Continuar mi solicitud</a></p>'
            . '<p>No compartas el enlace ni envíes tus documentos por WhatsApp. Higo revisará los recaudos antes de aprobar tu cuenta.</p>');
        return da_send_email((string) $issued['email'], $subject, $html);
    } catch (Throwable $e) {
        error_log('[driver-capture] Link delivery failed'); return false;
    }
}
function dc_release(array $cfg,string $hash,string $claim): void {
    try { dc_rpc($cfg,'higo_release_driver_application_upload_token',['p_token_hash'=>$hash,'p_claim_id'=>$claim]); }
    catch (Throwable $e) { error_log('[driver-capture] Claim release failed'); }
}
function dc_remove_object(array $cfg,string $path): void {
    // Only call after a definitive no-insert response. Never delete a successfully linked object.
    $ch = curl_init($cfg['_supabase_url'].'/storage/v1/object/driver-applications/'.$path);
    curl_setopt_array($ch,[CURLOPT_CUSTOMREQUEST=>'DELETE',CURLOPT_RETURNTRANSFER=>true,
        CURLOPT_TIMEOUT=>15,CURLOPT_SSL_VERIFYPEER=>true,CURLOPT_SSL_VERIFYHOST=>2,
        CURLOPT_HTTPHEADER=>['apikey: '.$cfg['_supabase_service'],'Authorization: Bearer '.$cfg['_supabase_service']]]);
    curl_exec($ch); curl_close($ch);
}
