// Markdown for the approval tools (what the human reads in Cursor): the
// pending list and a full preview per kind. Ids and hashes stay out of this
// text; the tools return them in a separate data block for the client.

import { type ActionRow, type Described, describe, list, obj, oneLine } from "./describe.ts";

type Obj = Record<string, unknown>;

function quote(text: unknown): string {
  return String(text ?? "").split("\n").map((l: string) => (l ? `> ${l}` : ">")).join("\n");
}

function counts(findings: Record<string, number> | undefined): string {
  const parts = Object.entries(findings ?? {}).map(([sev, n]: [string, number]) => `${n} ${sev}`);
  return parts.length ? ` (${parts.join(", ")})` : "";
}

function byline(d: Described): string {
  return `${d.kind_label} · ${d.repo} · proposed by ${d.agent} · ${d.age}`;
}

function listItem(n: number, d: Described): string {
  return [
    `${n}. **${d.title}**`,
    `   ${byline(d)}`,
    `   ${d.summary}${counts(d.findings)} · ${d.link}`,
  ].join("\n");
}

export function listMarkdown(items: Described[], numbers: number[]): string {
  if (items.length === 0) return "Nothing is waiting for your approval.";
  const head = `**${items.length} action${items.length === 1 ? "" : "s"} waiting for your approval** (newest first)`;
  const body = items.map((d: Described, i: number) => listItem(numbers[i], d));
  const hint = `Say "preview ${numbers[0]}" or "preview ${items[0].ref}" to read one in full.`;
  return [head, "", ...body, "", hint].join("\n");
}

function reviewStatus(p: Obj): string {
  const status = obj(p.status);
  return p.status ? ` · advisory status: ${status.state}` : "";
}

// A blocking review names the invariant that blocks (GENERAL_REVIEW.md).
function blockingRule(p: Obj): string {
  const blocker = list(p.findings).find((f: Obj) => f.severity === "blocker" && obj(f.rule).source);
  const rule = obj(blocker?.rule);
  return p.event === "REQUEST_CHANGES" && blocker ? ` · blocking invariant: ${rule.source}#${rule.anchor}` : "";
}

function findingLine(f: Obj): string {
  const rule = obj(f.rule);
  const evidenceIds = Array.isArray(f.evidence)
    ? (f.evidence as unknown[]).map((e) => typeof e === "string" ? e : String(obj(e).id ?? "")).filter(Boolean)
    : [];
  const lines = [`- **${f.severity}** \`${f.path}:${f.line}\`: ${oneLine(f.message, 300)}`];
  if (f.why) lines.push(`  ${oneLine(f.why, 300)}`);
  if (rule.source) lines.push(`  Policy ${rule.source}#${rule.anchor}: "${rule.quote}"`);
  if (evidenceIds.length) lines.push(`  Evidence: ${evidenceIds.join(", ")}`);
  return lines.join("\n");
}

function commentBlock(c: Obj): string {
  return `**\`${c.path}:${c.line}\`**\n${quote(c.body)}`;
}

function reviewBody(row: ActionRow, d: Described): string[] {
  const t = obj(row.target);
  const p = obj(row.payload);
  const findings = list(p.findings);
  const comments = list(p.comments);
  return [
    `[PR #${t.pr_number}](${d.link}) at commit \`${String(t.head_sha).slice(0, 7)}\` · ${d.summary}${reviewStatus(p)}${blockingRule(p)}`,
    "",
    "### Review body",
    quote(p.body),
    "",
    `### Inline comments (${comments.length})`,
    ...comments.map(commentBlock),
    "",
    `### Findings (${findings.length})`,
    ...findings.map(findingLine),
  ];
}

function issueBody(row: ActionRow, d: Described): string[] {
  const p = obj(row.payload);
  return [`Filed in [${d.repo}](${d.link}) · ${d.summary}`, "", `### ${oneLine(p.title, 200)}`, quote(p.body)];
}

function commentBody(row: ActionRow, d: Described): string[] {
  return [`On [${d.link.replace("https://github.com/", "")}](${d.link})`, "", "### Comment", quote(obj(row.payload).body)];
}

function rawBody(row: ActionRow): string[] {
  return ["No readable preview for this kind; the exact content is:", "```json", JSON.stringify(row.payload, null, 2), "```"];
}

const BODIES: Record<string, (row: ActionRow, d: Described) => string[]> = {
  github_pr_review: reviewBody,
  github_issue: issueBody,
  github_comment: commentBody,
};

export function previewMarkdown(row: ActionRow, now: Date): string {
  const d = describe(row, now);
  const body = BODIES[row.kind] ?? rawBody;
  const next = row.status === "proposed"
    ? `To decide, say "approve ${d.ref}" or "reject ${d.ref} because …".`
    : `Already decided: ${row.status}.`;
  return [`## ${d.title}`, byline(d), "", ...body(row, d), "", "---", next].join("\n");
}
