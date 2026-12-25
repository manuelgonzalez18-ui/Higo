import { supabase } from '../services/supabase';
import { isClubBrowserPortal } from './entry.mjs';

export async function inviteRequest(action, args = {}, admin = false) {
    const endpoint = isClubBrowserPortal(window.location)
        ? 'https://higoapp.com/api/club-invitations.php'
        : '/api/club-invitations.php';
    const headers = { 'Content-Type': 'application/json' };
    if (admin) {
        const {data: {session}} = await supabase.auth.getSession();
        if (!session?.access_token) throw new Error('Inicia sesión nuevamente.');
        headers.Authorization = 'Bearer ' + session.access_token;
    }
    const controller = new AbortController();
    // SMTP can take longer than a normal RPC; timeouts are clearly recoverable.
    const timer = setTimeout(() => controller.abort(), admin ? 65000 : 20000);
    try {
        const response = await fetch(endpoint, {
            method: 'POST', headers, body: JSON.stringify({action, ...args}),
            signal: controller.signal, cache: 'no-store', credentials: 'omit',
        });
        const result = await response.json();
        if (!response.ok || !result.ok) throw new Error(result.error || 'No se pudo completar la operación.');
        return result;
    } catch (error) {
        if (error.name === 'AbortError' || error instanceof SyntaxError) {
            throw new Error('No se pudo confirmar el resultado. Actualiza el estado antes de reintentar.');
        }
        throw error;
    } finally { clearTimeout(timer); }
}

export async function inviteAdmin(action, data) {
    const {data: result,error} = await supabase.rpc('higo_club_invite_admin',{p_action:action,p_data:data});
    if (error) throw new Error(error.message || 'No se pudo consultar la invitación.');
    return result;
}
