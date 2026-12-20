// components/zones/VolumeCard.tsx — Increment 1: the windowed-volume key-metric card.
//
// All-time cumulative volume is a poor liquidity proxy (a dormant market reads identical to an
// active one), so the card leads with 24h volume — the primary recent-liquidity signal — and keeps
// 7d + all-time in the sub-line: "24h $X" over "7d $Y · all-time $Z". When a record predates the
// windowed feature (derived.liquidity absent), it degrades to the all-time total. Server component.
import { fmtUsdCompact as fmtVolHuman } from '@/lib/fmt.mjs';
import { depthLabel } from '@/lib/format-detail.mjs';

interface Depth { mid: number; spread: number; bid_1c: number; ask_1c: number; bid_5c: number; ask_5c: number }
interface Liquidity { volume_24hr?: number | null; volume_1wk?: number | null; volume_all?: number | null; book_depth?: number | null; depth?: Depth | null }

export function VolumeCard({ liquidity, allTimeVolume }: { liquidity?: Liquidity | null; allTimeVolume?: number | null }) {
  const v24 = liquidity?.volume_24hr ?? null;
  const v7 = liquidity?.volume_1wk ?? null;
  const all = allTimeVolume ?? liquidity?.volume_all ?? null;
  // 1.20.0: executable depth near mid (the dominant leg's /books, thinner half) when the record has it; otherwise
  // gamma's aggregate resting-order figure, labelled as such (it no longer drives the liquidity tier).
  const gammaBook = liquidity?.book_depth ?? null;
  const near = depthLabel(liquidity ?? null);
  const book = near ?? (gammaBook != null ? `book ${fmtVolHuman(gammaBook)}` : null);
  const hasWindowed = v24 != null || v7 != null;
  const sub = hasWindowed
    ? [v7 != null ? `7d ${fmtVolHuman(v7)}` : null, all != null ? `all-time ${fmtVolHuman(all)}` : null, book].filter(Boolean).join(' · ')
    : (book != null ? `${book} · cumulative all-time` : 'cumulative, all-time');
  return (
    <div className="acard" data-field="volume-card">
      <div className="label">Volume <span className="faint">· {hasWindowed ? '24h' : 'all-time'}</span></div>
      <div className="acard-v" data-field="volume-24h">
        {hasWindowed ? (v24 != null ? fmtVolHuman(v24) : '—') : (all != null ? fmtVolHuman(all) : '—')}
      </div>
      <div className="acard-s faint" data-field="volume-windows">{sub || '—'}</div>
    </div>
  );
}
