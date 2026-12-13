// Run: deno test supabase/functions/mcp/
import { comment, newIssue, review } from "./fixtures.test-helper.ts";
import { decidedMatches, parseRef, type Ref, resolve, sameTarget } from "./refs.ts";

const ALL = ["github_pr_review", "github_comment", "github_issue"];

function same(got: unknown, want: unknown, label: string): void {
  const a = JSON.stringify(got);
  const b = JSON.stringify(want);
  if (a !== b) throw new Error(`${label}: got ${a}, want ${b}`);
}

const PARSE: [string, string, Ref | null][] = [
  ["an id", "0F1E2D3C-4B5A-4978-8695-A4B3C2D1E0F9", { by: "id", id: "0f1e2d3c-4b5a-4978-8695-a4b3c2d1e0f9" }],
  ["a bare number", "2", { by: "index", n: 2 }],
  ["item n", "item 3", { by: "index", n: 3 }],
  ["no. n", "no. 12", { by: "index", n: 12 }],
  ["number n", "number 4", { by: "index", n: 4 }],
  ["a PR", "PR #9", { by: "target", kinds: ["github_pr_review"], number: 9 }],
  ["a pull request", "pull request #9", { by: "target", kinds: ["github_pr_review"], number: 9 }],
  ["a review", "review for #9", { by: "target", kinds: ["github_pr_review"], number: 9 }],
  ["a comment", "comment on issue #12", { by: "target", kinds: ["github_comment"], number: 12 }],
  ["a new issue", "new issue from #4", { by: "target", kinds: ["github_issue"], number: 4 }],
  ["a drafted issue", "drafted issue #4", { by: "target", kinds: ["github_issue"], number: 4 }],
  ["a plain issue", "issue #7", { by: "target", kinds: ["github_comment", "github_issue"], number: 7 }],
  ["a bare hash", "#4", { by: "target", kinds: ALL, number: 4 }],
  ["owner/repo#n", "o/r#9", { by: "target", kinds: ALL, number: 9, repo: "o/r" }],
  [
    "a PR url",
    "https://github.com/o/r/pull/31",
    { by: "target", kinds: ["github_pr_review"], number: 31, repo: "o/r" },
  ],
  [
    "an issue url",
    "https://github.com/o/r/issues/8",
    { by: "target", kinds: ["github_comment", "github_issue"], number: 8, repo: "o/r" },
  ],
  ["surrounding space", "  PR #9 \n", { by: "target", kinds: ["github_pr_review"], number: 9 }],
  ["nothing useful", "approve the thing", null],
  ["four digits is not a position", "1234", null],
];

for (const [name, text, want] of PARSE) {
  Deno.test(`parseRef: ${name}`, () => same(parseRef(text), want, text));
}

Deno.test("parseRef: a PR word beats a comment word", () => {
  const r = parseRef("PR comment #5");
  if (r?.by !== "target") throw new Error("not a target ref");
  same(r.kinds, ["github_pr_review"], "kinds");
});

function pending() {
  return [review(9), comment(12), review(10), newIssue(4)];
}

Deno.test("resolve: a target picks the one action it names", () => {
  const rows = pending();
  const r = resolve({ by: "target", kinds: ["github_pr_review"], number: 10 }, undefined, rows, true);
  if (!r.ok || r.row.id !== rows[2].id) throw new Error(`resolved ${JSON.stringify(r)}`);
});

Deno.test("resolve: a target with no match is not_found", () => {
  const r = resolve({ by: "target", kinds: ["github_pr_review"], number: 99 }, undefined, pending(), true);
  same(r.ok ? null : r.reason, "not_found", "reason");
});

Deno.test("resolve: two matches are ambiguous and listed", () => {
  const rows = [review(9), review(9)];
  const r = resolve({ by: "target", kinds: ["github_pr_review"], number: 9 }, undefined, rows, true);
  if (r.ok || r.reason !== "ambiguous" || r.candidates.length !== 2) throw new Error(`got ${JSON.stringify(r)}`);
});

Deno.test("resolve: the repo narrows a target", () => {
  const other = review(9, { target: { repo: "o/other", pr_number: 9, head_sha: "a".repeat(40) } });
  const rows = [review(9), other];
  const r = resolve({ by: "target", kinds: ["github_pr_review"], number: 9, repo: "O/Other" }, undefined, rows, true);
  if (!r.ok || r.row.id !== other.id) throw new Error(`resolved ${JSON.stringify(r)}`);
});

Deno.test("resolve: a version that no longer matches means changed", () => {
  const rows = pending();
  const r = resolve({ by: "target", kinds: ["github_pr_review"], number: 9 }, "f".repeat(64), rows, true);
  same(r.ok ? null : r.reason, "changed", "reason");
});

Deno.test("resolve: the matching version selects the action", () => {
  const rows = pending();
  const r = resolve({ by: "target", kinds: ["github_pr_review"], number: 9 }, rows[0].payload_hash, rows, true);
  if (!r.ok || r.row.id !== rows[0].id) throw new Error(`resolved ${JSON.stringify(r)}`);
});

Deno.test("resolve: a list position needs the listing it came from to decide", () => {
  const r = resolve({ by: "index", n: 2 }, undefined, pending(), true);
  same(r.ok ? null : r.reason, "needs_version", "reason");
});

Deno.test("resolve: a read-only preview may use the current position", () => {
  const rows = pending();
  const r = resolve({ by: "index", n: 2 }, undefined, rows, false);
  if (!r.ok || r.row.id !== rows[1].id) throw new Error(`resolved ${JSON.stringify(r)}`);
});

Deno.test("resolve: a position with its version names the action wherever it moved", () => {
  const rows = pending();
  const seen = rows[3].payload_hash;
  const moved = [rows[3], rows[0], rows[1], rows[2]];
  const r = resolve({ by: "index", n: 4 }, seen, moved, true);
  if (!r.ok || r.row.id !== rows[3].id) throw new Error(`resolved ${JSON.stringify(r)}`);
});

Deno.test("resolve: a position whose version is gone means changed", () => {
  const r = resolve({ by: "index", n: 1 }, "e".repeat(64), pending(), true);
  same(r.ok ? null : r.reason, "changed", "reason");
});

Deno.test("resolve: an id selects exactly that action", () => {
  const rows = pending();
  const r = resolve({ by: "id", id: rows[1].id }, undefined, rows, true);
  if (!r.ok || r.row.id !== rows[1].id) throw new Error(`resolved ${JSON.stringify(r)}`);
});

Deno.test("sameTarget: same kind on the same PR, any repo case", () => {
  const a = review(9);
  const b = review(9, { target: { repo: "O/R", pr_number: 9, head_sha: "c".repeat(40) } });
  if (!sameTarget(a, b)) throw new Error("same PR should match");
  if (sameTarget(a, review(10))) throw new Error("different PR matched");
  if (sameTarget(a, comment(9))) throw new Error("different kind matched");
});

Deno.test("sameTarget: a drafted issue is identified by the issue it came from", () => {
  if (!sameTarget(newIssue(4), newIssue(4))) throw new Error("same source should match");
  if (sameTarget(newIssue(4), newIssue(5))) throw new Error("different source matched");
});

Deno.test("decidedMatches: positions never match decided actions", () => {
  same(decidedMatches({ by: "index", n: 1 }, [review(9, { status: "approved" })]).length, 0, "index");
  same(decidedMatches({ by: "target", kinds: ["github_pr_review"], number: 9 }, [review(9, { status: "approved" })]).length, 1, "target");
});
