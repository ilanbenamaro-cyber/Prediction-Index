import 'server-only';
// lib/export-auth.ts — the signed-in user's id for the CSV export routes (PR 6.3). A LIVE getUser() call (validated by
// the auth server, so a session revoked elsewhere is refused at once), not the locally verified claims the chrome uses.
// Throws on an auth-server error (the handler answers 500 with a ref; a failure is not "signed out").
import { createClient } from '@/lib/supabase/server';

export async function exportUserId(): Promise<string | null> {
  const supabase = await createClient();
  const { data, error } = await supabase.auth.getUser();
  if (error) {
    // no session / expired session is a 4xx AuthSessionMissingError-style answer: that is "signed out", not a failure
    if (error.status && error.status < 500) return null;
    if (error.name === 'AuthSessionMissingError') return null;
    throw error;
  }
  return data?.user?.id ?? null;
}
