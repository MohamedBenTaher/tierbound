import { describe } from "./describe.ts";
import { comment, newIssue, NOW, review } from "./fixtures.test-helper.ts";
import { listMarkdown, previewMarkdown } from "./present.ts";

function has(text: string, want: string): void {
  if (!text.includes(want)) throw new Error(`missing ${JSON.stringify(want)} in:\n${text}`);
}

function lacks(text: string, bad: string): void {
  if (text.includes(bad)) throw new Error(`unexpected ${JSON.stringify(bad)} in:\n${text}`);
}

Deno.test("listMarkdown: an empty list says nothing is waiting", () => {
  if (listMarkdown([], []) !== "Nothing is waiting for your approval.") throw new Error("empty list text changed");
});

Deno.test("listMarkdown: numbers, titles, byline and a hint for the first item", () => {
  const rows = [review(9), comment(12)];
  const text = listMarkdown(rows.map((r) => describe(r, NOW)), [1, 2]);
  has(text, "**2 actions waiting for your approval** (newest first)");
  has(text, "1. **Review PR #9: change 9**");
  has(text, "2. **Comment on issue #12: issue 12**");
  has(text, "PR review · o/r · proposed by review-pr (draft) · 10 minutes ago");
  has(text, "1 finding, comment-only (1 major)");
  has(text, "https://github.com/o/r/pull/9");
  has(text, 'Say "preview 1" or "preview PR #9" to read one in full.');
});

Deno.test("listMarkdown: a filtered list keeps its original numbers", () => {
  const rows = [comment(12)];
  const text = listMarkdown(rows.map((r) => describe(r, NOW)), [3]);
  has(text, "**1 action waiting for your approval**");
  has(text, "3. **Comment on issue #12: issue 12**");
  has(text, 'Say "preview 3"');
});

Deno.test("listMarkdown: ids and hashes stay out of the human text", () => {
  const row = review(9);
  const text = listMarkdown([describe(row, NOW)], [1]);
  lacks(text, row.id);
  lacks(text, row.payload_hash);
});

Deno.test("previewMarkdown: a review shows the body, each comment and each finding", () => {
  const text = previewMarkdown(review(9), NOW);
  has(text, "## Review PR #9: change 9");
  has(text, "[PR #9](https://github.com/o/r/pull/9) at commit `aaaaaaa`");
  has(text, "advisory status: success");
  has(text, "### Review body\n> tierbound review: 1 finding.\n>\n> The diff is small.");
  has(text, "### Inline comments (1)\n**`a.go:3`**\n> **major**: m");
  has(text, "### Findings (1)\n- **major** `a.go:3`: m\n  w");
  has(text, 'To decide, say "approve PR #9" or "reject PR #9 because …".');
});

Deno.test("previewMarkdown: a blocking review names the invariant", () => {
  const row = review(9);
  row.payload = {
    ...(row.payload as Record<string, unknown>),
    event: "REQUEST_CHANGES",
    findings: [{
      path: "a.sql",
      line: 2,
      severity: "blocker",
      message: "grants approvals to the worker",
      why: "breaks the boundary",
      rule: { source: "AGENTS.md", anchor: "invariants-1", quote: "The worker never holds write credentials" },
    }],
  };
  const text = previewMarkdown(row, NOW);
  has(text, "blocking invariant: AGENTS.md#invariants-1");
  has(text, 'Policy AGENTS.md#invariants-1: "The worker never holds write credentials"');
});

Deno.test("previewMarkdown: a drafted issue shows its title and body", () => {
  const text = previewMarkdown(newIssue(4), NOW);
  has(text, "## Open issue from #4: Crash on start");
  has(text, "Filed in [o/r](https://github.com/o/r/issues/4) · new issue, labels: bug");
  has(text, "### Crash on start\n> Steps to reproduce.");
});

Deno.test("previewMarkdown: a comment is quoted line by line", () => {
  const text = previewMarkdown(comment(12), NOW);
  has(text, "### Comment\n> Summary: it crashes on start.\n> Second line.");
  has(text, "On [o/r/issues/12](https://github.com/o/r/issues/12)");
});

Deno.test("previewMarkdown: an unknown kind falls back to the raw payload", () => {
  const row = comment(12, { kind: "github_label" });
  const text = previewMarkdown(row, NOW);
  has(text, "No readable preview for this kind; the exact content is:");
  has(text, '"body": "Summary: it crashes on start.\\nSecond line."');
});

Deno.test("previewMarkdown: a decided action says so instead of offering to decide", () => {
  const text = previewMarkdown(review(9, { status: "approved" }), NOW);
  has(text, "Already decided: approved.");
  lacks(text, "To decide, say");
});

Deno.test("describe: a missing subject only shortens the title", () => {
  const row = review(9, { runs: { agents: { name: "review-pr", tier: "draft" } } });
  if (describe(row, NOW).title !== "Review PR #9") throw new Error(describe(row, NOW).title);
});

Deno.test("describe: a hostile title is flattened to one line and truncated", () => {
  const nasty = `fix\n\n# injected heading\u0007 ${"x".repeat(200)}`;
  const row = review(9, { runs: { subject: { number: 9, title: nasty }, agents: { name: "review-pr", tier: "draft" } } });
  const title = describe(row, NOW).title;
  if (title.includes("\n") || title.includes("\u0007")) throw new Error(`control characters survived: ${JSON.stringify(title)}`);
  if (title.length > 100) throw new Error(`title not truncated: ${title.length} characters`);
});
