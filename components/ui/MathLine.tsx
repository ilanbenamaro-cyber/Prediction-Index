// components/ui/MathLine.tsx — the edge's arithmetic in one place (plan 10.4): payout − cost − fees = net, per share
// and in total, from lib/edge-format.mjs mathsLine (stored values only). When fees are unknown the line says so
// instead of showing a $0 fee.
import { mathsLine } from '@/lib/edge-format.mjs';
import { fmtShares } from '@/lib/fmt.mjs';

/* eslint-disable @typescript-eslint/no-explicit-any */
export function MathLine({ edge }: { edge: any }) {
  const m = mathsLine(edge);
  const levels = edge.maxLevels;
  return (
    <div className="mathline" data-field="maths">
      <div className="mathline-row">
        <span className="mathline-k">Per share</span>
        <span className="num mathline-v" data-field="maths-ps">
          {m.text.perShare}
        </span>
      </div>
      <div className="mathline-row">
        <span className="mathline-k">Total, {fmtShares(edge.shares)} sh</span>
        <span className="num mathline-v" data-field="maths-total">
          {m.text.total}
        </span>
      </div>
      <p className="mathline-key">
        payout − cost − fees = {m.netLabel}
        {Number.isFinite(levels) ? ` · asks walked up to ${levels} level${levels === 1 ? '' : 's'}` : ''}
      </p>
    </div>
  );
}
