import { review } from "./fixtures.test-helper.ts";
import { NOW } from "./fixtures.test-helper.ts";
import { guarded, itemData, ok, refuse, reply } from "./results.ts";

Deno.test("ok: one JSON text block, not an error", () => {
  const r = ok({ a: 1 });
  if (r.isError !== undefined) throw new Error("ok results carry no isError");
  if (r.content.length !== 1 || r.content[0].text !== '{"a":1}') throw new Error(JSON.stringify(r));
});

Deno.test("refuse: an error result carrying the reason", () => {
  const r = refuse("nope");
  if (r.isError !== true) throw new Error("refusals are errors");
  if (JSON.parse(r.content[0].text).error !== "nope") throw new Error(r.content[0].text);
});

Deno.test("reply: markdown first, data block second", () => {
  const r = reply("hello", { n: 1 });
  if (r.content.length !== 2 || r.content[0].text !== "hello") throw new Error(JSON.stringify(r));
  if (JSON.parse(r.content[1].text).tierbound_data.n !== 1) throw new Error(r.content[1].text);
  if ("isError" in r) throw new Error("a successful reply must not set isError");
});

Deno.test("reply: an error reply sets isError and keeps both blocks", () => {
  const r = reply("bad", { n: 1 }, true);
  if (r.isError !== true || r.content.length !== 2) throw new Error(JSON.stringify(r));
});

Deno.test("itemData: position, reference, id and version of one action", () => {
  const row = review(9);
  const d = itemData(row, 4, NOW);
  if (d.n !== 4 || d.action_id !== row.id || d.version !== row.payload_hash) throw new Error(JSON.stringify(d));
  if (d.ref !== "PR #9") throw new Error(`ref ${d.ref}`);
});

Deno.test("guarded: passes a result through", async () => {
  const r = await guarded(() => Promise.resolve(ok({ fine: true })));
  if (r.content[0].text !== '{"fine":true}') throw new Error(r.content[0].text);
});

Deno.test("guarded: turns an Error into a refusal", async () => {
  const r = await guarded(() => Promise.reject(new Error("db down")));
  if (!r.isError || JSON.parse(r.content[0].text).error !== "db down") throw new Error(JSON.stringify(r));
});

Deno.test("guarded: turns a thrown string into a refusal", async () => {
  const r = await guarded(() => Promise.reject("odd"));
  if (!r.isError || JSON.parse(r.content[0].text).error !== "odd") throw new Error(JSON.stringify(r));
});
