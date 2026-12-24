import { readWithDeadline, unwrapRead } from './readWithDeadline.mjs';

// The cached session identifies the account, but only the server's protected
// profile establishes its role. A failed read is never a passenger/guest role.
export async function readSessionProfile(client, { verified = false, fields = 'role', timeoutMs = 8000 } = {}) {
    const auth = await readWithDeadline(() => verified ? client.auth.getUser() : client.auth.getSession(), timeoutMs);
    if (auth?.error && auth.error.name !== 'AuthSessionMissingError') throw auth.error;
    const user = verified ? auth?.data?.user : auth?.data?.session?.user;
    if (!user) return { user: null, profile: null };
    const profile = unwrapRead(await readWithDeadline(signal => client
        .from('profiles')
        .select(fields)
        .eq('id', user.id)
        .single()
        .abortSignal(signal), timeoutMs));
    if (!profile?.role) throw new Error('PROFILE_ROLE_UNAVAILABLE');
    return { user, profile };
}

export function homeMode(identity, isDriverSite = false) {
    if (identity?.user && identity.profile?.role === 'driver') return 'driver';
    return isDriverSite ? 'driver-landing' : 'passenger';
}
