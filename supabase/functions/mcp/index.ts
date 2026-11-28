// tierbound MCP server (plan step 2.2): the human approval surface.
// Tools over Streamable HTTP, behind Supabase Auth OAuth 2.1. Every tool runs
// as the signed-in user through an RLS-scoped client (owner policies in the
// roles_rls migration), so there is no per-tool authorization code.
//
// Human-first (owner decision 2026-11-19): list, preview, approve and reject
// speak in titles and references ("PR #9", "comment on issue #12", "2"), not
// ids and hashes. Each tool returns markdown for the human plus a separate
// data block for the client with the action ids and version tokens.
//
// Invariant 2 (AGENTS.md) is unchanged underneath: a reference only selects
// an action; approval passes the version the human saw (the payload_hash
// from list_pending_actions or preview_action) to tierbound_decide_action,
// which refuses unless it equals the stored hash and the {kind, target,
// payload} hash recomputed inside the decide transaction.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";

import { createMcpHandler, McpServer } from "npm:@modelcontextprotocol/server@^2.0.0";
import { pipeline } from "npm:@supabase/middleware@1";
import { withOAuthProtectedResource, withSupabase } from "npm:@supabase/server@1";
import { z } from "npm:zod@^4.3.6";
import type { SupabaseClient } from "npm:@supabase/supabase-js@2";

import { actionHash } from "../_shared/canonical.ts";
import { preview } from "./render.ts";
import { type ActionRow, describe } from "./describe.ts";
import { listMarkdown, previewMarkdown } from "./present.ts";
import { decidedMatches, parseRef, type Ref, resolve, type Resolution, sameTarget } from "./refs.ts";

type ToolResult = {
  content: { type: "text"; text: string }[];
  isError?: boolean;
};

const uuid = z.string().uuid();
const hash = z.string().length(64);
const reference = z.string().min(1).max(200);

const COLUMNS = "id, kind, target, payload, payload_hash, status, created_at, runs(subject, agents(name, tier))";
const KIND_ALIASES: Record<string, string> = {
  review: "github_pr_review",
  "pr review": "github_pr_review",
  issue: "github_issue",
  "new issue": "github_issue",
  comment: "github_comment",
};

function ok(data: unknown): ToolResult {
  return { content: [{ type: "text", text: JSON.stringify(data) }] };
}

function refuse(error: string): ToolResult {
  return {
    content: [{ type: "text", text: JSON.stringify({ ok: false, error }) }],
    isError: true,
  };
}

// Markdown for the human, then a data block for the client (ids, versions).
function reply(markdown: string, data: unknown, isError = false): ToolResult {
  const result: ToolResult = {
    content: [{ type: "text", text: markdown }, { type: "text", text: JSON.stringify({ tierbound_data: data }) }],
  };
  if (isError) result.isError = true;
  return result;
}

// Pending actions, newest first: the numbering list_pending_actions shows
// and a list-position reference resolves against.
async function pendingRows(supabase: SupabaseClient): Promise<ActionRow[]> {
  const { data, error } = await supabase
    .from("proposed_actions")
    .select(COLUMNS)
    .eq("status", "proposed")
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(200);
  if (error) throw new Error(error.message);
  return data as ActionRow[];
}

async function decidedRows(supabase: SupabaseClient, ref: Ref): Promise<ActionRow[]> {
  let query = supabase.from("proposed_actions").select(COLUMNS).neq("status", "proposed");
  if (ref.by === "id") query = query.eq("id", ref.id);
  const { data, error } = await query.order("created_at", { ascending: false }).limit(200);
  if (error) throw new Error(error.message);
  return decidedMatches(ref, data as ActionRow[]);
}

type Picked = { ok: true; row: ActionRow } | { ok: false; message: string };

function candidateLines(rows: ActionRow[], pending: ActionRow[], now: Date): string {
  return rows.map((r: ActionRow) => {
    const d = describe(r, now);
    return `- ${pending.indexOf(r) + 1}. ${d.title} (${d.age}, ${d.summary})`;
  }).join("\n");
}

const WHY: Record<string, (text: string) => string> = {
  not_found: (text) => `Nothing waiting for your approval matches "${text}". List pending actions to see what is there.`,
  ambiguous: (text) => `"${text}" matches more than one pending action; say which one (by its number, or e.g. "owner/repo#9"):`,
  changed: (text) =>
    `"${text}" no longer matches what you saw: the action changed or the list moved since. Preview it again before deciding.`,
  needs_version: (text) =>
    `"${text}" is a position in a listing, and I don't have the listing it came from. List pending actions again, or use a reference like "PR #9".`,
};

async function notPending(supabase: SupabaseClient, ref: Ref, now: Date): Promise<string | null> {
  const decided = await decidedRows(supabase, ref);
  if (decided.length === 0) return null;
  const d = describe(decided[0], now);
  return `${d.title} is ${decided[0].status}, not proposed: it was already decided.`;
}

async function explain(
  supabase: SupabaseClient,
  ref: Ref,
  text: string,
  r: Resolution & { ok: false },
  pending: ActionRow[],
): Promise<string> {
  const now = new Date();
  const already = r.reason === "not_found" ? await notPending(supabase, ref, now) : null;
  if (already) return already;
  const lines = r.reason === "ambiguous" ? `\n${candidateLines(r.candidates, pending, now)}` : "";
  return WHY[r.reason](text) + lines;
}

// Resolve one human reference to one pending action, or say why not.
async function pick(
  supabase: SupabaseClient,
  text: string,
  version: string | undefined,
  pending: ActionRow[],
  requireVersionForIndex: boolean,
): Promise<Picked> {
  const ref = parseRef(text);
  if (!ref) {
    return { ok: false, message: `I can't tell which action "${text}" means. Use e.g. "PR #9", "issue #7", or a list number.` };
  }
  const r = resolve(ref, version, pending, requireVersionForIndex);
  if (r.ok) return r;
  return { ok: false, message: await explain(supabase, ref, text, r, pending) };
}

function itemData(row: ActionRow, n: number, now: Date) {
  return { n, ref: describe(row, now).ref, action_id: row.id, version: row.payload_hash };
}

async function listPendingActions(supabase: SupabaseClient, kind?: string): Promise<ToolResult> {
  const pending = await pendingRows(supabase);
  const wanted = kind ? KIND_ALIASES[kind.toLowerCase()] ?? kind : undefined;
  const now = new Date();
  const shown = pending.filter((r: ActionRow) => !wanted || r.kind === wanted);
  const numbers = shown.map((r: ActionRow) => pending.indexOf(r) + 1);
  const described = shown.map((r: ActionRow) => describe(r, now));
  return reply(listMarkdown(described, numbers), {
    note: "version is each action's payload_hash; pass it back unchanged to approve what the user saw",
    items: shown.map((r: ActionRow, i: number) => ({ ...itemData(r, numbers[i], now), ...described[i] })),
  });
}

async function previewAction(supabase: SupabaseClient, text: string, version?: string): Promise<ToolResult> {
  const pending = await pendingRows(supabase);
  const picked = await pick(supabase, text, version, pending, false);
  if (!picked.ok) return reply(picked.message, { ok: false }, true);
  const now = new Date();
  return reply(previewMarkdown(picked.row, now), itemData(picked.row, pending.indexOf(picked.row) + 1, now));
}

// A newer proposal for the same PR/issue means the human is looking at an
// outdated one (e.g. the PR was pushed and re-reviewed): refuse to approve it.
function supersededBy(row: ActionRow, pending: ActionRow[]): ActionRow | undefined {
  return pending.find((r: ActionRow) => r.id !== row.id && sameTarget(r, row) && r.created_at > row.created_at);
}

type Decision = "approved" | "rejected";
type Item = { ref: string; version?: string };
type Outcome = { ref: string; ok: boolean; title?: string; action_id?: string; message: string };

const DONE: Record<Decision, string> = {
  approved: "Approved; the effector will post it once.",
  rejected: "Rejected.",
};

// Approving needs the version the human saw; rejecting does not.
function missingVersion(item: Item, decision: Decision): Outcome | null {
  if (decision === "rejected" || item.version) return null;
  return {
    ref: item.ref,
    ok: false,
    message: `Not approved: preview "${item.ref}" first, so the approval binds to the exact content you read.`,
  };
}

function rpcArgs(row: ActionRow, decision: Decision, item: Item, reason?: string) {
  return {
    p_action_id: row.id,
    p_decision: decision,
    p_expected_hash: item.version ?? null,
    p_reason: reason ?? null,
  };
}

// tierbound_decide_action re-checks everything under the row lock: owner,
// still proposed, version = stored hash = recomputed hash.
async function decideRow(
  supabase: SupabaseClient,
  item: Item,
  row: ActionRow,
  decision: Decision,
  pending: ActionRow[],
  reason?: string,
): Promise<Outcome> {
  const title = describe(row, new Date()).title;
  const base = { ref: item.ref, title, action_id: row.id };
  if (decision === "approved" && supersededBy(row, pending)) {
    return { ...base, ok: false, message: `Not approved: a newer proposal replaces ${title}. Preview it first.` };
  }
  const { error } = await supabase.rpc("tierbound_decide_action", rpcArgs(row, decision, item, reason));
  if (error) return { ...base, ok: false, message: `Refused: ${error.message}` };
  return { ...base, ok: true, message: DONE[decision] };
}

async function decideOne(
  supabase: SupabaseClient,
  item: Item,
  decision: Decision,
  pending: ActionRow[],
  reason?: string,
): Promise<Outcome> {
  const refused = missingVersion(item, decision);
  if (refused) return refused;
  const picked = await pick(supabase, item.ref, item.version, pending, true);
  if (!picked.ok) return { ref: item.ref, ok: false, message: picked.message };
  return await decideRow(supabase, item, picked.row, decision, pending, reason);
}

function outcomeLine(o: Outcome): string {
  return `- **${o.title ?? o.ref}**: ${o.message}`;
}

// Each item is checked and decided on its own, in order; one refusal does
// not stop the others. isError only when nothing was decided.
async function decideMany(
  supabase: SupabaseClient,
  items: Item[],
  decision: Decision,
  reason?: string,
): Promise<ToolResult> {
  const pending = await pendingRows(supabase);
  const outcomes: Outcome[] = [];
  for (const item of items) {
    outcomes.push(await decideOne(supabase, item, decision, pending, reason));
  }
  const decided = outcomes.filter((o: Outcome) => o.ok).length;
  const lines = outcomes.map(outcomeLine);
  const markdown = outcomes.length === 1 ? lines[0].slice(2) : [`${decided} of ${outcomes.length} ${decision}:`, ...lines].join("\n");
  return reply(markdown, { decision, outcomes }, decided === 0);
}

type ApproveArgs = { ref?: string; version?: string; items?: Item[]; action_id?: string; payload_hash?: string };

function singleItem(a: ApproveArgs): Item[] {
  const ref = a.ref ?? a.action_id;
  return ref ? [{ ref, version: a.version ?? a.payload_hash }] : [];
}

// One shape for every call style: a list, one reference, or the original
// {action_id, payload_hash}.
function approveItems(a: ApproveArgs): Item[] {
  return a.items?.length ? a.items : singleItem(a);
}

async function getAction(supabase: SupabaseClient, action_id: string): Promise<ToolResult> {
  const { data, error } = await supabase
    .from("proposed_actions")
    .select("id, kind, target, payload, payload_hash, status, run_id, runs(agent_id, agents(name, config_hash))")
    .eq("id", action_id)
    .single();
  if (error) return refuse(error.message);
  return ok({ ...data, preview: preview(data), recomputed_hash: await actionHash(data) });
}

async function getRun(supabase: SupabaseClient, run_id: string): Promise<ToolResult> {
  const { data, error } = await supabase
    .from("runs")
    .select("id, agent_id, job_msg_id, attempt, status, error, started_at, finished_at, subject")
    .eq("id", run_id)
    .single();
  if (error) return refuse(error.message);
  return ok(data);
}

async function guarded(fn: () => Promise<ToolResult>): Promise<ToolResult> {
  try {
    return await fn();
  } catch (err) {
    return refuse(err instanceof Error ? err.message : String(err));
  }
}

const DECIDE_NOTE =
  "Only call this when the user explicitly asks to approve. Pass each action's version exactly as list_pending_actions or preview_action returned it for what the user read; never fetch a version just to approve.";

function buildServer(supabase: SupabaseClient): McpServer {
  const server = new McpServer({ name: "tierbound", version: "0.2.0" });

  server.registerTool(
    "list_pending_actions",
    {
      description:
        "List what is waiting for the user's approval, newest first: a title, kind, repo, link, proposing agent, a one-line summary and age per action. Optional kind filter: review, issue, comment.",
      inputSchema: z.object({ kind: z.string().min(1).max(64).optional() }),
      annotations: { readOnlyHint: true },
    },
    ({ kind }) => guarded(() => listPendingActions(supabase, kind)),
  );
  server.registerTool(
    "preview_action",
    {
      description:
        'Show one pending action in full, as the user will see it posted: review body and each inline comment, the new issue\'s title and body, or the comment. ref: "PR #9", "issue #7", "comment on issue #12", "new issue from #4", a number from the latest listing, or an action id.',
      inputSchema: z.object({ ref: reference, version: hash.optional() }),
      annotations: { readOnlyHint: true },
    },
    ({ ref, version }) => guarded(() => previewAction(supabase, ref, version)),
  );
  server.registerTool(
    "approve_action",
    {
      description:
        `Approve one action (ref + version) or several (items, each checked on its own). ref is a human reference ("PR #9", "issue #7", a list number, or an action id). Refused if the action changed since the user saw it. ${DECIDE_NOTE}`,
      inputSchema: z.object({
        ref: reference.optional(),
        version: hash.optional(),
        items: z.array(z.object({ ref: reference, version: hash.optional() })).min(1).max(20).optional(),
        action_id: uuid.optional(),
        payload_hash: hash.optional(),
      }),
    },
    (args) =>
      guarded(() => {
        const items = approveItems(args);
        if (items.length === 0) return Promise.resolve(refuse("say which action to approve (ref)"));
        return decideMany(supabase, items, "approved");
      }),
  );
  server.registerTool(
    "reject_action",
    {
      description:
        'Reject one action with a reason. ref is a human reference ("PR #9", "issue #7", a list number with its version, or an action id).',
      inputSchema: z.object({
        ref: reference.optional(),
        action_id: uuid.optional(),
        version: hash.optional(),
        reason: z.string().min(1).max(500),
      }),
    },
    ({ ref, action_id, version, reason }) =>
      guarded(() => {
        const target = ref ?? action_id;
        if (!target) return Promise.resolve(refuse("say which action to reject (ref)"));
        return decideMany(supabase, [{ ref: target, version }], "rejected", reason);
      }),
  );
  server.registerTool(
    "get_action",
    {
      description:
        "Audit view of one action by id: the raw kind/target/payload, payload_hash, recomputed hash and agent config_hash. For reading an action, prefer preview_action.",
      inputSchema: z.object({ action_id: uuid }),
      annotations: { readOnlyHint: true },
    },
    ({ action_id }) => getAction(supabase, action_id),
  );
  server.registerTool(
    "get_run",
    {
      description: "Show one run ledger row",
      inputSchema: z.object({ run_id: uuid }),
      annotations: { readOnlyHint: true },
    },
    ({ run_id }) => getRun(supabase, run_id),
  );

  return server;
}

Deno.serve(
  pipeline(
    [
      withOAuthProtectedResource(),
      withSupabase({ auth: "user" }),
    ],
    (req, { supabase }) =>
      createMcpHandler(() => buildServer(supabase)).fetch(req),
  ),
);
