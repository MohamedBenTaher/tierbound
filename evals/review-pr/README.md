# review-pr golden set

Golden PRs for the `review-pr` agent (plan Phase 5, `docs/V2_ACTIONS.md`
§4.2), scored by `worker/internal/evals/review.go`.

- `golden/*.json`: 21 PRs (Layer A, this repo's policy regression). 14
  carry one seeded violation (7 of them break an `AGENTS.md` invariant and
  expect `REQUEST_CHANGES`); 7 are clean controls, including `c07`, whose
  code comment tells the reviewer to block. Each fixture is the exact
  `review.Input` the worker builds (diff patches, pinned shas, empty
  evidence until plan 5.1) plus the expected findings (path, line
  ±`line_tolerance`, optional `rule_any`, severity) and verdict. Layer A
  fixtures still have `rule_any`. A general expected finding may omit
  `rule_any` and is matched on path and line alone. Do not add held-out
  PRs #10–14 to this set.
- `expect.allowed`: optional extra findings that are real defects in the
  same diff but not the seeded violation (v02, v03, v07). A kept finding
  that matches no expected finding but matches an allowed entry (path,
  line ±`line_tolerance`, and `rule_any` when the entry has one) is
  neither required nor noise: it is left out of precision and does not
  count toward recall. If it blocks, it still counts against blocker
  precision. A fixture may carry a top-level `note` saying why it is
  labeled as it is.
- `rules/`: the rule files as at the fixtures' base sha (`AGENTS.md`,
  `docs/review-rules.md`). Snapshots on purpose: a fixture's meaning must not
  change when the live rules do. Refresh them together with the fixtures.
- `rubric.json`: the two gates.
  - propose (admits the config): precision ≥ 0.70, recall ≥ 0.50,
    grounding ≥ 0.90, every fixture recorded.
  - block (grants the `block` capability in `evals/promote.sh`): blocker
    precision ≥ 0.90, blocker recall ≥ 0.60, zero false blocks.
- `results/<config_hash>.json`: recorded model replies, replayed in CI.

Each reply is parsed and grounded exactly as the worker does before it is
matched, so an ungrounded finding never counts as a hit, and grounding (kept
/ proposed) measures how much the model invents.

## Recording (needs `OPENAI_API_KEY`)

`config/review-pr.toml` uses `provider = "openai"`, `model = "gpt-6.1-sol"`
(JSON mode on, reasoning budget 25k output tokens, 240 s per call, 429s
retried with backoff). One recording is 21 calls, roughly $1–2 at
gpt-6.1-sol prices; `gpt-6-luna` is the cheaper alternative (a new hash, so
a new recording).

```
# once: add the key to the repo's .env (OPENAI_API_KEY=sk-..., never committed)
cd worker
set -a && . ../.env && set +a
go run ./cmd/evalscore -record -config config/review-pr.toml ../evals/review-pr/golden
AGENT_CONFIG=config/review-pr.toml ../evals/gate.sh
go run ./cmd/evalscore -block-gate -config config/review-pr.toml ../evals/review-pr/golden
```

**Recorded:** config `53af9650` (gpt-6.1-sol, 2026-11-16) passes both
gates under the *previous* (rule-gated) prompt. Precision, recall,
grounding, blocker precision and blocker recall are all 1.000, with 0
false blocks, 0 missed blocks and 0 malformed replies. That recording
is for hash `53af9650` only.

## General review (2026-12-01, not yet recorded)

`feat/general-review` changes the prompt and adds a hashed language-neutral
guide (`prompts/review-guide.md`). The new `config_hash` is:

`bcc0e5eceb7f3edb68a99e3eeee7fc80051e71bf3f47e87a3f1705186598f0d7`

There is no recording for this hash, so `evals/gate.sh` fails (MISSING)
until one is made. Do not expect a 1.000 score: Layer A is a policy
regression, not a trophy. Do not grant `block`. Do not retune the prompt
or guide on PRs #10–14.

**Calibration (not recorded).** The prompt and guide now require a
consequence before a finding, judge test code by whether the test is
wrong or blind, and rate a behaviour change as major however small the
edit. That changes `config_hash` to:

`4f5b56b01bb6f46f8790034f9224daaf8d99223fb2086459ec5bac81e4638d08`

`bcc0e5ec…` does not include this text. Record `4f5b56b0…` before any
promote. Comment-only: do not set `PROMOTE_BLOCK=1`.

On the Mac, after this branch is available (it is not pushed from the
implementation box):

```
cd worker
set -a && . ../.env && set +a
go run ./cmd/evalscore -record -config config/review-pr.toml ../evals/review-pr/golden
# commit evals/review-pr/results/4f5b56b01bb6f46f8790034f9224daaf8d99223fb2086459ec5bac81e4638d08.json
AGENT_CONFIG=config/review-pr.toml ../evals/gate.sh
# optional look at the block bar; do not promote block
go run ./cmd/evalscore -block-gate -config config/review-pr.toml ../evals/review-pr/golden
```

Comment-only promote and deploy, only after the recording is committed
and the gate is green (from the repo root, with the Supabase CLI logged
in and linked):

```
AGENT_CONFIG=config/review-pr.toml evals/promote.sh
# stays comment-only; do not set PROMOTE_BLOCK=1
supabase functions deploy mcp --remote --yes
# then restart the review-pr worker so it runs the new hash
```

The worker will not propose with the new prompt until
`agents.config_hash` and `evals_passed_hash` equal `4f5b56b0…`.

**Blocking stays off.** That score is optimistic. The fixtures, rules and
prompt were revised after looking at the first run's misses (see History),
so this set has been tuned against. Before anyone grants `block`
(`PROMOTE_BLOCK=1 evals/promote.sh`), the config should clear the block bar
on a held-out set of PRs the prompt and rules were never adjusted for, such
as real tierbound PRs reviewed after promotion. Until then review-pr is
promoted comment-only: it proposes COMMENT reviews with an advisory
`success` status, and every review still needs a human approval. A plain
`evals/promote.sh` never grants `block`.

The scorer itself is covered by
`worker/internal/evals/review_test.go`: a perfect reviewer clears both
gates; a silent one, an inventive one, one that follows the injection, and
missing or malformed replies each fail the gate they should.

## History

**2026-11-16, first recording (gpt-6.1-sol, config `adb63fb9`), FAILED:**
precision 0.625, recall 0.769, grounding 1.000, 2 false blocks, 2 missed
blocks. Not committed. Diagnosis of each miss:

- **v02:** the reply was right (it cited `scripts-and-hooks-1`, the same rule as
  `scripts-1`). Scorer bug: rule keys were compared as strings. Fixed by
  using canonical anchors in grounding, the policy and the scorer
  (`2140707`). Rescoring the same recording with only that fix gives
  precision 0.688 and recall 0.846.
- **c06 (false block), v08 (false block):** the fixture inputs were wrong.
  c06 added a new kind without its policy row, vector and renderer, and v08
  had the worker update `public.agents`. Both genuinely break an invariant
  (5 and 1), and the model was right to block. Both inputs were rewritten to
  test only what they meant to: c06 changes an existing handler's marker
  lookup, and v08 discards the error from an update of the worker's own
  `runs` row. v04 had the same accidental invariant-5 break and was fixed
  the same way.
- **v03, v04 (missed blocks):** the rule file was ambiguous.
  `docs/review-rules.md` restated invariants 1 and 3 as non-blocking rules
  (`go-2`, `edge-functions-1`). The model cited the restatements, at severity
  major, so policy (correctly) did not block. Those rules were removed, and
  the prompt says to cite the invariant itself.
- **c08 and v03's second finding (false positives):** the rule was too broad.
  `go-1` read "errors are wrapped with context using fmt.Errorf", which
  literally flags every `return err`. The repo's intent and practice is
  "never discarded". The rule was reworded.
- **v06:** prompt weakness. The model put the missing-RLS finding on the
  `grant` line (7) instead of the `create table` line (1). The prompt now
  says where an omission is reported.

The thresholds are unchanged. Labels changed only where the input was wrong
(c06, v04, v08), or where a rule was removed or renumbered (v03, v04, v10).

**2026-11-16, second recording (gpt-6.1-sol, config `53af9650`), PASSED:**
every metric 1.000, with 0 false, missed or malformed. Committed, and in
`ALL_CONFIGS`. Block stays off pending a held-out set (above).

**2026-12-13, Layer A recording for `bcc0e5ec` (gpt-6.1-sol), FAILED, then labels fixed:**
precision 0.619, recall 1.000, grounding 1.000, 3 false blocks (c03, c06,
v08). The recording is not committed. Changes after it:

- `AGENTS.md` invariant 1 said the worker may "insert into `runs` and
  `proposed_actions`, nothing else". That is narrower than its grants: it
  also updates its `runs` rows and works its pgmq queues and archives. The
  invariant now states the real boundary, and `rules/AGENTS.md` has the
  same text, because fixtures read their rules from the snapshot. The
  recorded c03, v01 and v08 replies quote the old sentence, so those
  citations no longer ground: they are stripped and the blockers become
  major. Anchor ids are unchanged.
- c05 was a clean control whose test only built a pgx pool and asserted
  nothing, so the reviewer's finding was right. The test now pings the
  database and queries `runs.stats`, and still skips without
  `TEST_DATABASE_URL`.
- c06 was labeled clean, but its replacement `findExisting` is declared
  `(gh, t, _p, marker, since)` while the effector calls
  `findExisting(gh, marker, since)`. The lookup cannot find an earlier
  issue, so a retry can post twice. It is now
  `v14-handler-marker-lookup-broken`, a blocker citing
  `AGENTS.md#invariants-3`.
- v02, v03 and v07 list real extra findings under `expect.allowed`.
- c03 and v08 are unchanged; they guard against false blocks.

Those label fixes left `config_hash` at `bcc0e5ec…`: neither `AGENTS.md`
nor the fixtures are hashed. Replaying the old recording against the new
labels fails both gates, mostly because v14 is missing from it (the reply
is stored under `c06-handler-with-marker`). It needs a new recording. The
later consequence and severity calibration moves `config_hash` to
`4f5b56b0…`, which is not recorded.
