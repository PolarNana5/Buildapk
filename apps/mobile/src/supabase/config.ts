/**
 * Supabase connection settings.
 *
 * The publishable (anon) key is public by design — it only grants access to
 * rows that row level security allows, and every table in this project is
 * scoped to `auth.uid()`. The service_role key must never be shipped in the
 * app; it belongs in edge functions only.
 *
 * Values can be overridden at build time with EXPO_PUBLIC_* environment
 * variables, which is how a separate staging project would be wired up.
 */

const FALLBACK_URL = 'https://jhpxpaqseiiadedkvyts.supabase.co';
const FALLBACK_KEY =
  'sb_publishable_PY_c5PaFHw4_hnWfT_jH0g_6SnpBi0u';

function readEnv(name: string, fallback: string): string {
  // `process.env.EXPO_PUBLIC_*` is inlined by Metro at build time. Reading it
  // through a dynamic key keeps the bundler from stripping the lookup.
  const value = (process.env as Record<string, string | undefined>)[name];
  return value && value.length > 0 ? value : fallback;
}

export const SUPABASE_URL = readEnv('EXPO_PUBLIC_SUPABASE_URL', FALLBACK_URL);
export const SUPABASE_PUBLISHABLE_KEY = readEnv(
  'EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY',
  FALLBACK_KEY,
);

/** Name of the private storage bucket that holds audio. */
export const ASSET_BUCKET = 'assets';

/** True when the app has usable credentials (always, given the fallbacks). */
export const hasSupabaseConfig = Boolean(SUPABASE_URL && SUPABASE_PUBLISHABLE_KEY);
