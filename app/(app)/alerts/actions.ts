'use server';
// app/(app)/alerts/actions.ts — the /alerts mutations as Server Actions behind plain <form>s (no client JS): mark read,
// mark all read, add / edit / pause / resume / delete a rule. Each verifies the caller with the LIVE getUser() check
// (fail-closed, as app/(app)/actions.ts) and writes through the cookie-bound user client, so RLS (migration 0033) is
// the guard; lib/alerts/inbox.mjs validates ids and params first. The outcome travels in the URL (/alerts?done=… or
// ?e=…, D31: state in the URL) and the page words it (lib/alerts-format.mjs pageNotice); raw DB text never reaches the page.
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { createClient } from '@/lib/supabase/server';
import { safeError } from '@/lib/safe-error.mjs';
import { markRead, markAllRead, createRule, updateRuleParams, setRuleEnabled, deleteRule, AlertsError } from '@/lib/alerts/inbox.mjs';

const PATH = '/alerts';
const FIELDS = ['minNetUsd', 'minAnnualPct', 'minEvUsd', 'minPp', 'email', 'telegramChatId'] as const;
const KNOWN_CODES = new Set(['bad_id', 'bad_kind', 'bad_params', 'too_many', 'not_found', 'no_table']);

type Sb = Awaited<ReturnType<typeof createClient>>;

const str = (fd: FormData, k: string): string => {
  const v = fd.get(k);
  return typeof v === 'string' ? v : '';
};

function fieldsOf(fd: FormData): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of FIELDS) {
    const v = fd.get(k);
    if (typeof v === 'string') out[k] = v;
  }
  return out;
}

/** Run one mutation for the verified user, then go back to /alerts with the outcome in the URL. */
async function act(context: string, doneCode: string, fn: (sb: Sb, uid: string) => Promise<void>, anchor = ''): Promise<never> {
  let target = `${PATH}?done=${doneCode}${anchor}`;
  try {
    const sb = await createClient();
    const { data, error } = await sb.auth.getUser();
    if (error || !data?.user) {
      target = `${PATH}?e=auth`;
    } else {
      await fn(sb, data.user.id);
      revalidatePath(PATH);
    }
  } catch (e) {
    const code = e instanceof AlertsError && KNOWN_CODES.has(e.code) ? e.code : null;
    if (code) target = `${PATH}?e=${code}`;
    else target = `${PATH}?e=failed&ref=${safeError(e, `alerts ${context}`).ref}`;
  }
  redirect(target);
}

export async function markAlertRead(fd: FormData): Promise<void> {
  await act('markRead', 'read', (sb) => markRead(sb, str(fd, 'id')), '#inbox');
}

export async function markAllAlertsRead(): Promise<void> {
  await act('markAllRead', 'all_read', (sb) => markAllRead(sb), '#inbox');
}

export async function addAlertRule(fd: FormData): Promise<void> {
  await act('createRule', 'added', (sb, uid) => createRule(sb, uid, str(fd, 'kind'), fieldsOf(fd)), '#rules');
}

export async function editAlertRule(fd: FormData): Promise<void> {
  await act('updateRule', 'saved', (sb) => updateRuleParams(sb, str(fd, 'id'), fieldsOf(fd)), '#rules');
}

export async function toggleAlertRule(fd: FormData): Promise<void> {
  const on = str(fd, 'enabled') === 'true';
  await act('toggleRule', on ? 'resumed' : 'paused', (sb) => setRuleEnabled(sb, str(fd, 'id'), on), '#rules');
}

export async function deleteAlertRule(fd: FormData): Promise<void> {
  await act('deleteRule', 'deleted', (sb) => deleteRule(sb, str(fd, 'id')), '#rules');
}
