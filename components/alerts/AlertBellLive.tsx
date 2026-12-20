// components/alerts/AlertBellLive.tsx — the bell's server-side count (plan 6.2): one head count of the signed-in user's
// unread alerts through the session client (RLS: own rows only; the partial unread index keeps it cheap). The layout
// streams it inside <Suspense> with a count-less bell as the fallback, so a slow count never delays the page. Any
// failure (no table yet, no session, an error) renders the bell with no number.
import { createClient } from '@/lib/supabase/server';
import { unreadCount } from '@/lib/alerts/inbox.mjs';
import { AlertBell } from '@/components/ui/AlertBell';

export async function AlertBellLive() {
  let count: number | null = null;
  try {
    count = await unreadCount(await createClient());
  } catch {
    count = null;
  }
  return <AlertBell count={count} />;
}
