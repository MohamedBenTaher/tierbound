# tierbound MCP server

The MCP server (`supabase/functions/mcp`) is the only place a human approves
anything. Cursor, or any MCP client, signs in through Supabase Auth OAuth 2.1
and calls the tools below as that user. Every query runs through an
RLS-scoped client, so a tool can only see the signed-in owner's agents, runs
and actions; there is no per-tool authorization code to get wrong.

The tools speak in titles and references ("PR #9"), not ids and hashes. Each
reply is markdown for the human plus a second text block holding
`{"tierbound_data": ...}` for the client: action ids, versions and positions.
Clients should show the markdown and keep the data block to themselves.

## Layout

| File | What lives there |
| --- | --- |
| `index.ts` | the server: tool names, input schemas, descriptions, `Deno.serve` |
| `results.ts` | `ok`, `refuse`, `reply`, `guarded` and the data-block entry for one action |
| `rows.ts` | the two reads of `proposed_actions` (pending, decided) |
| `lookup.ts` | turning a human reference into one pending action, or saying why not |
| `refs.ts` | pure: parsing a reference and resolving it against the pending list |
| `describe.ts` | pure: title, kind label, summary and age of one action |
| `present.ts` | pure: the list and preview markdown |
| `render.ts`, `render_review.ts` | the audit view used by `get_action` |
| `tools/list.ts` | `list_pending_actions` |
| `tools/preview.ts` | `preview_action` |
| `tools/decide.ts` | `approve_action` and `reject_action` |
| `tools/get.ts` | `get_action` and `get_run` |

The pure modules have Deno tests: `deno test supabase/functions/mcp/`.

## References

A reference only *selects* an action. What binds an approval is the version
(see below), never the reference.

| Say | Means |
| --- | --- |
| `PR #9`, `pull request #9`, `review for #9` | the review of PR 9 |
| `issue #7` | a comment on issue 7, or a drafted issue from it |
| `comment on issue #12` | the comment drafted for issue 12 |
| `new issue from #4`, `drafted issue #4` | the issue drafted from issue 4 |
| `#4` | any action about 4 |
| `owner/repo#9` | the same, in one repository |
| a GitHub pull or issue URL | the same, with the repository from the URL |
| `2`, `item 2`, `no. 2` | the second row of the latest list |
| an action id | exactly that action |

A word like `PR`, `comment` or `new issue` narrows the kinds; the first
matching word list wins. Two actions that fit one reference are refused as
ambiguous and listed, never guessed.

## Versions

Every action carries its `payload_hash`: sha256 of the canonical
`{kind, target, payload}` envelope. `list_pending_actions` and
`preview_action` return it as `version`. Approving passes the version the
human saw:

- the action must still carry exactly that version, or it is refused as
  *changed* (it was edited, or a newer proposal replaced it);
- `tierbound_decide_action` re-checks the version, the owner and the status
  under a row lock and recomputes the hash itself;
- a list position (`2`) is meaningless without the listing it came from, so
  deciding by position requires the version; only a read-only preview may
  use the current position.

Rejecting does not need a version.

## Tools

### `list_pending_actions`

What is waiting, newest first: title, kind, repository, link, proposing
agent, a one-line summary, and age.

| Argument | |
| --- | --- |
| `kind` (optional) | `review`, `issue` or `comment` (also `pr review`, `new issue`), or a raw kind such as `github_pr_review` |

A filtered list keeps the numbers of the full list, so "approve 3" means the
same thing before and after filtering. At most 200 pending actions are read.

### `preview_action`

One pending action in full, as it will be posted: for a review the body, each
inline comment and each finding; for an issue its title and body; for a
comment its text.

| Argument | |
| --- | --- |
| `ref` | any reference above |
| `version` (optional) | pins the preview to the version the user was shown |

### `approve_action`

Approve one action (`ref` + `version`) or several (`items`, up to 20, each
checked on its own, in order; one refusal does not stop the others). The
older `{action_id, payload_hash}` form still works.

An approval is refused, with the reason in plain words, when:

- no `version` was given (preview it first);
- the reference matches nothing, or more than one pending action;
- the action changed or the list moved since the human looked;
- a newer proposal for the same PR or issue exists;
- the action is already decided.

Only call it when the user explicitly asks to approve.

### `reject_action`

Reject one action with a `reason` (1 to 500 characters). Accepts a reference
or an action id; a position needs its version.

### `get_action`

Audit view by id: raw `kind`, `target` and `payload`, the stored
`payload_hash`, the recomputed hash and the agent's `config_hash`. For
reading an action prefer `preview_action`.

### `get_run`

One run ledger row: status, attempt, error, timestamps and `subject`.

## Errors

Tools answer with `isError` when nothing was decided or the call failed:
refusals carry their reason in the markdown, thrown errors are caught by
`guarded` and returned as `{ok: false, error}`.

## Local use

```
supabase start
supabase functions serve --env-file .env
```

Point the client at `http://127.0.0.1:54321/functions/v1/mcp`. The end-to-end
tests (`scripts/test-effector.sh`) drive these tools against a local stack.

## A session, end to end

The user asks what is waiting. The assistant calls `list_pending_actions`
and shows the markdown:

```
**2 actions waiting for your approval** (newest first)

1. **Review PR #9: tighten the retry loop**
   PR review · o/r · proposed by review-pr (draft) · 10 minutes ago
   1 finding, comment-only (1 major)
   https://github.com/o/r/pull/9
2. **Comment on issue #12: crash on start**
   Comment · o/r · proposed by triage (draft) · 2 hours ago
   https://github.com/o/r/issues/12

Say "preview 1" or "preview PR #9" to read one in full.
```

The user says "show me the first one". The assistant calls
`preview_action` with `ref: "PR #9"`; the markdown ends with
`To decide, say "approve PR #9" or "reject PR #9 because …".` and the data
block carries the `version`.

The user says "approve it". The assistant calls `approve_action` with
`ref: "PR #9"` and the `version` from the preview. If the review was
replaced in the meantime, the answer is a refusal that says so, and the
assistant previews again instead of retrying.

Approving does not post anything by itself. It flips the row to `approved`;
the effector (a separate function holding the GitHub credentials) picks up
approved rows, re-verifies the hash and posts exactly once.

## Adding a tool

1. Write the handler in `tools/` as a function from `(supabase, args)` to a
   `ToolResult`; build answers with `reply` so the human text and the client
   data stay separate.
2. Wrap its registration in `guarded` in `index.ts`, so a thrown error comes
   back as a refusal instead of a 500.
3. Keep rendering in `present.ts` or `describe.ts` (pure, tested) rather than
   in the handler.
4. Add the tool to the table above and to the e2e test that lists the
   server's tools.

## Troubleshooting

**"Nothing waiting for your approval matches …"** The reference named
something that is not pending. List first; if the action is not there it was
already decided, or the proposal was replaced by a newer one for the same PR
or issue.

**"… matches more than one pending action"** Two drafts exist for the same
target. The refusal lists them with their list numbers; say the number from a
fresh list, or the action id.

**"… no longer matches what you saw"** The payload changed after the user
looked. Preview again so the user reads what will actually be posted, then
approve with the new version.

**"… I don't have the listing it came from"** A bare list position was used
to decide. Positions are only valid together with the version returned by
the listing or preview that showed them.

**The tools list is empty after sign-in** The signed-in user owns no agents
yet, or the OAuth client was registered for a different project. RLS hides
other owners' rows silently, so an empty list is the only symptom.

**Approved, but nothing was posted** Approval only marks the row. Check that
the effector is deployed and its webhook secret matches the one the database
sends (see `runbooks/hosted-setup.md`), then look at the row's `status`: it
moves to `posted` once the effector has acted, or `failed` with the error.

## Reference examples

Each row is one way a user might name an action, and what the server does
with it. The list is the pending list newest first.

| The user says | Parsed as | Result |
| --- | --- | --- |
| `PR #9` | review of PR 9 | the one pending review of PR 9, or ambiguous if there are two |
| `pull request #9` | review of PR 9 | same as above |
| `review for #9` | review of PR 9 | same as above |
| `issue #7` | comment or drafted issue about 7 | ambiguous if both exist |
| `comment on issue #12` | comment on issue 12 | the comment drafted for issue 12 |
| `new issue from #4` | drafted issue from issue 4 | the drafted issue |
| `drafted issue #4` | drafted issue from issue 4 | the drafted issue |
| `#4` | anything about 4 | ambiguous if more than one kind is pending for 4 |
| `o/r#9` | anything about 9 in `o/r` | narrowed to that repository |
| `https://github.com/o/r/pull/31` | review of PR 31 in `o/r` | the repository comes from the URL |
| `https://github.com/o/r/issues/12` | comment or drafted issue about 12 | the repository comes from the URL |
| `2` | the second row of the latest list | needs the version of that listing to decide |
| `item 3` | the third row | same as above |
| `no. 12` | the twelfth row | same as above |
| an action id | exactly that action | exact, whatever the list order |

## Reply format

Every human-facing tool answers with two text blocks:

1. Markdown for the human. It never contains action ids or hashes.
2. `{"tierbound_data": ...}` for the client. It carries `action_id`,
   `version` and, for lists, the position `n` and `ref` of each row.

A refusal sets `isError` and explains the reason in the markdown, in words
a person can act on ("Preview it again before deciding").

| Field in the data block | Meaning |
| --- | --- |
| `n` | the row's position in the full pending list |
| `ref` | the shortest reference that names the action |
| `action_id` | the row id, for audit tools |
| `version` | the row's `payload_hash`, to pass back unchanged when approving |

## List output, field by field

| Shown | Source |
| --- | --- |
| title | `runs.subject` (number and title), flattened to one line and cut to 72 characters |
| kind | `github_pr_review` is "PR review", `github_issue` is "New issue", `github_comment` is "Comment" |
| repository | `target.repo` |
| link | the PR, the commented issue, or the issue a drafted issue came from |
| proposed by | the agent's name and tier |
| summary | findings and mode for a review, labels for a drafted issue, the start of the body for a comment |
| findings | counts by severity, reviews only |
| age | minutes, hours or days ago |

## Preview output by kind

**PR review.** The title line, the PR link with the short head sha, the
advisory status, the review body, each inline comment with its path and
line, and each finding with its message, why, and the policy it cites if
any.

**Drafted issue.** The title, the repository, the labels, and the body.

**Comment.** The issue link and the comment text.

**Other kinds.** The raw payload, pretty-printed, with a line saying there
is no readable preview for this kind.

## Decision outcomes

| Outcome | When |
| --- | --- |
| approved | the row was `proposed`, the version matched, and no newer proposal replaces it |
| rejected | the row was `proposed`; a reason is required |
| refused: no version | approving without the version the user saw |
| refused: changed | the version no longer matches the row |
| refused: superseded | a newer proposal for the same target exists |
| refused: already decided | the row is no longer `proposed` |
| refused: ambiguous | the reference names more than one pending action |

## Security notes

- Every read and decision runs as the signed-in user, under RLS.
- The approval is bound to the `payload_hash` the user saw, recomputed
  inside the decide transaction; a reference is only a way to find the row.
- Titles come from GitHub text and are flattened and truncated before they
  are shown.
- The tools never hold GitHub credentials. Only the effector posts.

## FAQ

**Can I approve several actions at once?** Yes, with `items`, up to 20.
Each item is checked and decided on its own, in order.

**Why does approving need a version, but rejecting does not?** Approving
posts something; it must be exactly what the user read. Rejecting only
records that the user does not want it.

**Why do filtered lists keep their numbers?** So "approve 3" means the
same action before and after filtering.

**What happens to an action that is replaced by a newer proposal?** It
stays pending but can no longer be approved; the newer one can.

**Can a client use the old `{action_id, payload_hash}` form?** Yes, it is
still accepted.
