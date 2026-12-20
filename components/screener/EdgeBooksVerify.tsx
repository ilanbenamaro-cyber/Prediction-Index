// components/screener/EdgeBooksVerify.tsx — re-hash, in this browser, the order books an edge or signal was priced on.
// The SERVER computes canonicalJson(booksUsed) (core/edges/detect.js imports node:crypto, so it can't run here) and
// passes the string; HashVerify SHA-256s it with crypto.subtle and compares it to the published booksSha256. The
// "tamper one level" demo that used to sit here lives on How it works (components/screener/TamperDemo.tsx, audit
// VX P2-3): traders see only the real check.
import { HashVerify } from '@/components/zones/HashVerify';

export function EdgeBooksVerify({ canonical, publishedHash }: { canonical: string; publishedHash: string }) {
  return (
    <div className="proof" data-field="books-proof">
      <HashVerify canonical={canonical} publishedHash={publishedHash} />
      <details className="proof-canon">
        <summary>The books string that was hashed</summary>
        <code className="num proof-canon-str" data-field="canonical">
          {canonical}
        </code>
      </details>
    </div>
  );
}
