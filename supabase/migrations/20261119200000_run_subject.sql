-- Human-first approvals (MCP): what a run was about, for display only.
--
-- runs.subject = {"number": <issue or PR number>, "title": <its title>},
-- written by the worker from the issue it fetched or the PR title ingest put
-- in the review job. The approval tools use it to title an action ("Review
-- PR #9: <title>", "Open issue from #4: <title>").
--
-- It is NOT part of the action: payload_hash covers {kind, target, payload}
-- only, the effector never reads runs, and the title is untrusted GitHub text
-- (the MCP server truncates it and shows it as plain text). A missing subject
-- (older runs, hand-queued jobs) only makes the title shorter.
alter table public.runs add column subject jsonb;

comment on column public.runs.subject is
  'Display only: {number, title} of the issue or PR this run was about. Untrusted text; never hashed, never read by the effector.';
