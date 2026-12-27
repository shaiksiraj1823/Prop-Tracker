// =============================================================================
// PropTrack Configuration
// Paste your FREE Supabase project URL and Publishable/Anon Key below to enable
// real cloud login, PostgreSQL database sync, and private chart screenshot storage.
//
// Leave these empty to run in Local Preview mode (stores data in this browser).
// =============================================================================
export const SUPABASE_URL = 'https://joticueuxiotluwasljy.supabase.co';
export const SUPABASE_ANON_KEY = 'sb_publishable_pymmKL7lgWnZ9QZ5vZHjNg_RMQvsfLf';

// Do NOT put SUPABASE_SERVICE_ROLE_KEY in frontend code!
// Only put SUPABASE_SERVICE_ROLE_KEY inside GitHub Actions Secrets for scripts/fetch-calendar.mjs.
export const isSupabaseConfigured = () =>
  Boolean(SUPABASE_URL && SUPABASE_ANON_KEY && SUPABASE_URL.startsWith('https://'));
