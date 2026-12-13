// Reads of proposed_actions for the approval tools, as the signed-in user
// (RLS scopes them to the owner's agents).
import type { SupabaseClient } from "npm:@supabase/supabase-js@2";

import { type ActionRow } from "./describe.ts";
import { decidedMatches, type Ref } from "./refs.ts";

const COLUMNS = "id, kind, target, payload, payload_hash, status, created_at, runs(subject, agents(name, tier))";

// Pending actions, newest first: the numbering list_pending_actions shows
// and a list-position reference resolves against.
export async function pendingRows(supabase: SupabaseClient): Promise<ActionRow[]> {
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

export async function decidedRows(supabase: SupabaseClient, ref: Ref): Promise<ActionRow[]> {
  let query = supabase.from("proposed_actions").select(COLUMNS).neq("status", "proposed");
  if (ref.by === "id") query = query.eq("id", ref.id);
  const { data, error } = await query.order("created_at", { ascending: false }).limit(200);
  if (error) throw new Error(error.message);
  return decidedMatches(ref, data as ActionRow[]);
}
