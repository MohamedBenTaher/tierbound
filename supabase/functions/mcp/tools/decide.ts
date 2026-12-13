import type { SupabaseClient } from "npm:@supabase/supabase-js@2";

import { type ActionRow, describe } from "../describe.ts";
import { pick } from "../lookup.ts";
import { sameTarget } from "../refs.ts";
import { reply, type ToolResult } from "../results.ts";
import { pendingRows } from "../rows.ts";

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
export async function decideMany(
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
export function approveItems(a: ApproveArgs): Item[] {
  return a.items?.length ? a.items : singleItem(a);
}
