// components/ui/ErrorState.tsx — the one "this didn't load" block for server-rendered pages. It never prints the raw
// error: the caller logs it with lib/safe-error.mjs safeError(e, context) and passes the returned ref, which the user
// can quote and an operator can find in the server log. The title is the one red element (R3: --neg = error); the
// retry is a neutral button-styled link. Server or client component (no hooks). The segment error boundaries
// (app/(app)/error.tsx, client) pass Next's error digest as the reference and an onRetry instead of a link; a client-side
// throw has no digest, and then no reference line is shown (there is nothing in the server log to find).
type Props = {
  /** short heading, e.g. "Track record unavailable" */
  title: string;
  /** the 8-hex reference from safeError() (or a Next error digest); shown as-is; omitted when there is none */
  errorRef?: string | null;
  /** where "Try again" points (usually the current path); a plain link, so the server renders afresh */
  retryHref?: string;
  /** client boundaries only: "Try again" becomes a button that calls this (used when there is no retryHref) */
  onRetry?: () => void;
  /** optional one-line plain-language hint (never error text) */
  hint?: string;
};

export function ErrorState({ title, errorRef, retryHref, onRetry, hint }: Props) {
  return (
    <div className="error-state" role="alert" data-field="error-state">
      <p className="error-state-title">
        <span className="error-state-icon" aria-hidden="true">
          !
        </span>
        {title}
      </p>
      <p className="error-state-body">
        {hint ?? 'Something went wrong while loading this. It is usually temporary.'}
        {errorRef ? (
          <>
            {' '}
            Reference{' '}
            <code className="num" data-field="error-ref">
              {errorRef}
            </code>
            .
          </>
        ) : null}
      </p>
      <div>
        {retryHref || !onRetry ? (
          <a className="btn btn-neutral" href={retryHref ?? ''} data-field="error-retry">
            Try again
          </a>
        ) : (
          <button type="button" className="btn btn-neutral" onClick={onRetry} data-field="error-retry">
            Try again
          </button>
        )}
      </div>
    </div>
  );
}
