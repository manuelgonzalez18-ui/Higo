// A direct link must enter the HashRouter before passenger onboarding runs.
// Leave explicit routes and Supabase's authentication fragments untouched.
export function clubEntry({ hostname, pathname, hash, search }, enabled, preview) {
    if (!enabled || (hash && hash !== '#/')) return null;
    if (isClubBrowserPortal({ hostname, pathname })) return '/club/' + search + '#/club';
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

// Explicit Club navigation wins over global active-trip recovery. Match the
// route boundary, not unrelated names such as /clubhouse.
export function isClubRouteHash(hash) {
    const path = (hash || '').split('?')[0];
    return path === '#/club' || path.startsWith('#/club/');
}

// Only this path on the existing corporate driver website serves a browser-only
// portal. Android's installed App Links match higoapp.com, not higodriver.com.
export function isClubBrowserPortal({ hostname, pathname }) {
    return (hostname === 'higodriver.com' || hostname === 'www.higodriver.com')
        && (pathname === '/club' || pathname === '/club/');
}

export function clubAuthHash(hash) {
    const path = (hash || '').split('?')[0];
    return (path === '#/club/aliados' || path === '#/club/invitacion' || path === '#/club/bienvenida') ? '#/auth?club=aliados' : '#/auth?club=beneficios';
}

