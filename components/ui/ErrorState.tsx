// components/ui/ErrorState.tsx — the one "this didn't load" block for server-rendered pages. It never prints the raw
// error: the caller logs it with lib/safe-error.mjs safeError(e, context) and passes the returned ref, which the user
// can quote and an operator can find in the server log. The title is the one red element (R3: --neg = error); the
// retry is a neutral button-styled link. Server or client component (no hooks).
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
    <div className="error-state" role="alert" data-field="error-state">
      <p className="error-state-title">
        <span className="error-state-icon" aria-hidden="true">
          !
        </span>
        {title}
      </p>
      <p className="error-state-body">
        {hint ?? 'Something went wrong while loading this. It is usually temporary.'} Reference{' '}
        <code className="num" data-field="error-ref">
          {errorRef}
        </code>
        .
      </p>
      <div>
        <a className="btn btn-neutral" href={retryHref} data-field="error-retry">
          Try again
        </a>
      </div>
    </div>
  );
}
