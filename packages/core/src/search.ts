import { truncateBytes } from "./text";

export const SNIPPET_BYTES = 800;
const RRF_K = 60;

export interface Hit {
  sourceId: string;
  label: string;
  heading: string;
  snippet: string;
  score: number;
}

/** Word tokens OR-ed together and quoted, so FTS5 operators in user input are inert. */
export function ftsQuery(q: string): string | null {
  const terms = q.match(/[\p{L}\p{N}_]+/gu);
  return terms ? terms.map((t) => `"${t}"`).join(" OR ") : null;
}

const quote = (t: string) => `"${t.replaceAll('"', '""')}"`;

/** Whitespace-delimited terms (punctuation kept, for symbols and paths) plus the whole phrase. Trigram needs 3+ chars. */
export function trigramQuery(q: string): string | null {
  const terms = q.split(/\s+/).filter((t) => [...t].length >= 3);
  const phrase = q.trim();
  if (terms.length > 1) terms.push(phrase);
  return terms.length ? terms.map(quote).join(" OR ") : null;
}

/** Lowercased terms used to center snippets: every word plus the full query. */
export const snippetTerms = (query: string): string[] =>
  [...(query.toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? []), query.trim().toLowerCase()].filter(Boolean);

export function makeSnippet(content: string, terms: string[]): string {
  const lower = content.toLowerCase();
  const positions = terms.map((t) => lower.indexOf(t)).filter((p) => p >= 0);
  const first = positions.length ? Math.min(...positions) : 0;
  let start = Math.max(0, first - 200);
  if (start > 0) {
    const lineStart = content.lastIndexOf("\n", first);
    if (lineStart >= start) start = lineStart + 1;
  }
  const prefix = start > 0 ? "..." : "";
  return prefix + truncateBytes(content.slice(start), SNIPPET_BYTES - prefix.length);
}

/** Reciprocal Rank Fusion: each list adds 1 / (60 + rank) per row; a failed (null) list contributes nothing. */
export function fuseRanked<T>(lists: Array<T[] | null>, key: (row: T) => string | number, limit: number) {
  const fused = new Map<string | number, { row: T; score: number }>();
  for (const list of lists) {
    list?.forEach((row, i) => {
      const entry = fused.get(key(row)) ?? { row, score: 0 };
      entry.score += 1 / (RRF_K + i + 1);
      fused.set(key(row), entry);
    });
  }
  return [...fused.values()].sort((a, b) => b.score - a.score).slice(0, limit);
}

export function formatHits(query: string, hits: Hit[]): string {
  if (!hits.length) return `## "${query}": no matches`;
  const body = hits.map((h, i) => {
    const where = [h.sourceId, h.label, h.heading].filter(Boolean).join(" | ");
    return `[${i + 1}] ${where}\n${h.snippet}`;
  });
  return `## "${query}" (${hits.length} hits)\n${body.join("\n\n")}`;
}
