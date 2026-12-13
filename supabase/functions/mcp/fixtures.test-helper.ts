// Shared fixtures for the Deno tests in this folder.
import type { ActionRow } from "./describe.ts";

export const NOW = new Date("2026-12-01T12:00:00Z");

let counter = 0;

function nextId(): string {
  counter += 1;
  return `00000000-0000-4000-8000-${String(counter).padStart(12, "0")}`;
}

type Overrides = Partial<ActionRow> & { subject?: unknown; agent?: { name: string; tier: string } };

function minutesAgo(n: number): string {
  return new Date(NOW.getTime() - n * 60_000).toISOString();
}

export function review(pr: number, over: Overrides = {}): ActionRow {
  return {
    id: nextId(),
    kind: "github_pr_review",
    target: { repo: "o/r", pr_number: pr, head_sha: "a".repeat(40) },
    payload: {
      event: "COMMENT",
      body: `tierbound review: 1 finding.\n\nThe diff is small.`,
      findings: [{ path: "a.go", line: 3, severity: "major", message: "m", why: "w" }],
      comments: [{ path: "a.go", line: 3, side: "RIGHT", body: "**major**: m\n\nw" }],
      status: { state: "success", context: "tierbound/review", description: "1 finding, advisory" },
    },
    payload_hash: `${pr}`.padStart(64, "b"),
    status: "proposed",
    created_at: minutesAgo(10),
    runs: { subject: { number: pr, title: `change ${pr}` }, agents: { name: "review-pr", tier: "draft" } },
    ...over,
  };
}

export function comment(issue: number, over: Overrides = {}): ActionRow {
  return {
    id: nextId(),
    kind: "github_comment",
    target: { repo: "o/r", issue_number: issue },
    payload: { body: "Summary: it crashes on start.\nSecond line." },
    payload_hash: `${issue}`.padStart(64, "c"),
    status: "proposed",
    created_at: minutesAgo(30),
    runs: { subject: { number: issue, title: `issue ${issue}` }, agents: { name: "triage-drafter", tier: "draft" } },
    ...over,
  };
}

export function newIssue(from: number, over: Overrides = {}): ActionRow {
  return {
    id: nextId(),
    kind: "github_issue",
    target: { repo: "o/r" },
    payload: { title: "Crash on start", body: "Steps to reproduce.", labels: ["bug"] },
    payload_hash: `${from}`.padStart(64, "d"),
    status: "proposed",
    created_at: minutesAgo(90),
    runs: { subject: { number: from, title: `issue ${from}` }, agents: { name: "issue-drafter", tier: "draft" } },
    ...over,
  };
}
