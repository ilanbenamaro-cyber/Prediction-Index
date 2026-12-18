// components/ui/ErrorState.tsx — the one "this didn't load" block for server-rendered pages. It never prints the raw
// error: the caller logs it with lib/safe-error.mjs safeError(e, context) and passes the returned ref, which the user
// can quote and an operator can find in the server log. Server or client component (no hooks).
type Props = {
  /** short heading, e.g. "Track record unavailable" */
  title: string;
  /** the 8-hex reference from safeError(); shown as-is */
  errorRef: string;
  /** where "Try again" points (usually the current path); a plain link, so the server renders afresh */
  retryHref: string;
  /** optional one-line plain-language hint (never error text) */
  hint?: string;
};

export function ErrorState({ title, errorRef, retryHref, hint }: Props) {
  return (
    <div className="opp-state" role="alert" data-field="error-state">
      <div className="tone-r">{title}</div>
      <div className="muted">
        {hint ?? 'Something went wrong while loading this. It is usually temporary.'} Reference{' '}
        <code data-field="error-ref">{errorRef}</code>.
      </div>
      <div><a href={retryHref} data-field="error-retry">Try again</a></div>
    </div>
  );
}
