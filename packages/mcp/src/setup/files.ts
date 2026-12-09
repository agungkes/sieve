import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

export const BLOCK_START = "<!-- sieve:start -->";
export const BLOCK_END = "<!-- sieve:end -->";

export type Json = Record<string, unknown>;

/** Missing or empty file reads as {}; invalid JSON throws so we never overwrite a file we could not parse. */
export async function readJson(path: string): Promise<Json> {
  if (!existsSync(path)) return {};
  const raw = await readFile(path, "utf8");
  if (!raw.trim()) return {};
  try {
    const value = JSON.parse(raw) as unknown;
    if (value && typeof value === "object" && !Array.isArray(value)) return value as Json;
  } catch {}
  throw new Error(`${path} is not a valid JSON object; fix it first, nothing was changed`);
}

/** Writes JSON, keeping a one-step backup (`<file>.sieve.bak`) of any file that already existed. */
export async function writeJson(path: string, value: Json): Promise<void> {
  mkdirSync(dirname(path), { recursive: true });
  if (existsSync(path)) copyFileSync(path, `${path}.sieve.bak`);
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`);
}

export function extractBlock(text: string): string | null {
  const start = text.indexOf(BLOCK_START);
  const end = text.indexOf(BLOCK_END);
  return start >= 0 && end > start ? text.slice(start + BLOCK_START.length, end).trim() : null;
}

/** Inserts or replaces the marked sieve block, leaving everything else in the file untouched. */
export function upsertBlock(current: string, body: string): string {
  const block = `${BLOCK_START}\n${body.trim()}\n${BLOCK_END}`;
  const start = current.indexOf(BLOCK_START);
  const end = current.indexOf(BLOCK_END);
  if (start >= 0 && end > start) return current.slice(0, start) + block + current.slice(end + BLOCK_END.length);
  return current.trim() ? `${current.trimEnd()}\n\n${block}\n` : `${block}\n`;
}

export async function writeText(path: string, text: string): Promise<void> {
  mkdirSync(dirname(path), { recursive: true });
  await writeFile(path, text);
}

/** Removes the marked sieve block (and the blank line before it); returns the text unchanged when there is none. */
export function removeBlock(current: string): string {
  const start = current.indexOf(BLOCK_START);
  const end = current.indexOf(BLOCK_END);
  if (start < 0 || end < start) return current;
  const before = current.slice(0, start).replace(/\n+$/, "");
  const after = current.slice(end + BLOCK_END.length).replace(/^\n+/, "");
  return [before, after].filter(Boolean).join("\n\n") + (before || after ? "\n" : "");
}

