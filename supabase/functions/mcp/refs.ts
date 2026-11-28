// Human references for approve/reject/preview: "PR #9", "issue #7",
// "comment on issue #12", "new issue from #4", "owner/repo#9", a list
// position ("2", "item 2"), or an action id. Pure: the server passes in the
// caller's pending actions (newest first, as list_pending_actions numbers
// them) and gets back exactly one action or a reason it cannot pick one.
//
// Safety (AGENTS.md invariant 2): a reference only *selects* an action. The
// version token (the payload_hash returned by the listing or preview the
// human saw) is what binds the approval: approve passes it to
// tierbound_decide_action as the expected hash, and a reference whose
// action no longer carries that version is refused here as "changed".

import { type ActionRow, obj } from "./describe.ts";

export type Ref =
  | { by: "id"; id: string }
  | { by: "index"; n: number }
  | { by: "target"; kinds: string[]; number: number; repo?: string };

export type Resolution =
  | { ok: true; row: ActionRow }
  | { ok: false; reason: "not_found" | "ambiguous" | "changed" | "needs_version"; candidates: ActionRow[] };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const INDEX = /^(?:item|no\.?|number)?\s*(\d{1,3})$/i;
const TARGET = /(?:([\w.-]+\/[\w.-]+)\s*)?#\s*(\d+)|\b(?:pr|issue)\s+(\d+)\b/i;
const URL_REF = /github\.com\/([\w.-]+\/[\w.-]+)\/(pull|issues)\/(\d+)/i;

const REVIEW = "github_pr_review";
const ISSUE = "github_issue";
const COMMENT = "github_comment";

// The first kind word wins: "comment on issue #4" is a comment, "new issue
// from #4" a drafted issue, a bare "issue #4" either, a bare "#4" anything.
const KIND_WORDS: [RegExp, string[]][] = [
  [/\b(pr|pull|review)\b/i, [REVIEW]],
  [/\bcomment\b/i, [COMMENT]],
  [/\b(new|open|draft(ed)?)\s+issue\b|\bissue\s+from\b/i, [ISSUE]],
  [/\bissue\b/i, [COMMENT, ISSUE]],
];

function kindsIn(text: string): string[] {
  return KIND_WORDS.find(([re]) => re.test(text))?.[1] ?? [REVIEW, COMMENT, ISSUE];
}

function parseUrl(text: string): Ref | null {
  const m = URL_REF.exec(text);
  if (!m) return null;
  const kinds = m[2].toLowerCase() === "pull" ? [REVIEW] : [COMMENT, ISSUE];
  return { by: "target", kinds, number: Number(m[3]), repo: m[1] };
}

function parseTarget(text: string): Ref | null {
  const m = TARGET.exec(text);
  if (!m) return null;
  return { by: "target", kinds: kindsIn(text), number: Number(m[2] ?? m[3]), repo: m[1] };
}

export function parseRef(input: string): Ref | null {
  const text = input.trim();
  if (UUID.test(text)) return { by: "id", id: text.toLowerCase() };
  const index = INDEX.exec(text);
  if (index) return { by: "index", n: Number(index[1]) };
  return parseUrl(text) ?? parseTarget(text);
}

// The number a human uses for an action: the PR, the commented issue, or
// the issue a drafted issue came from (runs.subject).
function targetNumber(row: ActionRow): number {
  const t = obj(row.target);
  const numbers: Record<string, unknown> = {
    [REVIEW]: t.pr_number,
    [COMMENT]: t.issue_number,
    [ISSUE]: obj(obj(row.runs).subject).number,
  };
  return Number(numbers[row.kind]) || 0;
}

function repoOf(row: ActionRow): string {
  return String(obj(row.target).repo ?? "").toLowerCase();
}

function matchesTarget(ref: Ref & { by: "target" }, row: ActionRow): boolean {
  const checks = [
    ref.kinds.includes(row.kind),
    targetNumber(row) === ref.number,
    !ref.repo || ref.repo.toLowerCase() === repoOf(row),
  ];
  return checks.every(Boolean);
}

// Same kind on the same PR/issue: a newer one supersedes an older one.
export function sameTarget(a: ActionRow, b: ActionRow): boolean {
  return a.kind === b.kind && repoOf(a) === repoOf(b) && targetNumber(a) === targetNumber(b);
}

function candidatesFor(ref: Ref, pending: ActionRow[]): ActionRow[] {
  if (ref.by === "id") return pending.filter((r: ActionRow) => r.id.toLowerCase() === ref.id);
  if (ref.by === "index") return pending.slice(ref.n - 1, ref.n).filter(() => ref.n >= 1);
  return pending.filter((r: ActionRow) => matchesTarget(ref, r));
}

function fail(reason: "not_found" | "ambiguous" | "changed" | "needs_version", candidates: ActionRow[]): Resolution {
  return { ok: false, reason, candidates };
}

function keptBy(candidates: ActionRow[], version: string | undefined): ActionRow[] {
  return version ? candidates.filter((r: ActionRow) => r.payload_hash === version) : candidates;
}

// Candidates that all carry another version mean the action changed (or
// was re-proposed) since the human looked.
function failReason(all: number, kept: number): "ambiguous" | "changed" | "not_found" {
  if (kept > 1) return "ambiguous";
  return all > 0 ? "changed" : "not_found";
}

// Narrow by version: with a version, only the action carrying it can be
// picked.
function byVersion(candidates: ActionRow[], version: string | undefined): Resolution {
  const kept = keptBy(candidates, version);
  if (kept.length === 1) return { ok: true, row: kept[0] };
  return fail(failReason(candidates.length, kept.length), kept);
}

function bySeenVersion(pending: ActionRow[], version: string): Resolution {
  const seen = pending.filter((r: ActionRow) => r.payload_hash === version);
  return seen.length === 1 ? { ok: true, row: seen[0] } : fail(seen.length ? "ambiguous" : "changed", seen);
}

// A list position means nothing without the listing it came from. With
// that listing's version, the version names the action the human saw,
// wherever it sits now (deciding item 1 moves item 2 up); without one, only
// a read-only preview may use the current position.
function resolveIndex(
  ref: Ref & { by: "index" },
  version: string | undefined,
  pending: ActionRow[],
  requireVersion: boolean,
): Resolution {
  if (version) return bySeenVersion(pending, version);
  return requireVersion ? fail("needs_version", []) : byVersion(candidatesFor(ref, pending), undefined);
}

export function resolve(
  ref: Ref,
  version: string | undefined,
  pending: ActionRow[],
  requireVersionForIndex: boolean,
): Resolution {
  if (ref.by === "index") return resolveIndex(ref, version, pending, requireVersionForIndex);
  return byVersion(candidatesFor(ref, pending), version);
}

// Decided actions a reference would have matched, for "already approved".
export function decidedMatches(ref: Ref, decided: ActionRow[]): ActionRow[] {
  return ref.by === "index" ? [] : candidatesFor(ref, decided);
}
