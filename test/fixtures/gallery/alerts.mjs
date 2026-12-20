// test/fixtures/gallery/alerts.mjs — fixture alerts and rules for the UI gallery's alerts pages (plan 6.2). Shaped like
// alert_outbox / alert_rules rows (migration 0033) as lib/alerts/rules.mjs writes them; fixed timestamps, no clock.

const H = (n) => `${'0123456789abcdef'.repeat(4)}`.slice(0, 64 - String(n).length) + String(n);

/** The bell's number on every gallery shell page. */
export const GALLERY_UNREAD = 3;

export const ALERT_ROWS = Object.freeze([
  {
    id: '00000000-0000-4000-8000-000000000001', rule_id: 'r-edge', signal_id: 'e1', signal_kind: 'edge', read_at: null,
    created_at: '2026-12-19T14:47:21Z',
    payload: { v: 1, rule: 'edge', title: 'Fed decision in January?', family: 'exclusive', legs: 3, net: 12.4, annualized: 0.183, shares: 420,
      asOf: '2026-12-19T14:47:02Z', booksSha256: H(1), link: '/edge/e1', event: 'open@2026-12-19T14:47:05.000Z' },
  },
  {
    id: '00000000-0000-4000-8000-000000000002', rule_id: 'r-signal', signal_id: 's1', signal_kind: 'calibration', read_at: null,
    created_at: '2026-12-19T13:02:10Z',
    payload: { v: 1, rule: 'signal', title: 'Will the 10-year yield close above 4.5% on Dec 31?', side: 'NO', evUsd: 3.81, ask: 0.93, shares: 140,
      marketId: '512345', asOf: '2026-12-19T13:01:58Z', booksSha256: H(2), link: '/calibration/512345', event: 'open@2026-12-19T13:02:01.000Z' },
  },
  {
    id: '00000000-0000-4000-8000-000000000003', rule_id: 'r-break', signal_id: 'e2', signal_kind: 'edge', read_at: null,
    created_at: '2026-12-19T09:15:44Z',
    payload: { v: 1, rule: 'order_break', title: 'Starship reaches orbit by …?', family: 'deadline', legs: 2, net: 2.07, annualized: null, shares: 95,
      watched: 'starship-orbit-by', asOf: '2026-12-19T09:15:31Z', booksSha256: H(3), link: '/edge/e2', event: 'open@2026-12-19T09:15:33.000Z' },
  },
  {
    id: '00000000-0000-4000-8000-000000000004', rule_id: 'r-move', signal_id: 'fed-jan', signal_kind: 'market', read_at: '2026-12-18T19:00:00Z',
    created_at: '2026-12-18T18:03:12Z',
    payload: { v: 1, rule: 'move', title: 'Fed decision in January?', outcome: 'No change', from: 0.71, to: 0.62, pp: -9,
      sinceCapture: '2026-12-18T02', asOf: '2026-12-18T18:02:40Z', booksSha256: H(4), link: '/markets?m=fed-jan', event: 'snap@2026-12-18T18' },
  },
  {
    id: '00000000-0000-4000-8000-000000000005', rule_id: 'r-scored', signal_id: 'e0', signal_kind: 'score', read_at: '2026-12-18T12:00:00Z',
    created_at: '2026-12-18T11:00:09Z',
    payload: { v: 1, rule: 'scored', title: 'NBA: Celtics vs. Knicks winner', signalKind: 'edge', status: 'scored', pnl: 4.18, won: true,
      asOf: '2026-12-18T11:00:00Z', booksSha256: H(5), link: '/track-record?kind=guaranteed', event: 'score@812' },
  },
]);

export const RULE_ROWS = Object.freeze([
  { id: '00000000-0000-4000-8000-0000000000a1', kind: 'edge', params: { minNetUsd: 5, minAnnualPct: 4, email: true, telegramChatId: null }, enabled: true, created_at: '2026-12-10T10:00:00Z' },
  { id: '00000000-0000-4000-8000-0000000000a2', kind: 'signal', params: { minEvUsd: 2, email: false, telegramChatId: '123456789' }, enabled: true, created_at: '2026-12-11T10:00:00Z' },
  { id: '00000000-0000-4000-8000-0000000000a3', kind: 'order_break', params: { minNetUsd: 1, email: false, telegramChatId: null }, enabled: true, created_at: '2026-12-12T10:00:00Z' },
  { id: '00000000-0000-4000-8000-0000000000a4', kind: 'move', params: { minPp: 7.5, email: false, telegramChatId: null }, enabled: false, created_at: '2026-12-13T10:00:00Z' },
  { id: '00000000-0000-4000-8000-0000000000a5', kind: 'scored', params: { email: false, telegramChatId: null }, enabled: true, created_at: '2026-12-14T10:00:00Z' },
]);
