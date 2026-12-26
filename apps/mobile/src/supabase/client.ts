/**
 * Shared Supabase client.
 *
 * The session is persisted through AsyncStorage so a signed-in user stays
 * signed in across app restarts. On web this falls back to localStorage, which
 * is why the same module works in the Expo web preview.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';

import { SUPABASE_PUBLISHABLE_KEY, SUPABASE_URL } from './config';

/**
 * Minimal storage adapter.
 *
 * supabase-js calls getItem/setItem/removeItem; wrapping them keeps the
 * asynchronous API identical on native and web.
 */
const storageAdapter = {
  getItem: async (key: string): Promise<string | null> => {
    try {
      return await AsyncStorage.getItem(key);
    } catch {
      return null;
    }
  },
  setItem: async (key: string, value: string): Promise<void> => {
    try {
      await AsyncStorage.setItem(key, value);
    } catch {
      // A full or unavailable store should not crash the app; the session
      // simply will not survive a restart.
    }
  },
  removeItem: async (key: string): Promise<void> => {
    try {
      await AsyncStorage.removeItem(key);
    } catch {
      // ignore
    }
  },
};

let client: SupabaseClient | null = null;

/** Returns the process-wide client, creating it on first use. */
export function getSupabase(): SupabaseClient {
  if (!client) {
    client = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
      auth: {
        storage: storageAdapter,
        autoRefreshToken: true,
        persistSession: true,
        // Native apps handle the OAuth redirect themselves; the web preview
        // does not need URL detection either.
        detectSessionInUrl: false,
      },
      global: {
        headers: { 'x-application-name': 'kidz-studio' },
      },
    });
  }
  return client;
}

/** Resets the cached client. Only used by tests and sign-out. */
export function resetSupabaseClient(): void {
  client = null;
}
