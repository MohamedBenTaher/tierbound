// Human-first descriptions of pending actions for the approval tools: a
// title, the kind in plain words, the repo and a link, who proposed it, a
// one-line summary, and an age. Display only: nothing here feeds the hash,
// and approving still binds to payload_hash (AGENTS.md invariant 2).
//
// Titles use runs.subject ({number, title, author} of the issue or PR the run was
// about). It is untrusted GitHub text, so it is flattened to one line and
// truncated; a missing subject only shortens the title.

type Obj = Record<string, unknown>;

export type ActionRow = {
  id: string;
  kind: string;
  target: unknown;
  payload: unknown;
  payload_hash: string;
  status: string;
  created_at: string;
  runs?: unknown; // { subject, agents: { name, tier } }
};

export type Described = {
  title: string;
  kind_label: string;
  repo: string;
  link: string;
  agent: string;
  summary: string;
  findings?: Record<string, number>;
  age: string;
  ref: string; // the shortest human reference that names this action
};

export function obj(v: unknown): Obj {
  return typeof v === "object" && v !== null ? v as Obj : {};
}

export function list(v: unknown): Obj[] {
  return Array.isArray(v) ? v.map(obj) : [];
}

// One line, no control characters, at most max characters.
export function oneLine(v: unknown, max = 72): string {
  const s = String(v ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  return s.length > max ? s.slice(0, max - 1).trimEnd() + "…" : s;
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

type Subject = { number: number; title: string; author: string };

function subjectOf(row: ActionRow): Subject {
  const s = obj(obj(row.runs).subject);
  return { number: Number(s.number) || 0, title: oneLine(s.title), author: oneLine(s.author, 40) };
}

function withTitle(head: string, title: string): string {
  return title ? `${head}: ${title}` : head;
}

const REVIEW_MODES: Record<string, string> = {
  COMMENT: "comment-only",
  REQUEST_CHANGES: "requests changes (blocking)",
  APPROVE: "approves",
};

function severityCounts(p: Obj): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const f of list(p.findings)) {
    const sev = String(f.severity ?? "finding");
    counts[sev] = (counts[sev] ?? 0) + 1;
  }
  return counts;
}

function reviewSummary(p: Obj): string {
  const n = list(p.findings).length;
  const mode = REVIEW_MODES[String(p.event)] ?? String(p.event);
  return `${plural(n, "finding")}, ${mode}`;
}

type KindView = {
  label: string;
  title: (t: Obj, p: Obj, s: Subject) => string;
  link: (t: Obj, s: Subject) => string;
  summary: (t: Obj, p: Obj) => string;
  ref: (t: Obj, s: Subject) => string;
};

const gh = (repo: unknown) => `https://github.com/${repo}`;

const VIEWS: Record<string, KindView> = {
  github_pr_review: {
    label: "PR review",
    title: (t, _p, s) => withTitle(`Review PR #${t.pr_number}${s.author ? ` by @${s.author}` : ""}`, s.title),
    link: (t) => `${gh(t.repo)}/pull/${t.pr_number}`,
    summary: (_t, p) => reviewSummary(p),
    ref: (t) => `PR #${t.pr_number}`,
  },
  github_issue: {
    label: "New issue",
    title: (_t, p, s) => withTitle(s.number ? `Open issue from #${s.number}` : "Open issue", oneLine(p.title)),
    link: (t, s) => s.number ? `${gh(t.repo)}/issues/${s.number}` : `${gh(t.repo)}/issues`,
    summary: (_t, p) => `new issue, labels: ${list(p.labels).length ? (p.labels as string[]).join(", ") : "none"}`,
    ref: (_t, s) => s.number ? `new issue from #${s.number}` : "new issue",
  },
  github_comment: {
    label: "Comment",
    title: (t, _p, s) => withTitle(`Comment on issue #${t.issue_number}`, s.title),
    link: (t) => `${gh(t.repo)}/issues/${t.issue_number}`,
    summary: (_t, p) => oneLine(p.body, 90),
    ref: (t) => `comment on issue #${t.issue_number}`,
  },
};

const FALLBACK: KindView = {
  label: "Action",
  title: (t) => `Action on ${t.repo ?? "an unknown target"}`,
  link: (t) => gh(t.repo),
  summary: () => "no preview for this kind",
  ref: () => "its number in the list",
};

function viewOf(kind: string): KindView {
  return VIEWS[kind] ?? { ...FALLBACK, label: kind };
}

function relativeAge(createdAt: string, now: Date): string {
  const minutes = Math.max(0, Math.floor((now.getTime() - Date.parse(createdAt)) / 60000));
  const steps: [number, number, string][] = [[60 * 24, 60 * 24, "day"], [60, 60, "hour"], [1, 1, "minute"]];
  const step = steps.find(([min]) => minutes >= min);
  return step ? `${plural(Math.floor(minutes / step[1]), step[2])} ago` : "just now";
}

function agentOf(row: ActionRow): string {
  const a = obj(obj(row.runs).agents);
  return a.name ? `${a.name} (${a.tier})` : "unknown agent";
}

export function describe(row: ActionRow, now: Date): Described {
  const t = obj(row.target);
  const p = obj(row.payload);
  const s = subjectOf(row);
  const view = viewOf(row.kind);
  const d: Described = {
    title: view.title(t, p, s),
    kind_label: view.label,
    repo: String(t.repo ?? ""),
    link: view.link(t, s),
    agent: agentOf(row),
    summary: view.summary(t, p),
    age: relativeAge(row.created_at, now),
    ref: view.ref(t, s),
  };
  if (row.kind === "github_pr_review") d.findings = severityCounts(p);
  return d;
}
