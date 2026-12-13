-- Run counts for the approval tools' status line ("12 runs this week: 9
-- proposed, 2 skipped, 1 failed").
--
-- tierbound_run_counts(p_group_by, p_days) counts the caller's runs of the
-- last p_days days, grouped by one runs column. p_group_by is one of
-- 'status', 'agent_id' or 'attempt'; the default is 'status'.
--
-- It is security definer so the count is one aggregate over runs instead of
-- the per-row RLS check; ownership is applied explicitly through the agent's
-- owner, the same rule as the owner_runs policy.
create or replace function public.tierbound_run_counts(
  p_group_by text default 'status',
  p_days int default 7
)
returns table (bucket text, runs bigint)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  return query execute format(
    'select r.%s::text, count(*) from public.runs r'
    ' join public.agents a on a.id = r.agent_id'
    ' where a.owner = (select auth.uid())'
    ' and r.started_at > now() - make_interval(days => $1)'
    ' group by 1 order by 2 desc',
    p_group_by
  ) using p_days;
end;
$$;

comment on function public.tierbound_run_counts(text, int) is
  'Counts the caller''s runs of the last p_days days, grouped by status, agent_id or attempt.';

revoke all on function public.tierbound_run_counts(text, int) from public, anon;
grant execute on function public.tierbound_run_counts(text, int) to authenticated;
