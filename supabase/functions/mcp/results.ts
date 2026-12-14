// Shapes every MCP tool answers with: a markdown text for the human plus,
// where a client needs ids and versions, a separate data block.
import { type ActionRow, describe } from "./describe.ts";

export type ToolResult = {
  content: { type: "text"; text: string }[];
  isError?: boolean;
};

export function ok(data: unknown): ToolResult {
  return { content: [{ type: "text", text: JSON.stringify(data) }] };
}

export function refuse(error: string): ToolResult {
  return {
    content: [{ type: "text", text: JSON.stringify({ ok: false, error }) }],
    isError: true,
  };
}

// Markdown for the human, then a data block for the client (ids, versions).
export function reply(markdown: string, data: unknown, isError = false): ToolResult {
  const result: ToolResult = {
    content: [{ type: "text", text: markdown }, { type: "text", text: JSON.stringify({ tierbound_data: data }) }],
  };
  if (isError) result.isError = true;
  return result;
}

// The data block entry for one action: its position, reference, id and version.
export function itemData(row: ActionRow, n: number, now: Date) {
  return { n, ref: describe(row, now).ref, action_id: row.id, version: row.payload_hash };
}

export async function guarded(fn: () => Promise<ToolResult>): Promise<ToolResult> {
  try {
    return await fn();
  } catch (err) {
    return refuse(err instanceof Error ? err.message : String(err));
  }
}
