import type { SupabaseClient } from "npm:@supabase/supabase-js@2";

import { actionHash } from "../../_shared/canonical.ts";
import { preview } from "../render.ts";
import { ok, refuse, type ToolResult } from "../results.ts";

export async function getAction(supabase: SupabaseClient, action_id: string): Promise<ToolResult> {
  const { data, error } = await supabase
    .from("proposed_actions")
    .select("id, kind, target, payload, payload_hash, status, run_id, runs(agent_id, agents(name, config_hash))")
    .eq("id", action_id)
    .single();
  if (error) return refuse(error.message);
  return ok({ ...data, preview: preview(data), recomputed_hash: await actionHash(data) });
}

export async function getRun(supabase: SupabaseClient, run_id: string): Promise<ToolResult> {
  const { data, error } = await supabase
    .from("runs")
    .select("id, agent_id, job_msg_id, attempt, status, error, started_at, finished_at, subject")
    .eq("id", run_id)
    .single();
  if (error) return refuse(error.message);
  return ok(data);
}
