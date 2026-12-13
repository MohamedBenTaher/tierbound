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

import { guarded, refuse } from "./results.ts";
import { getAction, getRun } from "./tools/get.ts";
import { listPendingActions } from "./tools/list.ts";
import { previewAction } from "./tools/preview.ts";
import { approveItems, decideMany } from "./tools/decide.ts";

const uuid = z.string().uuid();
const hash = z.string().length(64);
const reference = z.string().min(1).max(200);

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
