import type { SupabaseClient } from "npm:@supabase/supabase-js@2";

import { pick } from "../lookup.ts";
import { previewMarkdown } from "../present.ts";
import { itemData, reply, type ToolResult } from "../results.ts";
import { pendingRows } from "../rows.ts";

export async function previewAction(supabase: SupabaseClient, text: string, version?: string): Promise<ToolResult> {
  const pending = await pendingRows(supabase);
  const picked = await pick(supabase, text, version, pending, false);
  if (!picked.ok) return reply(picked.message, { ok: false }, true);
  const now = new Date();
  return reply(previewMarkdown(picked.row, now), itemData(picked.row, pending.indexOf(picked.row) + 1, now));
}
