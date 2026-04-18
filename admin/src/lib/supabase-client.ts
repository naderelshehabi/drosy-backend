import { createClient, type SupabaseClient } from '@supabase/supabase-js';

let browserClient: SupabaseClient | null | undefined;

function readPublicEnv(key: string): string | undefined {
  return (import.meta.env as Record<string, string | undefined>)[key];
}

export function getSupabaseClient(): SupabaseClient | null {
  if (browserClient !== undefined) {
    return browserClient;
  }

  const url = readPublicEnv('PUBLIC_SUPABASE_URL');
  const publishableKey = readPublicEnv('PUBLIC_SUPABASE_PUBLISHABLE_KEY');

  if (!url || !publishableKey) {
    browserClient = null;
    return browserClient;
  }

  browserClient = createClient(url, publishableKey, {
    auth: {
      autoRefreshToken: true,
      persistSession: true,
      detectSessionInUrl: true,
    },
  });

  return browserClient;
}