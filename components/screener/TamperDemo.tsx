'use client';
// components/screener/TamperDemo.tsx — the "tamper one level" demo for How it works (audit VX P2-3: it used to sit in
// the drawer and on the edge page, beside the real check). It runs the same HashVerify on a sample books string; "Tamper
// one level" bumps one size digit in the in-page string so the check visibly fails, "Reset" restores it. Local state
// only: nothing is sent or stored.
import { useState } from 'react';
import { HashVerify } from '@/components/zones/HashVerify';
import { tamperCanonical } from '@/lib/edge-format.mjs';

export function TamperDemo({ canonical, publishedHash }: { canonical: string; publishedHash: string }) {
  const [current, setCurrent] = useState(canonical);
  const tampered = current !== canonical;
  return (
    <div className="tamper" data-field="tamper-demo">
      <div className="tamper-row">
        <HashVerify key={current} canonical={current} publishedHash={publishedHash} />
        {tampered ? (
          <button type="button" className="btn btn-quiet" onClick={() => setCurrent(canonical)} data-field="reset-btn">
            Reset
          </button>
        ) : (
          <button type="button" className="btn btn-quiet" onClick={() => setCurrent(tamperCanonical(canonical))} data-field="tamper-btn">
            Tamper one level
          </button>
        )}
      </div>
      <p className="tamper-state" aria-live="polite" data-field="tamper-note">
        {tampered ? 'One size in the books below was changed in this page. Verify again: the hash no longer matches.' : 'The books below are as published.'}
      </p>
      <code className="num proof-canon-str" data-field="canonical">
        {current}
      </code>
    </div>
  );
}
