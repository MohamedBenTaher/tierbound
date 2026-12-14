import { fakeSupabase } from "../fake_supabase.test-helper.ts";
import { comment, review } from "../fixtures.test-helper.ts";
import { approveItems, decideMany } from "./decide.ts";

function text(r: { content: { text: string }[] }): string {
  return r.content[0].text;
}

Deno.test("approveItems: a list wins over a single reference", () => {
  const items = approveItems({ items: [{ ref: "PR #9", version: "v" }], ref: "PR #10" });
  if (items.length !== 1 || items[0].ref !== "PR #9") throw new Error(JSON.stringify(items));
});

Deno.test("approveItems: one reference with its version", () => {
  const items = approveItems({ ref: "PR #9", version: "v" });
  if (JSON.stringify(items) !== JSON.stringify([{ ref: "PR #9", version: "v" }])) throw new Error(JSON.stringify(items));
});

Deno.test("approveItems: the original {action_id, payload_hash} form", () => {
  const items = approveItems({ action_id: "id-1", payload_hash: "h" });
  if (JSON.stringify(items) !== JSON.stringify([{ ref: "id-1", version: "h" }])) throw new Error(JSON.stringify(items));
});

Deno.test("approveItems: nothing named", () => {
  if (approveItems({}).length !== 0) throw new Error("expected no items");
});

Deno.test("decideMany: approving passes the version the human saw", async () => {
  const rows = [review(9), comment(12)];
  const { client, rpcCalls } = fakeSupabase({ pending: rows });
  const r = await decideMany(client, [{ ref: "PR #9", version: rows[0].payload_hash }], "approved");
  if (r.isError) throw new Error(text(r));
  if (!text(r).includes("Approved; the effector will post it once.")) throw new Error(text(r));
  if (rpcCalls.length !== 1) throw new Error(`rpc calls: ${rpcCalls.length}`);
  const args = rpcCalls[0].args;
  if (rpcCalls[0].fn !== "tierbound_decide_action" || args.p_action_id !== rows[0].id) throw new Error(JSON.stringify(rpcCalls));
  if (args.p_decision !== "approved" || args.p_expected_hash !== rows[0].payload_hash) throw new Error(JSON.stringify(args));
});

Deno.test("decideMany: approving without a version is refused and decides nothing", async () => {
  const rows = [review(9)];
  const { client, rpcCalls } = fakeSupabase({ pending: rows });
  const r = await decideMany(client, [{ ref: "PR #9" }], "approved");
  if (!r.isError || !text(r).includes("preview")) throw new Error(text(r));
  if (rpcCalls.length !== 0) throw new Error("an approval without a version reached the database");
});

Deno.test("decideMany: rejecting needs no version and records the reason", async () => {
  const rows = [review(9)];
  const { client, rpcCalls } = fakeSupabase({ pending: rows });
  const r = await decideMany(client, [{ ref: "PR #9" }], "rejected", "not now");
  if (r.isError || !text(r).includes("Rejected.")) throw new Error(text(r));
  const args = rpcCalls[0].args;
  if (args.p_decision !== "rejected" || args.p_expected_hash !== null || args.p_reason !== "not now") throw new Error(JSON.stringify(args));
});

Deno.test("decideMany: a newer proposal for the same PR blocks approving the older one", async () => {
  const older = review(9, { created_at: "2026-12-01T11:00:00.000Z" });
  const newer = review(9, { created_at: "2026-12-01T11:30:00.000Z" });
  const { client, rpcCalls } = fakeSupabase({ pending: [newer, older] });
  const r = await decideMany(client, [{ ref: older.id, version: older.payload_hash }], "approved");
  if (!r.isError || !text(r).includes("a newer proposal replaces")) throw new Error(text(r));
  if (rpcCalls.length !== 0) throw new Error("a superseded review reached the database");
});

Deno.test("decideMany: the newest proposal can still be approved", async () => {
  const older = review(9, { created_at: "2026-12-01T11:00:00.000Z" });
  const newer = review(9, { created_at: "2026-12-01T11:30:00.000Z" });
  const { client, rpcCalls } = fakeSupabase({ pending: [newer, older] });
  const r = await decideMany(client, [{ ref: newer.id, version: newer.payload_hash }], "approved");
  if (r.isError || rpcCalls.length !== 1 || rpcCalls[0].args.p_action_id !== newer.id) throw new Error(text(r));
});

Deno.test("decideMany: a refusal from the database is reported, not swallowed", async () => {
  const rows = [review(9)];
  const { client } = fakeSupabase({ pending: rows, rpcError: () => "payload_hash does not match" });
  const r = await decideMany(client, [{ ref: "PR #9", version: rows[0].payload_hash }], "approved");
  if (!r.isError || !text(r).includes("Refused: payload_hash does not match")) throw new Error(text(r));
});

Deno.test("decideMany: each item is decided on its own", async () => {
  const rows = [review(9), comment(12)];
  const { client, rpcCalls } = fakeSupabase({ pending: rows });
  const r = await decideMany(client, [
    { ref: "PR #9", version: rows[0].payload_hash },
    { ref: "issue #77", version: "f".repeat(64) },
  ], "approved");
  if (r.isError) throw new Error("one item was decided; the call is not an error");
  if (!text(r).startsWith("1 of 2 approved:")) throw new Error(text(r));
  if (rpcCalls.length !== 1) throw new Error(`rpc calls: ${rpcCalls.length}`);
});
