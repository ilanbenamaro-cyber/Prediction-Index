-- 0021_signal_scores_down.sql — reverse 0021_signal_scores.sql (drops the table, its indexes and grants).

drop table if exists public.signal_scores;

notify pgrst, 'reload schema';
