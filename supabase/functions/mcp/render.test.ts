import { comment, newIssue, review } from "./fixtures.test-helper.ts";
import { preview } from "./render.ts";
import { renderReview } from "./render_review.ts";

function has(text: string, want: string): void {
  if (!text.includes(want)) throw new Error(`missing ${JSON.stringify(want)} in:\n${text}`);
}

Deno.test("preview: a comment shows its target and body", () => {
  const row = comment(12);
  has(preview(row), "Comment on o/r#12\n\nSummary: it crashes on start.\nSecond line.");
});

Deno.test("preview: a drafted issue shows title, labels and body", () => {
  has(preview(newIssue(4)), "New issue in o/r\nTitle: Crash on start\nLabels: bug\n\nSteps to reproduce.");
  has(preview(newIssue(4, { payload: { title: "T", body: "B", labels: [] } })), "Labels: (none)");
});

Deno.test("preview: a review is rendered by renderReview", () => {
  const row = review(9);
  if (preview(row) !== renderReview(row.target as Record<string, unknown>, row.payload as Record<string, unknown>)) {
    throw new Error("review preview differs from renderReview");
  }
});

Deno.test("preview: an unknown kind falls back to the raw JSON", () => {
  const row = comment(12, { kind: "github_label" });
  const text = preview(row);
  has(text, '"kind": "github_label"');
  has(text, '"issue_number": 12');
});

Deno.test("renderReview: header, verdict, findings, body and inline comments", () => {
  const row = review(9);
  const text = renderReview(row.target as Record<string, unknown>, row.payload as Record<string, unknown>);
  has(text, `Review of o/r#9 at aaaaaaa (https://github.com/o/r/pull/9/files/${"a".repeat(40)})`);
  has(text, "COMMENT · status success (advisory)");
  has(text, "Findings (1):\n- a.go:3 [major] m\n  w");
  has(text, "Review body:\ntierbound review: 1 finding.\n\nThe diff is small.");
  has(text, "Inline comments (1):\n--- a.go:3 (RIGHT)\n**major**: m\n\nw");
});

Deno.test("renderReview: a review without a status says so", () => {
  const row = review(9);
  const payload = { ...(row.payload as Record<string, unknown>) };
  delete payload.status;
  has(renderReview(row.target as Record<string, unknown>, payload), "COMMENT · no status");
});

Deno.test("renderReview: a policy citation and evidence ids are shown under the finding", () => {
  const row = review(9);
  const payload = {
    event: "REQUEST_CHANGES",
    body: "b",
    findings: [{
      path: "a.sql",
      line: 2,
      severity: "blocker",
      message: "grants approvals",
      why: "breaks the boundary",
      rule: { source: "AGENTS.md", anchor: "invariants-1", quote: "The worker never holds write credentials" },
      evidence: ["check:grants", ""],
    }],
    comments: [],
  };
  const text = renderReview(row.target as Record<string, unknown>, payload);
  has(text, "REQUEST_CHANGES · no status · blocking invariant: AGENTS.md#invariants-1");
  has(text, '  Policy AGENTS.md#invariants-1: "The worker never holds write credentials"');
  has(text, "  Evidence: check:grants");
});

Deno.test("renderReview: a blocking review needs a blocker finding with a rule to name the invariant", () => {
  const row = review(9);
  const payload = { ...(row.payload as Record<string, unknown>), event: "REQUEST_CHANGES" };
  const text = renderReview(row.target as Record<string, unknown>, payload);
  if (text.includes("blocking invariant")) throw new Error(text);
});
