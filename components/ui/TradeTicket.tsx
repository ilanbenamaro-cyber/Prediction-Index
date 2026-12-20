// components/ui/TradeTicket.tsx — what to type into Polymarket for one opportunity (plan 10.4): numbered orders with
// limit prices ("Buy 2,061 NO of B at ≤ 0.954") under one plain sentence saying why the legs never all lose (edges,
// PR P1-7), then capital, lock-up, min order, worst case and the fee line; a
// 'below_min_order' edge or signal says so on a neutral chip (R3). Server component.
// `item` is the stored edge or calibration signal; every string comes from lib/detail-view.mjs ticketModel (the 4.2
// buyLines / feeModelLine format functions), so the ticket never computes a new number.
// API kept as <TradeTicket item={…} /> so the Opportunities redesign (PR 5.3) and the detail pages share it.
import { ticketModel } from '@/lib/detail-view.mjs';
import { StateChip } from './StateChip';

/* eslint-disable @typescript-eslint/no-explicit-any */
export function TradeTicket({ item, title = 'Orders' }: { item: any; title?: string }) {
  const t = ticketModel(item);
  return (
    <div className="ticket" data-field="trade-ticket" data-kind={t.kind}>
      <h3 className="ticket-h">{title}</h3>
      {t.why && (
        <p className="ticket-why" data-field="why-line">
          {t.why}
        </p>
      )}
      <ol className="ticket-orders num" data-field="buy-lines">
        {t.orders.map((o, i) => (
          <li key={i} data-field="buy-line">
            {o}
          </li>
        ))}
      </ol>
      {t.held && <p className="ticket-note">{t.held}</p>}
      <dl className="ticket-kv">
        <div>
          <dt>Capital</dt>
          <dd className="num" data-field="ticket-capital">
            {t.capital}
          </dd>
        </div>
        <div>
          <dt>Locked up</dt>
          <dd data-field="ticket-lockup">{t.lockup}</dd>
        </div>
        {t.minOrder && (
          <div>
            <dt>Min order</dt>
            <dd className="num" data-field="ticket-min-order">
              {t.minOrder}
            </dd>
          </div>
        )}
        <div>
          <dt>Worst case</dt>
          <dd data-field="ticket-worst">{t.worst}</dd>
        </div>
      </dl>
      {t.untradable && (
        <p className="ticket-reason">
          <StateChip icon="untradable" field="ticket-untradable">
            {t.untradable}
          </StateChip>
        </p>
      )}
      {t.fee && (
        <p className="ticket-fee" data-field="fee-line">
          {t.fee}
        </p>
      )}
    </div>
  );
}
