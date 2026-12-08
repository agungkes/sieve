import { byteLen, truncateBytes } from "./text";

export const RECALL_MAX_BYTES = 2048;

export interface MemoryView {
  key: string;
  content: string;
  tags: string[];
  scope?: string;
  updated_at: number;
}

export function formatMemories(memories: MemoryView[], query: string | undefined, max = RECALL_MAX_BYTES): string {
  if (!memories.length) return query ? `No memories match "${query}".` : "No memories saved yet.";
  const entries: string[] = [];
  let left = max - 40;
  for (const m of memories) {
    const tags = m.tags.length ? ` [${m.tags.join(", ")}]` : "";
    const header = `- ${m.key}${tags} (${m.scope ?? "cloud"}, ${new Date(m.updated_at).toISOString().slice(0, 10)})\n  `;
    if (left - byteLen(header) < 40) break;
    const entry = header + truncateBytes(m.content.replace(/\n/g, "\n  "), left - byteLen(header));
    entries.push(entry);
    left -= byteLen(entry) + 1;
  }
  const omitted = memories.length - entries.length;
  const out = entries.join("\n") + (omitted ? `\n(+${omitted} more, narrow the query)` : "");
  return truncateBytes(out, max);
}
