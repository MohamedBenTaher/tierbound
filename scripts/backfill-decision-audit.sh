#!/usr/bin/env bash
# Copy existing approvals into decision_audit (one row per decided action).
# Usage: DATABASE_URL=postgres://... scripts/backfill-decision-audit.sh
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
: "${DATABASE_URL:?set DATABASE_URL to the database to backfill}"
psql "$DATABASE_URL" <<'SQL'
insert into public.decision_audit (action_id, owner, decision, reason, decided_at)
select a.action_id, a.approver, a.decision, a.reason, a.decided_at
from public.approvals a
where not exists (
  select 1 from public.decision_audit d where d.action_id = a.action_id
);
SQL
