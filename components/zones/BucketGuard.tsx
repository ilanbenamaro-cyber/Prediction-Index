// components/zones/BucketGuard.tsx — the bucket mass guard on the ladder detail page (methodology 1.18.0).
// A raw-only bucket record (derived.bucket_guard.raw_only) has no distribution: it shows a structure notice and each
// bucket at its raw price (derived.buckets_raw). A conditional record keeps its distribution under a notice that
// names the condition and its market price. Formats stored values only (D3, D15).
import { ShapeNotice } from './ShapeNotice';
import type { BucketGuard, RawBucket } from './market-record';
import { fmtPct } from '@/lib/fmt.mjs';

const condPct = (p: number) => fmtPct(p, { digits: p < 0.1 ? 2 : 1 });
const notText = (g: BucketGuard) => (g.condition?.excluded ?? []).map((e) => `“${e.label}”`).join(' or ');

const LABEL: Record<string, string> = {
  mass_out_of_band: 'BUCKET PRICES DON’T ADD UP',
  condition_below_floor: 'NO DISTRIBUTION',
  shape_uninformative: 'NO DISTRIBUTION',
  conditional: 'CONDITIONAL DISTRIBUTION',
};

/** The structure notice for a guarded bucket record (raw-only or conditional). */
export function BucketGuardNotice({ guard }: { guard: BucketGuard }) {
  const label = LABEL[guard.verdict] ?? 'NO DISTRIBUTION';
  let body: string;
  if (guard.verdict === 'conditional' && guard.condition) {
    // the condition's price comes from the excluded leg(s): stored and validated in derived, but not in the hashed raw_inputs
    body = `This distribution is conditional on not ${notText(guard)} (market: ${condPct(guard.condition.probability)}, from the live price of that leg, which is not part of the hashed inputs). The buckets are normalized among themselves; their prices sum to ${fmtPct(guard.bucket_mass, { digits: 1 })}.`;
  } else if (guard.verdict === 'condition_below_floor' && guard.condition) {
    body = `The market prices everything except ${notText(guard)} at ${condPct(guard.condition.probability)}; no distribution to show. Each bucket is listed at its raw price.`;
  } else if (guard.verdict === 'shape_uninformative') {
    body =
      'Every bucket is priced at the minimum tick or from one side of the book only, so the prices carry no shape; no distribution to show. Each bucket is listed at its raw price.';
  } else {
    body = `The bucket prices sum to ${fmtPct(guard.total_mass ?? guard.bucket_mass, { digits: 1 })}, outside the 80–125% a single-outcome board needs, so no distribution is shown. Each bucket is listed at its raw price.`;
  }
  return (
    <ShapeNotice label={label} field="bucket-guard-notice">
      {body}
    </ShapeNotice>
  );
}

/** Each bucket at its raw market price (raw-only records), in bucket order. */
export function RawBucketTable({ buckets }: { buckets: RawBucket[] }) {
  return (
    <div className="detail-table-wrap" tabIndex={0} role="region" aria-label="Raw bucket prices">
      <table className="detail-table num" data-field="raw-buckets-table">
        <caption className="sr-only">Each bucket at its raw market price</caption>
        <thead>
          <tr>
            <th scope="col" className="tl">
              Bucket
            </th>
            <th scope="col">Raw price</th>
            <th scope="col">Quote</th>
          </tr>
        </thead>
        <tbody>
          {buckets.map((b, i) => (
            <tr key={i}>
              <td className="tl">{b.label}</td>
              <td>{fmtPct(b.raw_probability, { digits: 2 })}</td>
              <td className="faint">
                {b.midpoint_source === 'best_bid'
                  ? 'bid only'
                  : b.midpoint_source === 'best_ask'
                    ? 'ask only'
                    : b.midpoint_source === 'last_trade'
                      ? 'last trade'
                      : 'mid'}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
