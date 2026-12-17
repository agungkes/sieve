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

/** Terms used to center snippets: every word plus the full query, as typed (makeSnippet matches case-insensitively). */
export const snippetTerms = (query: string): string[] =>
  [...(query.match(/[\p{L}\p{N}_]+/gu) ?? []), query.trim()].filter(Boolean);

const escapeRegExp = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function makeSnippet(content: string, terms: string[]): string {
  // Match in the original string: toLowerCase() can change its length (İ becomes i + U+0307) and shift every offset.
  const positions = terms.map((t) => content.search(new RegExp(escapeRegExp(t), "iu"))).filter((p) => p >= 0);
  const first = positions.length ? Math.min(...positions) : 0;
  let start = Math.max(0, first - 200);
  if (start > 0) {
    const lineStart = content.lastIndexOf("\n", first);
    if (lineStart >= start) start = lineStart + 1;
    else if (/[\uDC00-\uDFFF]/.test(content[start]!)) start++; // never begin inside a surrogate pair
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
