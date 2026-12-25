// A direct link must enter the HashRouter before passenger onboarding runs.
// Leave explicit routes and Supabase's authentication fragments untouched.
export function clubEntry({ hostname, pathname, hash, search }, enabled, preview) {
    if (!enabled || (hash && hash !== '#/')) return null;
    const clubHost = hostname === 'club.higoapp.com';
    if (!clubHost && !(preview && hostname.endsWith('.vercel.app'))) return null;
    const path = pathname.replace(/\/$/, '');
    if (path === '') return '/' + search + '#/club';
    if (path === '/aliados') return '/' + search + '#/club/aliados';
    return null;
}

// Redirect only to the two known club surfaces. Authentication is unchanged;
// the receiving RPC verifies role, account status, membership and venue.
export function clubLoginDestination(enabled, target) {
    if (!enabled) return null;
    if (target === 'beneficios') return '/club';
    if (target === 'aliados') return '/club/aliados';
    return null;
}
