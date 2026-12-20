// components/alerts/AlertRules.tsx — the rule editor (plan 6.2): the user's rules (what each watches, how it is
// delivered, paused or on) with edit / pause / resume / delete, then one small form per rule type to add a rule. All
// plain <form>s on Server Actions inside native <details> disclosures: no client JS, keyboard-operable everywhere.
// Delivery options appear only for channels this server has a key for (email / Telegram are dormant until then, O7).
import { addAlertRule, editAlertRule, toggleAlertRule, deleteAlertRule } from '@/app/(app)/alerts/actions';
import { StateChip } from '@/components/ui/StateChip';
import { fmtNum } from '@/lib/fmt.mjs';
import { RULE_KINDS, PARAM_SPECS, MAX_RULES_PER_USER } from '@/lib/alerts/rules.mjs';
import { RULE_KIND_LABEL, RULE_KIND_HELP, type ruleRows } from '@/lib/alerts-format.mjs';

export type RuleRow = ReturnType<typeof ruleRows>[number];
export interface Channels {
  email: boolean;
  telegram: boolean;
}

type Kind = (typeof RULE_KINDS)[number];

const FIELD: Record<string, { label: string; unit: string; step: string }> = {
  minNetUsd: { label: 'Net profit at least', unit: 'USD', step: '0.01' },
  minAnnualPct: { label: 'Annualized at least', unit: '%/yr', step: '0.1' },
  minEvUsd: { label: 'Expected profit at least', unit: 'USD', step: '0.01' },
  minPp: { label: 'Move of at least', unit: 'points', step: '0.1' },
};

function Fields({ kind, idPrefix, params, channels }: { kind: Kind; idPrefix: string; params?: Record<string, unknown>; channels: Channels }) {
  const spec = (PARAM_SPECS as unknown as Record<string, Record<string, { min: number; max: number; default: number }>>)[kind];
  return (
    <>
      {Object.entries(spec).map(([name, s]) => {
        const f = FIELD[name];
        const id = `${idPrefix}-${name}`;
        const value = params && params[name] != null ? String(params[name]) : String(s.default);
        return (
          <div className="rule-field" key={name}>
            <label htmlFor={id}>{f.label}</label>
            <div className="rule-input">
              <input
                id={id}
                name={name}
                type="number"
                inputMode="decimal"
                min={s.min}
                max={s.max}
                step={f.step}
                defaultValue={value}
                required
                aria-describedby={`${id}-range`}
              />
              <span className="rule-unit">{f.unit}</span>
            </div>
            <span className="rule-range" id={`${id}-range`}>
              From {fmtNum(s.min, { digits: Number.isInteger(s.min) ? 0 : 1 })} to {fmtNum(s.max)}
            </span>
          </div>
        );
      })}
      {(channels.email || channels.telegram) && (
        <fieldset className="rule-delivery">
          <legend>Also send to</legend>
          {channels.email && (
            <label className="rule-check">
              <input type="checkbox" name="email" defaultChecked={params?.email === true} /> My account email
            </label>
          )}
          {channels.telegram && (
            <div className="rule-field">
              <label htmlFor={`${idPrefix}-tg`}>Telegram chat ID</label>
              <input
                id={`${idPrefix}-tg`}
                name="telegramChatId"
                type="text"
                inputMode="numeric"
                pattern="-?[0-9]{1,20}"
                defaultValue={typeof params?.telegramChatId === 'string' ? params.telegramChatId : ''}
              />
            </div>
          )}
        </fieldset>
      )}
    </>
  );
}

export function AlertRules({ rules, channels }: { rules: RuleRow[]; channels: Channels }) {
  const atCap = rules.length >= MAX_RULES_PER_USER;
  return (
    <section className="alerts-rules" id="rules" aria-labelledby="rules-title" data-field="alert-rules">
      <div className="alerts-section-head">
        <h2 className="alerts-h2" id="rules-title">
          Rules
          <span className="alerts-count">
            {rules.length} of {MAX_RULES_PER_USER}
          </span>
        </h2>
      </div>
      <p className="alerts-note" data-field="alerts-delivery-note">
        {channels.email || channels.telegram
          ? 'Alerts arrive in your inbox here. A rule can also send them on; each is re-checked against the live book first.'
          : 'Alerts arrive in your inbox here and on the bell in the top bar.'}
      </p>
      {rules.length > 0 && (
        <ul className="rule-list">
          {rules.map((r) => (
            <li key={r.id} className={`rule-row${r.enabled ? '' : ' is-paused'}`} data-field="rule-row">
              <div className="rule-row-head">
                <h3 className="rule-title">{r.label}</h3>
                {!r.enabled && (
                  <StateChip icon="pending" field="rule-paused">
                    Paused
                  </StateChip>
                )}
              </div>
              <p className="rule-summary">{r.summary}</p>
              <p className="rule-meta">{r.delivery}</p>
              <div className="rule-actions">
                {r.kind !== 'scored' || channels.email || channels.telegram ? (
                  <details className="rule-edit">
                    <summary className="btn btn-quiet">Edit</summary>
                    <form action={editAlertRule} className="rule-form" data-field="rule-edit-form">
                      <input type="hidden" name="id" value={r.id} />
                      <Fields kind={r.kind as Kind} idPrefix={`edit-${r.id}`} params={r.params} channels={channels} />
                      <button className="btn btn-neutral" type="submit">
                        Save rule
                      </button>
                    </form>
                  </details>
                ) : null}
                <form action={toggleAlertRule}>
                  <input type="hidden" name="id" value={r.id} />
                  <input type="hidden" name="enabled" value={r.enabled ? 'false' : 'true'} />
                  <button className="btn btn-quiet" type="submit" data-field="rule-toggle">
                    {r.enabled ? 'Pause' : 'Resume'}
                  </button>
                </form>
                <form action={deleteAlertRule}>
                  <input type="hidden" name="id" value={r.id} />
                  <button className="btn btn-danger" type="submit" data-field="rule-delete">
                    Delete
                  </button>
                </form>
              </div>
            </li>
          ))}
        </ul>
      )}
      <h3 className="alerts-h3">Add a rule</h3>
      {atCap ? (
        <p className="alerts-note">You have the maximum of {MAX_RULES_PER_USER} rules. Delete one to add another.</p>
      ) : (
        <div className="rule-add" data-field="rule-add">
          {RULE_KINDS.map((k) => (
            <details key={k} className="rule-add-item" data-field={`rule-add-${k}`}>
              <summary className="rule-add-summary">{(RULE_KIND_LABEL as Record<string, string>)[k]}</summary>
              <form action={addAlertRule} className="rule-form">
                <p className="rule-help">{(RULE_KIND_HELP as Record<string, string>)[k]}</p>
                <input type="hidden" name="kind" value={k} />
                <Fields kind={k} idPrefix={`add-${k}`} channels={channels} />
                <button className="btn btn-neutral" type="submit">
                  Add rule
                </button>
              </form>
            </details>
          ))}
        </div>
      )}
    </section>
  );
}
