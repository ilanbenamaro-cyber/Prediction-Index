'use server';
// app/(app)/auth-actions.ts — sign-out as a Server Action (FE P1-3). The layout's sign-out control is a plain
// <form action={signOut}>, so the (app) layout ships no Supabase browser client and sign-out works without JS.
// The server client clears the session cookies on this response; middleware then sees no session.
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { createClient } from '@/lib/supabase/server';
import { safeError } from '@/lib/safe-error.mjs';

export async function signOut(): Promise<void> {
  const supabase = await createClient();
  // Default scope 'global' revokes every refresh token for the user. If the Auth call fails (network/5xx) the
  // session would stay in the cookies, so fall back to a local sign-out: this device is signed out either way.
  const { error } = await supabase.auth.signOut();
  if (error) {
    safeError(error, 'signOut global');
    const { error: localError } = await supabase.auth.signOut({ scope: 'local' });
    if (localError) safeError(localError, 'signOut local');
  }
  revalidatePath('/', 'layout'); // purge every authenticated render from the client router cache
  redirect('/login');
}
