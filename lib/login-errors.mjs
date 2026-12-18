// lib/login-errors.mjs — sign-in error copy (CLIENT-SAFE, zero imports). The login form never prints the auth server's
// raw text: the known GoTrue refusals get plain copy, anything else a generic line (the detail stays in the console).

/** @param {{ message?: string, code?: string, status?: number } | null | undefined} error @returns {string} */
export function mapLoginError(error) {
  const msg = String(error?.message ?? '');
  if (error?.code === 'invalid_credentials' || /invalid login credentials/i.test(msg)) return 'Wrong email or password.';
  if (error?.code === 'email_not_confirmed' || /email not confirmed/i.test(msg)) return 'Confirm your email first: check your inbox for the link.';
  if (error?.status === 429 || /rate limit|too many/i.test(msg)) return 'Too many attempts. Wait a minute, then try again.';
  return 'Sign-in failed. Try again shortly.';
}
