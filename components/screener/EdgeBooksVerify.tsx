'use client';
// components/screener/EdgeBooksVerify.tsx — in-browser re-hash of the books an edge was priced on.
// The SERVER computes canonicalJson(booksUsed) (core/edges/detect.js imports node:crypto, so it
// can't run here) and passes the string; HashVerify SHA-256s it with crypto.subtle and compares
// to the published booksSha256. "Tamper" bumps one level's size in the in-page string so the
// check can be seen to fail; "Reset" restores it. The tamper is local state only.

import { useState } from 'react';
import { HashVerify } from '@/components/zones/HashVerify';
import { tamperCanonical } from '@/lib/edge-format.mjs';

export function EdgeBooksVerify({ canonical, publishedHash }: { canonical: string; publishedHash: string }) {
  const [current, setCurrent] = useState(canonical);
  const tampered = current !== canonical;
  return (
    <div className="ed-verify">
      <HashVerify key={current} canonical={current} publishedHash={publishedHash} />
      {tampered
        ? <button type="button" className="ed-btn mono" onClick={() => setCurrent(canonical)} data-field="reset-btn">reset</button>
        : <button type="button" className="ed-btn mono" onClick={() => setCurrent(tamperCanonical(canonical))} data-field="tamper-btn">tamper one level</button>}
      {tampered && <span className="is-down mono ed-tamper" data-field="tamper-note">books altered in this page (demo)</span>}
      <details className="ed-canon">
        <summary className="label">canonical books string</summary>
        <code className="mono ed-canon-str" data-field="canonical">{current}</code>
      </details>
    </div>
  );
}
