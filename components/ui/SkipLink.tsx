// components/ui/SkipLink.tsx — the first focusable element on every shell page (FE P2-7, WCAG 2.4.1). Hidden until it
// takes keyboard focus; it jumps past the top bar to <main id="main" tabIndex={-1}>, which then holds focus so the
// next Tab continues inside the page.
export const MAIN_ID = 'main';

export function SkipLink() {
  return (
    <a className="skip-link" href={`#${MAIN_ID}`} data-field="skip-link">
      Skip to content
    </a>
  );
}
