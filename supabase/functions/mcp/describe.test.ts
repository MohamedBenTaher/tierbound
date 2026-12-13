// Run: deno test supabase/functions/mcp/describe.test.ts
import { type ActionRow, describe } from "./describe.ts";

const NOW = new Date("2026-12-01T12:00:00Z");
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

function rowAged(ms: number): ActionRow {
  return {
    id: "00000000-0000-0000-0000-000000000001",
    kind: "github_comment",
    target: { repo: "o/r", issue_number: 1 },
    payload: { body: "hi" },
    payload_hash: "0".repeat(64),
    status: "proposed",
    created_at: new Date(NOW.getTime() - ms).toISOString(),
  };
}

const CASES: [string, number, string][] = [
  ["under a minute", 30_000, "just now"],
  ["a future timestamp", -5 * MINUTE, "just now"],
  ["one minute", MINUTE, "1 minute ago"],
  ["minutes", 59 * MINUTE, "59 minutes ago"],
  ["one hour", HOUR, "1 hour ago"],
  ["hours", 23 * HOUR + 59 * MINUTE, "23 hours ago"],
  ["one day", DAY, "1 day ago"],
  ["days", 6 * DAY + 23 * HOUR, "6 days ago"],
  ["one week", 7 * DAY, "1 week ago"],
  ["weeks", 15 * DAY, "2 weeks ago"],
  ["many weeks", 100 * DAY, "14 weeks ago"],
];

for (const [name, ms, want] of CASES) {
  Deno.test(`age: ${name}`, () => {
    const got = describe(rowAged(ms), NOW).age;
    if (got !== want) throw new Error(`age = ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
  });
}
