import { fakeSupabase } from "./fake_supabase.test-helper.ts";
import { comment, newIssue, review } from "./fixtures.test-helper.ts";
import { pick } from "./lookup.ts";

function failure(r: Awaited<ReturnType<typeof pick>>): string {
  if (r.ok) throw new Error(`expected a refusal, picked ${r.row.id}`);
  return r.message;
}

Deno.test("pick: a reference that selects one pending action", async () => {
  const rows = [review(9), comment(12)];
  const { client } = fakeSupabase({ pending: rows });
  const r = await pick(client, "PR #9", undefined, rows, false);
  if (!r.ok || r.row.id !== rows[0].id) throw new Error(`picked ${JSON.stringify(r)}`);
});

Deno.test("pick: text that is not a reference says how to write one", async () => {
  const { client } = fakeSupabase({ pending: [] });
  const message = failure(await pick(client, "the second thing", undefined, [], false));
  if (!message.includes('Use e.g. "PR #9"')) throw new Error(message);
});

Deno.test("pick: nothing pending matches", async () => {
  const rows = [review(9)];
  const { client } = fakeSupabase({ pending: rows });
  const message = failure(await pick(client, "PR #77", undefined, rows, false));
  if (!message.includes('Nothing waiting for your approval matches "PR #77"')) throw new Error(message);
});

Deno.test("pick: an action that was already decided says so", async () => {
  const decided = [review(9, { status: "approved" })];
  const { client } = fakeSupabase({ pending: [], decided });
  const message = failure(await pick(client, "PR #9", undefined, [], false));
  if (!message.includes("is approved, not proposed: it was already decided.")) throw new Error(message);
});

Deno.test("pick: two matches are listed with their list numbers", async () => {
  const rows = [review(9), comment(12), review(9)];
  const { client } = fakeSupabase({ pending: rows });
  const message = failure(await pick(client, "PR #9", undefined, rows, false));
  if (!message.includes("matches more than one pending action")) throw new Error(message);
  if (!message.includes("- 1. Review PR #9") || !message.includes("- 3. Review PR #9")) throw new Error(message);
});

Deno.test("pick: a stale version says the action changed", async () => {
  const rows = [review(9)];
  const { client } = fakeSupabase({ pending: rows });
  const message = failure(await pick(client, "PR #9", "f".repeat(64), rows, true));
  if (!message.includes("no longer matches what you saw")) throw new Error(message);
});

Deno.test("pick: deciding by list position needs the listing's version", async () => {
  const rows = [newIssue(4), review(9)];
  const { client } = fakeSupabase({ pending: rows });
  const message = failure(await pick(client, "2", undefined, rows, true));
  if (!message.includes("I don't have the listing it came from")) throw new Error(message);
});
