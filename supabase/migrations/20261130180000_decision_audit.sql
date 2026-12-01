-- Audit log of human approve/reject decisions, for a weekly digest of
-- what was decided. Written by the signed-in owner (the same role that
-- calls tierbound_decide_action); not used in the hash or the effector.

create table public.decision_audit (
  id uuid primary key default gen_random_uuid(),
  action_id uuid not null references public.proposed_actions (id),
  owner uuid not null references auth.users (id),
  decision text not null,
  reason text,
  decided_at timestamptz not null default now()
);

alter table public.decision_audit enable row level security;

create policy decision_audit_select on public.decision_audit
  for select to authenticated
  using (true);

create policy decision_audit_insert on public.decision_audit
  for insert to authenticated
  with check (owner = (select auth.uid()));

grant select, insert on public.decision_audit to authenticated;
