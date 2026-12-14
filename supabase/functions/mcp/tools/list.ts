import type { SupabaseClient } from "npm:@supabase/supabase-js@2";

import { describe, type ActionRow } from "../describe.ts";
import { listMarkdown } from "../present.ts";
import { itemData, reply, type ToolResult } from "../results.ts";
import { pendingRows } from "../rows.ts";

const KIND_ALIASES: Record<string, string> = {
  review: "github_pr_review",
  "pr review": "github_review",
  issue: "github_issue",
  "new issue": "github_issue",
  comment: "github_comment",
};

export async function listPendingActions(supabase: SupabaseClient, kind?: string): Promise<ToolResult> {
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
