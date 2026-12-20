-- 0034_record_counts_fast_down.sql — restore 0024's record_counts() body and drop the four partial indexes.

create or replace function public.record_counts()
returns table (edge_open bigint, calibration_open bigint, not_counted_logged bigint, missing_display bigint,
               counted_anchor_keys text[])
language sql stable security invoker set search_path = ''
as $$
  with sig as (
    select 'edge'::text as kind, e.edge_id as signal_id,
           bool_or(case when x.tradable = 'true'::jsonb and jsonb_typeof(x.net) = 'number'
                        then x.net::float8 >= 1 else false end) as counted
      from public.edge_events e
      left join lateral jsonb_to_record(e.edge) as x(tradable jsonb, net jsonb) on true
     where e.kind in ('opened', 'resized')
     group by e.edge_id
    union all
    select 'calibration'::text, c.signal_id,
           bool_or(case when x.tradable = 'true'::jsonb and x.kind = '"calibration"'::jsonb
                         and jsonb_typeof(x."evPerShare") = 'number' and jsonb_typeof(x.shares) = 'number'
                        then x."evPerShare"::float8 * x.shares::float8 >= 1 else false end)
      from public.calibration_events c
      left join lateral jsonb_to_record(c.signal) as x(tradable jsonb, kind jsonb, "evPerShare" jsonb, shares jsonb) on true
     where c.kind in ('opened', 'resized')
     group by c.signal_id
  ),
  q as (select distinct s.kind, s.signal_id from public.signal_scores s where s.basis = 'qualified'),
  a as (select distinct s.kind, s.signal_id from public.signal_scores s where s.basis = 'anchor')
  select
    (select count(*) from sig where sig.kind = 'edge' and sig.counted
        and not exists (select 1 from q where q.kind = sig.kind and q.signal_id = sig.signal_id))::bigint,
    (select count(*) from sig where sig.kind = 'calibration' and sig.counted
        and not exists (select 1 from q where q.kind = sig.kind and q.signal_id = sig.signal_id))::bigint,
    (select count(*) from sig where not sig.counted)::bigint,
    (select count(*) from public.signal_scores s
      where not exists (select 1 from public.signal_score_display d where d.score_id = s.id))::bigint,
    coalesce((select array_agg(sig.kind || '|' || sig.signal_id order by sig.kind, sig.signal_id)
                from sig join a on a.kind = sig.kind and a.signal_id = sig.signal_id
               where sig.counted), '{}'::text[])
$$;
revoke execute on function public.record_counts() from public, anon, authenticated;
grant execute on function public.record_counts() to service_role;

drop index if exists public.edge_events_signal_ids_idx;
drop index if exists public.edge_events_counted_idx;
drop index if exists public.calibration_events_signal_ids_idx;
drop index if exists public.calibration_events_counted_idx;

notify pgrst, 'reload schema';

delete from public.schema_migrations where version = '0034';
