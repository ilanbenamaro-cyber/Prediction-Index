import 'server-only';
// lib/auth/session.ts — the signed-in user for Server Components, read ONCE per request (FE P1-4).
//
// React `cache()` memoises per server request, so the (app) layout and any page or component that calls
// getSessionUser() share one auth read instead of each paying a Supabase Auth round trip.
//
// getClaims() verifies the access token's signature locally against the project's JWKS (cached in memory for
// 10 min by supabase-js) when the token is asymmetrically signed; both projects' JWKS endpoints list an ES256 key
// (checked 2026-12-18). For a legacy HS256 token it falls back to a live getUser() call, so it is never weaker
// than before. It does NOT see a session revoked elsewhere until the JWT expires: that is acceptable for reading
// the chrome (middleware is the gate). Mutations keep the live getUser() check (app/(app)/actions.ts,
// lib/watchlist.mjs currentUid), so a revoked token still cannot write.
import { cache } from 'react';
import { createClient } from '@/lib/supabase/server';

export interface SessionUser {
  id: string;
  email: string;
}

export const getSessionUser = cache(async (): Promise<SessionUser | null> => {
  const supabase = await createClient();
  const { data, error } = await supabase.auth.getClaims();
  const claims = data?.claims;
  if (error || !claims?.sub) return null;
  return { id: claims.sub, email: typeof claims.email === 'string' ? claims.email : '' };
});
