// Only opt in on an explicitly configured environment. Never follow the
// legacy Supabase client fallback when testing the club on a staging build.
export const clubEnabled = import.meta.env.VITE_HIGO_CLUB_ENABLED === 'true'
    && Boolean(import.meta.env.VITE_SUPABASE_URL?.trim() && import.meta.env.VITE_SUPABASE_ANON_KEY?.trim());
