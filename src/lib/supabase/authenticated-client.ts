import { NextResponse } from 'next/server';
import { createClient as createSupabaseClient, type SupabaseClient, type User } from '@supabase/supabase-js';
import { createClient } from './server';
import { isSupabaseConfigured, supabasePublishableKey, supabaseUrl } from './env';

export type AuthenticatedClientResult =
  | { ok: false; response: NextResponse }
  | { ok: true; supabase: SupabaseClient; user: User };

export async function getAuthenticatedClient(authorizationHeader?: string | null): Promise<AuthenticatedClientResult> {
  if (!isSupabaseConfigured) {
    return {
      ok: false,
      response: NextResponse.json({ code: 'SUPABASE_NOT_CONFIGURED' }, { status: 503 }),
    };
  }

  const bearerToken = authorizationHeader?.match(/^Bearer\s+(.+)$/i)?.[1];
  if (bearerToken && bearerToken.length <= 8192) {
    const bearerClient = createSupabaseClient(supabaseUrl, supabasePublishableKey, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      global: { headers: { Authorization: `Bearer ${bearerToken}` } },
    });
    const { data: bearerData, error: bearerError } = await bearerClient.auth.getUser(bearerToken);
    if (!bearerError && bearerData.user) {
      return { ok: true, supabase: bearerClient, user: bearerData.user };
    }
  }

  const supabase = await createClient();
  const { data, error } = await supabase.auth.getUser();
  if (error || !data.user) {
    return {
      ok: false,
      response: NextResponse.json({ code: 'UNAUTHENTICATED' }, { status: 401 }),
    };
  }

  return { ok: true, supabase, user: data.user };
}
