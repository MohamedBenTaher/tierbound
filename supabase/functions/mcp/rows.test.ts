import { fakeSupabase } from "./fake_supabase.test-helper.ts";
import { comment, review } from "./fixtures.test-helper.ts";
import { parseRef } from "./refs.ts";
import { decidedRows, pendingRows } from "./rows.ts";

Deno.test("pendingRows: returns the pending actions in the order the database gave them", async () => {
  const rows = [comment(12), review(9)];
  const { client } = fakeSupabase({ pending: rows });
  const got = await pendingRows(client);
  if (got.map((r) => r.id).join() !== rows.map((r) => r.id).join()) throw new Error("order changed");
});

Deno.test("decidedRows: a reference narrows the decided actions", async () => {
  const decided = [review(9, { status: "approved" }), review(10, { status: "rejected" })];
  const { client } = fakeSupabase({ pending: [], decided });
  const ref = parseRef("PR #10");
  if (!ref) throw new Error("PR #10 should parse");
  const got = await decidedRows(client, ref);
  if (got.length !== 1 || got[0].id !== decided[1].id) throw new Error(JSON.stringify(got.map((r) => r.id)));
});

Deno.test("decidedRows: an id reference asks for exactly that row", async () => {
  const decided = [review(9, { status: "approved" }), review(10, { status: "rejected" })];
  const { client } = fakeSupabase({ pending: [], decided });
  const ref = parseRef(decided[0].id);
  if (!ref) throw new Error("an id should parse");
  const got = await decidedRows(client, ref);
  if (got.length !== 1 || got[0].id !== decided[0].id) throw new Error(JSON.stringify(got.map((r) => r.id)));
});

Deno.test("decidedRows: nothing decided matches", async () => {
  const { client } = fakeSupabase({ pending: [], decided: [review(9, { status: "approved" })] });
  const ref = parseRef("issue #99");
  if (!ref) throw new Error("issue #99 should parse");
  if ((await decidedRows(client, ref)).length !== 0) throw new Error("expected no rows");
});
