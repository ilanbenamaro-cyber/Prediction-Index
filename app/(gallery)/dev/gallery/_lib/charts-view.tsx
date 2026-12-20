// app/(gallery)/dev/gallery/_lib/charts-view.tsx — the chart kit's gallery page (PR 5.2): every chart in
// components/charts/ on fixture data (test/fixtures/gallery/charts.mjs), with its collecting state where it has one.
// Later PRs wire these into the pages; until then this page is where they are checked at 1440 and 375.
import * as F from '@/test/fixtures/gallery/charts.mjs';
import { PriceHistoryChart } from '@/components/charts/PriceHistoryChart';
import { Sparkline, type SparkFormat } from '@/components/charts/Sparkline';
import { DistributionChart } from '@/components/charts/DistributionChart';
import { TimingCurveChart } from '@/components/charts/TimingCurveChart';
import { TouchLadderChart } from '@/components/charts/TouchLadderChart';
import { CategoricalBars } from '@/components/charts/CategoricalBars';
import { DepthLadder } from '@/components/charts/DepthLadder';
import { SpellTimeline } from '@/components/charts/SpellTimeline';
import { ReliabilityDiagram } from '@/components/charts/ReliabilityDiagram';
import { RecordBars } from '@/components/charts/RecordBars';

/* eslint-disable @typescript-eslint/no-explicit-any */
function Section({ id, title, about, children }: { id: string; title: string; about: string; children: React.ReactNode }) {
  return (
    <section className="gal-chart" id={id} data-gallery-chart={id}>
      <h2 className="gal-h2">{title}</h2>
      <p className="muted gal-lead">{about}</p>
      {children}
    </section>
  );
}

const spark = (s: { name: string; format: string; points: { date: string; value: number }[] }) => (
  <Sparkline name={s.name} format={s.format as SparkFormat} points={s.points} showData />
);

export function ChartsView() {
  const now = Date.parse('2026-12-17T18:00:00Z');
  const depth = F.depthFixture(now);
  return (
    <div className="page-inner gal-components">
      <h1 className="page-title">Charts</h1>
      <p className="muted gal-lead">
        The chart kit (components/charts): server-rendered SVG marks, HTML labels at the type scale, one summary per chart, arrow-key stepping and a data table
        under each. Fixture data only.
      </p>

      <Section id="sparkline" title="Sparkline" about="Net per share over an edge's life; a watchlist row's 7 days; too few points.">
        <div className="gal-row">
          {spark(F.sparkNet)}
          {spark(F.sparkWatch)}
          {spark(F.sparkCollecting)}
        </div>
      </Section>

      <Section
        id="price-history"
        title="Price history"
        about="One line; several outcomes on one axis; a ladder as two charts (value with its band, chance above each level); collecting; backfilling."
      >
        <PriceHistoryChart {...F.binaryHistory} />
        <PriceHistoryChart {...(F.categoricalHistory as any)} points={[]} />
        <PriceHistoryChart {...(F.ladderHistory as any)} points={[]} />
        <PriceHistoryChart {...F.collectingHistory} />
        <PriceHistoryChart {...F.backfillingHistory} />
      </Section>

      <Section id="distribution" title="Distribution" about="Survival and bucket ladders from the stored gallery records; a ladder with one level.">
        <DistributionChart {...(F.distributionFixture('survival') as any)} />
        <DistributionChart {...(F.distributionFixture('bucket') as any)} />
        <DistributionChart markets={[]} impliedMedian={null} unit="" />
      </Section>

      <Section
        id="timing-curve"
        title="Timing curve"
        about="Cumulative steps, window bars with the quotes' bounds, the median window ringed; the stored two-date record; an unproven board."
      >
        <TimingCurveChart {...(F.timingWide as any)} />
        <TimingCurveChart {...(F.timingFixture() as any)} />
        <TimingCurveChart {...(F.timingUnproven as any)} />
      </Section>

      <Section id="touch-ladder" title="Touch ladder" about="The stored touch record; a board whose low bound is beyond the quoted strikes.">
        <TouchLadderChart {...(F.touchFixture() as any)} />
        <TouchLadderChart {...(F.touchUnresolved as any)} />
      </Section>

      <Section id="categorical-bars" title="Categorical bars" about="The stored categorical record; a 14-outcome field with one one-sided quote.">
        <CategoricalBars outcomes={F.categoricalFixture() as any} />
        <CategoricalBars outcomes={F.categoricalWide as any} />
        <CategoricalBars outcomes={[]} />
      </Section>

      <Section id="depth-ladder" title="Depth ladder" about="Each leg of the priced gallery edge: the levels walked, and the fill.">
        <div className="ck-pair">
          {depth.map((d: any) => (
            <DepthLadder key={d.title} {...d} />
          ))}
        </div>
      </Section>

      <Section id="spell-timeline" title="Spell timeline" about="Seven days of open spells, one still open, one stretch with no scan; never open.">
        <SpellTimeline {...F.spells} />
        <SpellTimeline from={F.spells.from} to={F.spells.to} spells={[]} />
      </Section>

      <Section id="reliability" title="Reliability diagram" about="The calibration page's live bin with the ask; the bins held in the seeded track record.">
        <ReliabilityDiagram {...(F.calibrationReliability(now) as any)} />
        <ReliabilityDiagram {...(F.reliabilityFixture(now) as any)} />
      </Section>

      <Section
        id="record-bars"
        title="Record bars"
        about="Scored per month, guaranteed and statistical apart; from the seeded record world, and a longer hand-written record."
      >
        <RecordBars {...(F.recordFixture(now) as any)} />
        <RecordBars {...(F.recordLong as any)} />
      </Section>
    </div>
  );
}
