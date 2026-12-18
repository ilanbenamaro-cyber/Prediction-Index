// lib/cron-auth.mjs — the CRON_SECRET bearer check shared by server routes (pure, server-only).
import { timingSafeEqual } from 'node:crypto';

/** True only for `Bearer <secret>` exactly, compared in constant time. Fails closed when the secret is unset. */
export function isCronBearer(authorization, secret) {
  if (!secret) return false;
  const got = Buffer.from(authorization ?? '');
  const want = Buffer.from(`Bearer ${secret}`);
  return got.length === want.length && timingSafeEqual(got, want);
}
