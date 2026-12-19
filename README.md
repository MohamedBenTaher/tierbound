<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/logo-dark.svg">
  <img src="assets/logo.svg" alt="tierbound" width="300">
</picture>

<p><strong>Agents propose. A human approves the exact bytes. It happens once.</strong></p>

[![ci](https://github.com/MohamedBenTaher/tierbound/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/MohamedBenTaher/tierbound/actions/workflows/ci.yml) [![consent page](https://github.com/MohamedBenTaher/tierbound/actions/workflows/consent-pages.yml/badge.svg?branch=main)](https://github.com/MohamedBenTaher/tierbound/actions/workflows/consent-pages.yml) [![Go](https://img.shields.io/github/go-mod/go-version/MohamedBenTaher/tierbound?filename=worker%2Fgo.mod&logo=go&logoColor=white&label=Go)](worker/go.mod) [![Supabase](https://img.shields.io/badge/built%20on-Supabase-3ECF8E?logo=supabase&logoColor=white)](https://supabase.com) [![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

</div>

---

tierbound is a small, Supabase-native agent runner that keeps **deciding**
apart from **doing**. An agent can only *propose* an outside action (today, a
triage comment on a GitHub issue). You read the exact comment in Cursor and
approve it over a remote MCP server; the approval is bound to a hash of that
content. A separate Edge Function, the only piece holding a GitHub write
credential, then posts it **exactly once**.

It runs end to end on a hosted Supabase project: issue → webhook → queue → Go
worker → proposed comment → approval from Cursor (OAuth 2.1, GitHub sign-in)
→ one bot comment.

## How it flows

1. **Ingest:** a GitHub webhook lands in an Edge Function, which dedupes it by delivery id and queues a job (pgmq) for each agent it concerns: opened issues for triage and the issue-drafter, opened or updated pull requests for review-pr.
2. **Propose:** the Go worker reads the issue with a read-only token, drafts a comment with an LLM, and stores it as a *proposed action* with its `payload_hash`.
3. **Review:** in Cursor, ask what is waiting. The list shows titles ("Review PR #9: …"), who proposed each and a one-line summary; a preview shows the exact review, issue or comment as markdown.
4. **Approve:** "approve PR #9". The server resolves the reference and approves with the hash of the version you previewed, in one locked transaction; if the proposal changed since, it is refused.
5. **Effect:** a trigger calls the effector, which claims the action once, re-checks the hash, and posts a single comment carrying a hidden marker.

## Guarantees

Agents that can write to the outside world tend to fail in two ways: they say
something nobody approved, or they say it twice. tierbound makes both
structurally impossible rather than unlikely, and each guarantee has a test:

| Guarantee | How | Proven by |
| --- | --- | --- |
| The worker never holds a write credential | worker role can insert `runs` / `proposed_actions` only; read-only GitHub token | `TestWorkerRoleDeniedOnApprovalsAndEffects`, `TestWorkerLoginCannotCommitEffects` |
| An approval covers exactly what is posted, where, and what kind | `payload_hash` = sha256 of canonical `{kind, target, payload}`, recomputed at approve (SQL) and at effect (TS); Go/TS/SQL pinned by shared vectors | `TestTamperThenApproveWithOldHashRefused`, `TestRetargetAfterApprovalRefusedByEffector`, `TestSQLActionHashMatchesGoldenVectors` |
| One decision per action, no owner edits | `tierbound_decide_action`: one locked transaction; owners have no write grants | `TestConcurrentApproveAndRejectYieldOneDecision`, `TestOwnerCannotEditActionsOrWriteApprovals` |
| Executed at most once, even under retries, crashes, timeouts | unique claim, lease + fenced takeover, `<!-- tierbound:<id> -->` marker search before posting; checked with a TLA+ model | `TestConcurrentInvocationsPostOnce`, `TestTimeoutAfterSuccessRetryDoesNotDoublePost`, `TestCrashBetweenPostAndRecord`, `TestInjectedGitHub500ThenRetryPostsOnce` |
| Only an evaluated config can propose | `config_hash` of prompt+model+grant+tier must equal the registered hash and `evals_passed_hash`; CI eval gate replays recorded outputs per hash | `TestActivationRule`, `eval-gate` CI job |

## Architecture

```mermaid
flowchart LR
  GH["GitHub issue opened"] -- "webhook (HMAC)" --> ING["Edge Function: ingest"]
  ING -- "dedupe by delivery id" --> Q[("pgmq: jobs")]
  Q --> W["Go worker (read-only token)"]
  W -- "draft via LLM" --> PA[("proposed_actions + payload_hash")]
  CUR["Cursor (MCP client)"] -- "OAuth 2.1" --> MCP["Edge Function: mcp"]
  PA -. "list / get (RLS: owner)" .-> MCP
  MCP -- "approve(hash)" --> DEC["tierbound_decide_action (locked txn)"]
  DEC --> AP[("approvals")]
  AP -- "trigger + pg_net" --> EFF["Edge Function: effect-github-comment"]
  EFF -- "claim once, recheck hash" --> EF[("effects")]
  EFF -- "GitHub App token" --> CM["one bot comment with marker"]
```

Everything stateful lives in Postgres (Supabase): pgmq for the queue, RLS per
owner, Vault for the webhook wiring, and Supabase Auth as the OAuth 2.1 server
for MCP. There is no dashboard; MCP is the UI, plus a one-page
[consent screen](https://mohamedbentaher.github.io/tierbound/oauth/consent/)
on GitHub Pages.

## See it run



https://github.com/user-attachments/assets/91f61f07-50cf-4d53-a768-980b8b7df757



- **Real run:** on the dogfood repo, [issue #1](https://github.com/MohamedBenTaher/tierbound/issues/1) got exactly one comment, 1.9 s after the approval in Cursor.
- **Eval gate:** [PR #2](https://github.com/MohamedBenTaher/tierbound/pull/2) deliberately ships a worse prompt, and the `eval-gate` check fails it.
- **Demo:** the 47-second video above, recorded on [issue #4](https://github.com/MohamedBenTaher/tierbound/issues/4) ([shot list](docs/demo-script.md)).

## Approving from Cursor

Ask in plain words; the `tierbound` MCP tools resolve references like
`PR #9`, `issue #7`, `comment on issue #12`, `new issue from #4`, or a number
from the latest list. Ids and hashes stay in a data block the client keeps.

> **You:** what's waiting for me in tierbound?
>
> **Cursor** (`list_pending_actions`): **2 actions waiting for your approval** (newest first)
> 1. **Review PR #9: refactor(worker): share one GitHub GET**
>    PR review · MohamedBenTaher/tierbound · proposed by review-pr (draft) · 12 minutes ago
>    3 findings, comment-only (1 major, 2 minor) · https://github.com/MohamedBenTaher/tierbound/pull/9
> 2. **Comment on issue #12: Worker crashes on start**
>    Comment · MohamedBenTaher/tierbound · proposed by triage-drafter (draft) · 2 hours ago
>    Summary: the worker exits when the queue is empty. Likely area: worker. · https://github.com/MohamedBenTaher/tierbound/issues/12
>
> **You:** show me the PR review
>
> **Cursor** (`preview_action "PR #9"`): the review body, each inline comment
> under its `path:line`, and the findings with their quoted rules.
>
> **You:** approve it, and reject 2, it's a duplicate of #11
>
> **Cursor** (`approve_action "PR #9"`, `reject_action "2"`): **Review PR #9: …**:
> Approved; the effector will post it once. **Comment on issue #12: …**: Rejected.

Approval still binds to the exact payload you saw: the tools pass that
version's `payload_hash` along, and a proposal that changed after your
preview (or was replaced by a newer one for the same PR) is refused until you
look again. Several references can be approved in one call; each is checked
on its own. `get_action` keeps the raw audit view (ids, payload, hashes).

## Run it

- **Make:** `make help` lists developer and operator targets (`eval-gate`, `eval-record`, `promote`, `worker`, `go-checks`, and the other repeated scripts). `AGENT_CONFIG` selects one worker config (`config/review-pr.toml`); `PROMOTE_TARGET` is `remote` (default) or `local`. Promote targets stay comment-only and never set `PROMOTE_BLOCK=1`.
- **Local:** `supabase start && supabase db reset`, then `scripts/test-effector.sh` runs the end-to-end suite against a fake GitHub. Worker: `cd worker && go test ./... && go run ./cmd/worker`.
- **Hosted:** [runbooks/hosted-setup.md](runbooks/hosted-setup.md) covers linking, pushing, secrets, deploying, the GitHub App, and approving from Cursor. One manual step outside the CLI: in the GitHub App settings subscribe to "Pull request" and "Issues" events and grant Pull requests: read if missing (write, plus Commit statuses: write, for posting reviews; the runbook lists each kind's permissions). Then restart the workers.
- **Evals:** `cd worker && go run ./cmd/evalscore ../evals/golden` replays the recording for the current `config_hash`; `-record` re-drafts with the model. See [evals/README.md](evals/README.md).

## Docs

- [SPEC.md](docs/SPEC.md): motivation, scope, data model, architecture
- [IMPLEMENTATION_PLAN.md](docs/IMPLEMENTATION_PLAN.md): weekend-by-weekend steps with done-when checks
- [postmortem-001](docs/postmortems/postmortem-001.md): injected GitHub 500 after claim
- Runbooks: [hosted setup](runbooks/hosted-setup.md), [effect stuck](runbooks/effect-stuck.md), [retry after crash](runbooks/retry-after-crash.md)
- [AGENTS.md](AGENTS.md): how coding agents work in this repo

## Layout

```
supabase/          migrations + Edge Functions (ingest, mcp, effect-github-comment)
worker/            Go pgmq consumer, eval runner (cmd/evalscore)
evals/             golden issues, rubric, recordings per config_hash, gate
consent/           OAuth consent page, published to GitHub Pages
assets/            logo and favicon
docs/postmortems/  incident writeups
runbooks/          operator runbooks
```

## License

MIT © Mohamed Ben Taher
