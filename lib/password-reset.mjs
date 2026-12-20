// lib/password-reset.mjs — the password reset flow's rules and copy (SEC S-12). CLIENT-SAFE, pure, zero imports.
//
// The flow (Supabase PKCE recovery; app/(auth)/reset-password/):
//   1. /reset-password: the visitor types an email; a Server Action calls auth.resetPasswordForEmail with
//      redirectTo = siteUrl() + RESET_UPDATE_PATH (our own origin, never a value from the request). The server client
//      stores the PKCE code verifier in a cookie on THIS browser.
//   2. Supabase emails a link; it verifies the token and redirects to /reset-password/update?code=…
//   3. /reset-password/update exchanges the code for a session (Server Action, exchangeCodeForSession; it needs the
//      verifier cookie, so the link must be opened in the browser that asked), then a second action sets the new
//      password with auth.updateUser and signs out the account's other sessions.
// The request step always answers with the same message whether or not an account uses the address (no account
// discovery); only a rate limit or an outage is reported, and neither depends on the address.
// Owner settings (O7): the site URL must be in the Supabase Auth redirect allow-list, and the recovery email template
// and auth rate limits live in the Supabase dashboard.

export const RESET_REQUEST_PATH = '/reset-password';
export const RESET_UPDATE_PATH = '/reset-password/update';

/** Shortest password the form accepts (the project's own policy, O7, may ask for more; its refusal is mapped below). */
export const MIN_PASSWORD = 8;
const MAX_PASSWORD = 72; // bcrypt reads at most 72 bytes; longer inputs would be silently truncated

/** The one answer to every accepted request, whether or not an account uses the address. */
export const RESET_SENT =
  'If an account uses that email, a reset link is on its way. It can take a few minutes, so check spam too. Open the link in this browser; it works once.';
export const RESET_RATE_LIMITED = 'Too many reset requests. Wait a few minutes, then try again.';
export const RESET_UNAVAILABLE = 'Couldn’t send reset emails right now. Try again in a few minutes.';
export const RESET_BAD_EMAIL = 'Enter the email address you sign in with.';

export const LINK_EXPIRED = 'This reset link has expired, was already used, or was opened in a different browser. Request a new one from this browser.';
export const NO_RESET_SESSION = 'Open the reset link from your email to choose a new password, or request a new link.';
export const PASSWORD_UPDATED = 'Password updated. You’re signed in, and other devices were signed out.';

/** Where redirectTo points: our own origin's update page. @param {string} origin absolute, no trailing slash */
export function resetRedirectTo(origin) {
  const o = String(origin ?? '').replace(/\/+$/, '');
  if (!/^https?:\/\/[^/?#\s]+$/.test(o)) throw new Error(`password-reset: bad site origin "${origin}"`);
  return `${o}${RESET_UPDATE_PATH}`;
}

/** A plausible email (trimmed, otherwise as typed), or null. Deliberately loose: Supabase validates it again. */
export function normalizeEmail(raw) {
  const e = typeof raw === 'string' ? raw.trim() : '';
  if (e.length < 3 || e.length > 254 || /\s/.test(e)) return null;
  return /^[^@]+@[^@]+\.[^@]+$/.test(e) ? e : null;
}

/**
 * What the request form shows for Supabase's answer. 'sent' for success AND for any refusal that could depend on the
 * address (unknown user, unconfirmed, invalid): the answer never tells whether an account exists.
 * @param {{ status?: number, code?: string, message?: string } | null | undefined} error
 * @returns {'sent' | 'rate_limited' | 'unavailable'}
 */
export function requestOutcome(error) {
  if (!error) return 'sent';
  const code = String(error.code ?? '');
  if (error.status === 429 || /rate_limit/.test(code) || /rate limit|too many/i.test(String(error.message ?? ''))) return 'rate_limited';
  if (!Number.isInteger(error.status) || error.status >= 500) return 'unavailable';
  return 'sent';
}

/** @param {'sent' | 'rate_limited' | 'unavailable'} outcome */
export function requestCopy(outcome) {
  return outcome === 'rate_limited' ? RESET_RATE_LIMITED : outcome === 'unavailable' ? RESET_UNAVAILABLE : RESET_SENT;
}

/** A PKCE auth code's shape (Supabase issues a UUID; kept loose to letters, digits and dashes, 16–128 long): anything
 *  else is refused before any call. */
export function validCode(code) {
  return typeof code === 'string' && /^[A-Za-z0-9-]{16,128}$/.test(code);
}

/** The form's own check before any call: null when fine, else the copy. */
export function passwordProblem(password, confirm) {
  const p = typeof password === 'string' ? password : '';
  if (p.length < MIN_PASSWORD) return `Use at least ${MIN_PASSWORD} characters.`;
  if (new TextEncoder().encode(p).length > MAX_PASSWORD) return `Use at most ${MAX_PASSWORD} characters.`;
  if (p !== confirm) return 'The two passwords don’t match.';
  return null;
}

/**
 * updateUser's refusals in plain copy (never the auth server's raw text).
 * @param {{ status?: number, code?: string, message?: string } | null | undefined} error
 */
export function mapUpdateError(error) {
  const code = String(error?.code ?? '');
  const msg = String(error?.message ?? '');
  if (code === 'same_password' || /different from the old/i.test(msg)) return 'Choose a password you haven’t used for this account.';
  if (code === 'weak_password' || /weak|at least \d+ characters|should contain/i.test(msg)) {
    return 'That password is too weak for this site’s rules. Use a longer one with letters, numbers and symbols.';
  }
  if (code === 'reauthentication_needed') return 'For security, request a new reset link and try again.';
  if (error?.status === 401 || code === 'session_not_found' || code === 'session_expired') return LINK_EXPIRED;
  if (error?.status === 429 || /rate_limit/.test(code)) return 'Too many attempts. Wait a minute, then try again.';
  return 'Couldn’t update the password. Try again shortly.';
}
