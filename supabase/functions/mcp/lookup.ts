// Resolving a human reference ("PR #9", "2", an id) to one pending action, or
// saying in plain words why it cannot be done.
import type { SupabaseClient } from "npm:@supabase/supabase-js@2";

import { type ActionRow, describe } from "./describe.ts";
import { parseRef, type Ref, resolve, type Resolution } from "./refs.ts";
import { decidedRows } from "./rows.ts";

type Picked = { ok: true; row: ActionRow } | { ok: false; message: string };

function candidateLines(rows: ActionRow[], pending: ActionRow[], now: Date): string {
  return rows.map((r: ActionRow) => {
    const d = describe(r, now);
    return `- ${pending.indexOf(r) + 1}. ${d.title} (${d.age}, ${d.summary})`;
  }).join("\n");
}

const WHY: Record<string, (text: string) => string> = {
  not_found: (text) => `Nothing waiting for your approval matches "${text}". List pending actions to see what is there.`,
  ambiguous: (text) => `"${text}" matches more than one pending action; say which one (by its number, or e.g. "owner/repo#9"):`,
  changed: (text) =>
    `"${text}" no longer matches what you saw: the action changed or the list moved since. Preview it again before deciding.`,
  needs_version: (text) =>
    `"${text}" is a position in a listing, and I don't have the listing it came from. List pending actions again, or use a reference like "PR #9".`,
};

async function notPending(supabase: SupabaseClient, ref: Ref, now: Date): Promise<string | null> {
  const decided = await decidedRows(supabase, ref);
  if (decided.length === 0) return null;
  const d = describe(decided[0], now);
  return `${d.title} is ${decided[0].status}, not proposed: it was already decided.`;
}

async function explain(
  supabase: SupabaseClient,
  ref: Ref,
  text: string,
  r: Resolution & { ok: false },
  pending: ActionRow[],
): Promise<string> {
  const now = new Date();
  const already = r.reason === "not_found" ? await notPending(supabase, ref, now) : null;
  if (already) return already;
  const lines = r.reason === "ambiguous" ? `\n${candidateLines(r.candidates, pending, now)}` : "";
  return WHY[r.reason](text) + lines;
}

// Resolve one human reference to one pending action, or say why not.
export async function pick(
  supabase: SupabaseClient,
  text: string,
  version: string | undefined,
  pending: ActionRow[],
  requireVersionForIndex: boolean,
): Promise<Picked> {
  const ref = parseRef(text);
  if (!ref) {
    return { ok: false, message: `I can't tell which action "${text}" means. Use e.g. "PR #9", "issue #7", or a list number.` };
  }
  const r = resolve(ref, version, pending, requireVersionForIndex);
  if (r.ok) return r;
  return { ok: false, message: await explain(supabase, ref, text, r, pending) };
}
