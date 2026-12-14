// A minimal stand-in for the Supabase client: just the query chains and the
// one RPC the MCP tools use, answering from fixed rows.
import type { SupabaseClient } from "npm:@supabase/supabase-js@2";

import type { ActionRow } from "./describe.ts";

type RpcCall = { fn: string; args: Record<string, unknown> };

type Fake = {
  client: SupabaseClient;
  rpcCalls: RpcCall[];
};

type Options = {
  pending: ActionRow[];
  decided?: ActionRow[];
  // An RPC error message to answer with, or null for success.
  rpcError?: (args: Record<string, unknown>) => string | null;
};

export function fakeSupabase(opts: Options): Fake {
  const rpcCalls: RpcCall[] = [];
  const client = {
    from(_table: string) {
      let wantDecided = false;
      let id: string | undefined;
      const chain = {
        select: () => chain,
        eq: (column: string, value: string) => {
          if (column === "id") id = value;
          return chain;
        },
        neq: () => {
          wantDecided = true;
          return chain;
        },
        order: () => chain,
        limit: () => {
          const rows = wantDecided ? opts.decided ?? [] : opts.pending;
          const data = id ? rows.filter((r: ActionRow) => r.id === id) : rows;
          return Promise.resolve({ data, error: null });
        },
      };
      return chain;
    },
    rpc(fn: string, args: Record<string, unknown>) {
      rpcCalls.push({ fn, args });
      const message = opts.rpcError?.(args) ?? null;
      return Promise.resolve({ data: null, error: message ? { message } : null });
    },
  };
  return { client: client as unknown as SupabaseClient, rpcCalls };
}
