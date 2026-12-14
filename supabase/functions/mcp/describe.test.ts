import { describe, list, obj, oneLine } from "./describe.ts";
import { comment, newIssue, NOW, review } from "./fixtures.test-helper.ts";

function same(got: unknown, want: unknown, label: string): void {
  const a = JSON.stringify(got);
  const b = JSON.stringify(want);
  if (a !== b) throw new Error(`${label}: got ${a}, want ${b}`);
}

function minutesAgo(n: number): string {
  return new Date(NOW.getTime() - n * 60_000).toISOString();
}

Deno.test("obj: only plain objects survive", () => {
  const o = { a: 1 };
  same(obj(o), o, "object");
  for (const v of [null, undefined, 1, "x", true]) same(obj(v), {}, `non-object ${JSON.stringify(v)}`);
});

Deno.test("list: arrays become arrays of objects, other values an empty list", () => {
  same(list([{ a: 1 }, null, "x"]), [{ a: 1 }, {}, {}], "mixed array");
  same(list(undefined), [], "undefined");
  same(list({ a: 1 }), [], "object");
});

Deno.test("oneLine: collapses whitespace and control characters", () => {
  same(oneLine("  fix\n\n the\tbug\u0007  now "), "fix the bug now", "flatten");
  same(oneLine(undefined), "", "undefined");
  same(oneLine(42), "42", "number");
});

Deno.test("oneLine: truncates with an ellipsis at the limit", () => {
  const long = "x".repeat(100);
  const got = oneLine(long, 10);
  if (got.length !== 10 || !got.endsWith("…")) throw new Error(`got ${JSON.stringify(got)}`);
  same(oneLine("short", 10), "short", "under the limit");
});

Deno.test("describe: a review's title, label, link, summary and reference", () => {
  const d = describe(review(9), NOW);
  same(d.title, "Review PR #9: change 9", "title");
  same(d.kind_label, "PR review", "label");
  same(d.repo, "o/r", "repo");
  same(d.link, "https://github.com/o/r/pull/9", "link");
  same(d.summary, "1 finding, comment-only", "summary");
  same(d.ref, "PR #9", "ref");
  same(d.agent, "review-pr (draft)", "agent");
});

Deno.test("describe: a review that requests changes says it is blocking", () => {
  const row = review(9);
  row.payload = { ...(row.payload as Record<string, unknown>), event: "REQUEST_CHANGES" };
  same(describe(row, NOW).summary, "1 finding, requests changes (blocking)", "summary");
});

Deno.test("describe: findings are counted by severity", () => {
  const row = review(9);
  row.payload = {
    ...(row.payload as Record<string, unknown>),
    findings: [
      { severity: "major" },
      { severity: "minor" },
      { severity: "major" },
      { message: "no severity" },
    ],
  };
  same(describe(row, NOW).findings, { major: 2, minor: 1, finding: 1 }, "counts");
});

Deno.test("describe: a comment's summary is the first line of its body, cut at 90 characters", () => {
  const row = comment(12, { payload: { body: `${"word ".repeat(30)}\nsecond line` } });
  const d = describe(row, NOW);
  same(d.title, "Comment on issue #12: issue 12", "title");
  same(d.ref, "comment on issue #12", "ref");
  same(d.link, "https://github.com/o/r/issues/12", "link");
  if (d.summary.length > 90 || !d.summary.endsWith("…")) throw new Error(`summary ${JSON.stringify(d.summary)}`);
});

Deno.test("describe: a drafted issue is named by the issue it came from and lists its labels", () => {
  const d = describe(newIssue(4), NOW);
  same(d.title, "Open issue from #4: Crash on start", "title");
  same(d.kind_label, "New issue", "label");
  same(d.summary, "new issue, labels: bug", "summary");
  same(d.ref, "new issue from #4", "ref");
  same(describe(newIssue(4, { payload: { title: "T", labels: [] } }), NOW).summary, "new issue, labels: none", "no labels");
});

Deno.test("describe: an unknown kind gets a neutral description", () => {
  const d = describe(comment(12, { kind: "github_label" }), NOW);
  same(d.kind_label, "github_label", "label");
  same(d.title, "Action on o/r", "title");
  same(d.summary, "no preview for this kind", "summary");
  same(d.ref, "its number in the list", "ref");
});

Deno.test("describe: the age steps from minutes to hours to days", () => {
  const ages: [number, string][] = [
    [0, "just now"],
    [1, "1 minute ago"],
    [59, "59 minutes ago"],
    [60, "1 hour ago"],
    [150, "2 hours ago"],
    [60 * 24, "1 day ago"],
    [60 * 24 * 9, "9 days ago"],
  ];
  for (const [minutes, want] of ages) {
    same(describe(review(9, { created_at: minutesAgo(minutes) }), NOW).age, want, `${minutes} minutes`);
  }
});

Deno.test("describe: a timestamp in the future reads as just now", () => {
  same(describe(review(9, { created_at: minutesAgo(-30) }), NOW).age, "just now", "future");
});

Deno.test("describe: a missing agent is named as unknown", () => {
  same(describe(review(9, { runs: { subject: { number: 9, title: "t" } } }), NOW).agent, "unknown agent", "agent");
});

Deno.test("describe: a hostile subject is flattened and shortened", () => {
  const nasty = `# heading\n\n<script>${"y".repeat(150)}`;
  const row = review(9, { runs: { subject: { number: 9, title: nasty }, agents: { name: "review-pr", tier: "draft" } } });
  const title = describe(row, NOW).title;
  if (title.includes("\n")) throw new Error("newline survived");
  if (title.length > 100) throw new Error(`title too long: ${title.length}`);
});
