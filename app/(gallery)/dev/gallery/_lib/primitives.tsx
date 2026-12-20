// app/(gallery)/dev/gallery/_lib/primitives.tsx — the gallery page for the PR 5.1 shell and primitives
// (components/ui): every piece in each of its states, on fixed values (no DB, no network). The shell itself (skip
// link, top bar, user menu, bottom bar) wraps every shell page through AppShell in views.tsx.
import { PageHeader } from '@/components/ui/PageHeader';
import { Card } from '@/components/ui/Card';
import { StatTile } from '@/components/ui/StatTile';
import { KindBadge } from '@/components/ui/KindBadge';
import { StateChip, LifecycleChip, STATE_ICONS, type StateIcon } from '@/components/ui/StateChip';
import { ConfidenceMeter } from '@/components/ui/ConfidenceMeter';
import { Button } from '@/components/ui/Button';
import { LinkOut } from '@/components/ui/LinkOut';
import { FilterChips } from '@/components/ui/FilterChips';
import { Tabs } from '@/components/ui/Tabs';
import { Tooltip } from '@/components/ui/Tooltip';
import { Skeleton } from '@/components/ui/Skeleton';
import { EmptyState } from '@/components/ui/EmptyState';
import { ErrorState } from '@/components/ui/ErrorState';
import { NotFoundState } from '@/components/ui/NotFoundState';
import { PageSkeleton } from '@/components/ui/PageSkeleton';
import { ErrorDemo } from './ErrorDemo';
import { AsOf } from '@/components/ui/AsOf';
import { Num } from '@/components/ui/Num';
import { SrOnly } from '@/components/ui/SrOnly';
import { DataTable, type Column } from '@/components/ui/DataTable';
import { Drawer } from '@/components/ui/Drawer';
import { parseSort, sortRows, sortParam } from '@/lib/data-table.mjs';

const HERE = '/dev/gallery/primitives';
const FIXED_AT = '2026-12-17T14:47:09Z';

const STATE_EXAMPLES: Array<[StateIcon, string]> = [
  ['stale', 'Stale quote'],
  ['missing', 'Missing at last scan'],
  ['untradable', 'Untradable: below minimum order'],
  ['flicker', 'Flickering'],
  ['hurdle', 'Below your 4%/yr hurdle'],
  ['fee', 'Fee worst case'],
  ['risk', 'Resolution risk'],
  ['dust', 'Dust: fees exceed the edge'],
];

const DT_COLS: Column[] = [
  { key: 'name', label: 'Board', list: 'title' },
  { key: 'size', label: 'Size', align: 'right', sortable: true, firstDir: 'desc', list: 'value' },
  { key: 'days', label: 'Days', align: 'right', sortable: true, firstDir: 'asc', list: 'hide' },
];
const DT_ROWS = [
  { key: 'a', name: 'Board A', size: 2057, days: 14 },
  { key: 'b', name: 'Board B', size: 412, days: 3 },
  { key: 'c', name: 'Board C', size: 9800, days: 41 },
];

export function PrimitivesView({ sort: rawSort = '-size' }: { sort?: string }) {
  const sort = parseSort(rawSort, DT_COLS);
  const dtRows = sortRows(DT_ROWS, sort, (r, k) => (k === 'size' ? r.size : k === 'days' ? r.days : null));
  return (
    <div className="page-inner gal-components" data-field="gallery-primitives">
      <PageHeader
        title="Shell and primitives"
        sub="components/ui in every state. The shell around this page (skip link, top bar, user menu, bottom bar) is the real one."
        actions={
          <>
            <Button variant="neutral">Neutral action</Button>
            <AsOf at={FIXED_AT} />
          </>
        }
      />

      <h2 className="gal-h2">Kind badges</h2>
      <p className="muted gal-lead">The only green and amber on this page sit on kind elements: badges, kind cards, the two primary buttons.</p>
      <div className="gal-row">
        <KindBadge kind="guaranteed" />
        <KindBadge kind="statistical" />
        <KindBadge kind="guaranteed" short />
        <KindBadge kind="statistical" short />
      </div>

      <h2 className="gal-h2">State chips (neutral)</h2>
      <div className="gal-row">
        {STATE_EXAMPLES.map(([icon, text]) => (
          <StateChip key={icon} icon={icon}>
            {text}
          </StateChip>
        ))}
      </div>
      <div className="gal-row">
        <LifecycleChip state="OPEN" />
        <LifecycleChip state="CLOSED_PENDING" />
        <LifecycleChip state="RESOLVED" />
        <LifecycleChip state="OPEN" nearSettlement />
      </div>
      <p className="muted gal-lead">Icons: {Object.keys(STATE_ICONS).length} kinds, each decorative; the words carry the state.</p>

      <h2 className="gal-h2">Confidence meters (neutral)</h2>
      <div className="gal-row">
        <ConfidenceMeter dimension="Reliability" tier="high" />
        <ConfidenceMeter dimension="Reliability" tier="medium" />
        <ConfidenceMeter dimension="Liquidity" tier="low" />
        <ConfidenceMeter dimension="Liquidity" tier={null} />
        <ConfidenceMeter dimension="Reliability" tier="medium" compact />
      </div>

      <h2 className="gal-h2">Buttons</h2>
      <div className="gal-row">
        <Button variant="primary-g">Trade guaranteed</Button>
        <Button variant="primary-s">Trade statistical</Button>
        <Button variant="neutral">Neutral</Button>
        <Button variant="quiet">Quiet</Button>
        <Button variant="danger">Remove</Button>
        <Button variant="neutral" disabled>
          Disabled
        </Button>
        <Button variant="neutral" href={HERE}>
          Link button
        </Button>
        <Button variant="quiet" href="https://polymarket.com" external>
          Open Polymarket
        </Button>
      </div>

      <h2 className="gal-h2">Links out</h2>
      <div className="gal-row">
        <LinkOut href="https://polymarket.com">Open on Polymarket</LinkOut>
        <LinkOut href="https://polymarket.com" label="Trade on Polymarket" />
      </div>

      <h2 className="gal-h2">Filter chips and tabs</h2>
      <FilterChips
        label="Gallery filters"
        groups={[
          [
            { label: 'All', href: HERE, on: true },
            { label: 'Guaranteed', href: `${HERE}?type=guaranteed`, on: false },
            { label: 'Statistical', href: `${HERE}?type=statistical`, on: false },
          ],
          [
            { label: '≥ $5', href: `${HERE}?min=5`, on: false },
            { label: 'Resolves < 30d', href: `${HERE}?days=30`, on: true },
          ],
        ]}
      />
      <Tabs
        label="Gallery range"
        tabs={[
          { label: '1W', href: `${HERE}?range=1w`, current: false },
          { label: '1M', href: HERE, current: true },
          { label: 'All', href: `${HERE}?range=all`, current: false },
        ]}
      />

      <h2 className="gal-h2">Cards and stat tiles</h2>
      <div className="gal-cards">
        <Card>
          <div className="muted">A neutral card</div>
          <div className="gal-tiles">
            <StatTile label="Scored" value={<Num value={42} />} />
            <StatTile label="Median return" value={<Num value={0.031} format="pct" opts={{ digits: 1, sign: true, floor: false }} />} sub="per signal" />
          </div>
        </Card>
        <Card kind="guaranteed" as="section" label="Guaranteed example">
          <KindBadge kind="guaranteed" />
          <div className="gal-tiles">
            <StatTile label="Net" value={<span className="tone-g">{<Num value={3.23} format="usd" opts={{ sign: true }} />}</span>} />
            <StatTile label="Per share" value={<Num value={0.012} format="cents" />} />
          </div>
        </Card>
        <Card kind="statistical" as="section" label="Statistical example">
          <KindBadge kind="statistical" />
          <div className="gal-tiles">
            <StatTile label="Expected" value={<span className="tone-s">{<Num value={1.4} format="usd" />} exp.</span>} />
            <StatTile label="Unknown" value={<Num value={null} format="usd" />} />
          </div>
        </Card>
      </div>

      <h2 className="gal-h2">Tooltip</h2>
      <p>
        Prices are <Tooltip tip="The midpoint of the best bid and ask on a two-sided book.">CLOB midpoints</Tooltip>, never last trades.
      </p>

      <h2 className="gal-h2">Loading, empty, error</h2>
      <div className="gal-cards">
        <Card>
          <Skeleton label="Loading opportunities" lines={4} />
        </Card>
        <EmptyState
          title="No guaranteed edge passes these filters"
          action={
            <Button variant="neutral" href={HERE}>
              Clear filters
            </Button>
          }
        >
          Edges appear when a scan finds legs priced below the payout after fees.
        </EmptyState>
      </div>
      <ErrorState title="Opportunities unavailable" errorRef="a1b2c3d4" retryHref={HERE} />

      <h2 className="gal-h2">Page states: not found, loading, route error</h2>
      <NotFoundState level={2} field="not-found" search={false} />
      <PageSkeleton title="Track record" label="Loading the track record" layout="record" level={2} />
      <ErrorDemo digest="2154038578" />

      <h2 className="gal-h2">Data table and drawer</h2>
      <DataTable
        caption="Sortable table: the sort lives in the URL; below 640px each row becomes a list item"
        columns={DT_COLS}
        rows={dtRows.map((r) => ({ key: r.key, cells: [r.name, <Num key="s" value={r.size} format="usd" />, `${r.days}d`] }))}
        sort={sort}
        sortHref={(s) => `${HERE}?sort=${sortParam(s) ?? ''}`}
        total={8}
        showAllHref={HERE}
        field="gallery-data-table"
        id="gallery-table"
      />
      <Drawer closeHref={HERE} inline titleId="gal-drawer-title" field="gallery-drawer">
        <div className="drawer-head">
          <h3 className="drawer-title" id="gal-drawer-title">
            Drawer (shown in place)
          </h3>
        </div>
        <p className="muted drawer-lede">
          From 860px a side panel; below, a modal sheet over a backdrop with the page inert, Escape to close and focus returned to its opener.
        </p>
      </Drawer>

      <h2 className="gal-h2">Numbers and time</h2>
      <div className="gal-row num">
        <Num value={1234.5} format="usd" /> <Num value={0.0123} format="cents" /> <Num value={0.425} format="pct" /> <Num value={2061} format="shares" />{' '}
        <Num value={0.021} format="pp" /> <Num value={null} />
      </div>
      <div className="gal-row">
        <AsOf at={FIXED_AT} /> <AsOf at={null} />
      </div>
      <p className="muted gal-lead">
        Screen-reader-only text sits here:<SrOnly> this sentence is read aloud but not shown.</SrOnly> (nothing visible after the colon).
      </p>
    </div>
  );
}
