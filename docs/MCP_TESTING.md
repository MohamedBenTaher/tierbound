# Testing the tierbound MCP server

This page describes how the MCP server is tested, from the pure functions
up to a full approval against a local stack. It is a companion to
[MCP.md](MCP.md), which describes the tools themselves.

## Levels

| Level | What runs | Where |
| --- | --- | --- |
| Unit | pure functions: references, descriptions, markdown | `supabase/functions/mcp/*.test.ts` |
| Handler | tool handlers against a stand-in Supabase client | `supabase/functions/mcp/**/*.test.ts` |
| End to end | the real functions against a local stack and a fake GitHub | `worker/internal/e2e`, `scripts/test-effector.sh` |

## Running the unit and handler tests

```
deno test --node-modules-dir=none supabase/functions/mcp/
```

No network and no database are needed. The stand-in client
(`fake_supabase.test-helper.ts`) answers the two reads of
`proposed_actions` and records the arguments of every RPC call, so a test
can check what an approval would have sent to `tierbound_decide_action`.

## Fixtures

`fixtures.test-helper.ts` builds action rows: `review(pr)`, `comment(issue)`
and `newIssue(from)`. Each takes overrides, so a test can change the status,
the creation time or the payload without repeating the whole row. Times are
relative to the fixed `NOW`, so ages are stable.

## What the unit tests cover

**References (`refs.test.ts`).** Every form a user can type: ids, list
positions, PR and issue numbers, repository qualifiers, GitHub URLs, and
kind words. Resolving covers the one-match case, not found, ambiguous,
changed (a stale version) and needs-version (a position without its
listing).

**Descriptions (`describe.test.ts`).** Titles, labels, links, summaries,
severity counts, ages, and the flattening of untrusted titles.

**Markdown (`present.test.ts`).** The list and preview text: numbering,
filtering, quoting, the offer to decide, and that ids and hashes stay out
of the human text.

**Results (`results.test.ts`).** The shapes every tool answers with, and
that `guarded` turns thrown errors into refusals.

**Rows (`rows.test.ts`).** The pending and decided reads.

## What the handler tests cover

**Lookup (`lookup.test.ts`).** Turning a reference into one pending action
or into the plain-words reason it cannot be done, including the case of an
action that was already decided.

**Deciding (`tools/decide.test.ts`).** Approving passes the version the
user saw; approving without a version, or a superseded review, is refused
before the database is asked; rejecting needs no version and records the
reason; a refusal from the database is reported; each item of a batch is
decided on its own.

## End-to-end tests

```
supabase start
TIERBOUND_ENV_FILE=.env.local.bak scripts/test-effector.sh
```

These tests sign in as an owner through the local Auth server, call the
tools over HTTP, and check the rows and the posted effects. They need the
local stack; the env file must point at it.

| Area | Checked |
| --- | --- |
| Listing | order, numbering, filtered lists keep their numbers |
| Preview | each kind renders; a stale version is refused |
| Approving | version binding, superseded proposals, double approval |
| Rejecting | reason required, already decided |
| Isolation | another owner sees nothing and decides nothing |

## Adding a test

1. Put pure-function tests next to the module, named `*.test.ts`.
2. Build rows with the fixtures rather than by hand.
3. Assert on what a caller can observe: the returned text, the data block,
   and the RPC arguments, not on internal helpers.
4. Run the whole folder before committing; `deno test` type-checks the
   tests too.
