import { byteLen } from "@agungkes/sieve-core";

/** Outputs smaller than this are never folded. */
export const FOLD_MIN_BYTES = 1024;
const FOLD_MIN_SAVED = 768;
const JSON_FOLD_BYTES = 8192;
const JSON_KEEP_HEAD = 3;
const JSON_MAX_ITEMS = 20;

export interface Folded {
  text: string;
  /** What was folded, e.g. "599 passing tests", for the label. */
  notes: string[];
  saved: number;
}

// Success lines of common test runners; failures, errors and summaries never match.
const PASSING = [
  /^\s*\(pass\)\s/, // bun test
  /^\s*(✓|✔|√)\s/, // jest, vitest, mocha, bun
  /^\s*PASS\s+\S/, // jest file header
  /^\S+::\S+\s+PASSED(\s|$)/, // pytest -v
  /^\s*--- PASS: /, // go test -v
  /^\s*=== (RUN|PAUSE|CONT)\s/, // go test -v bookkeeping
  /^test \S+ \.\.\. ok$/, // cargo test
  /^\S+#\S+ = [\d.]+ s = \.$/, // minitest -v
];

const PROGRESS = [
  /^\s*\[\d+\/\d+\]\s/, // yarn steps
  /^\s*\d{1,3}(\.\d+)?%(\s|$)/,
  /^\s*(Downloading|Resolving|Fetching|Extracting|Linking|Installing|Building|Compiling)\b/i,
  /^\s*[+~]\s+[@\w./-]+@\d[\w.+-]*\s*$/, // "+ package@1.2.3" install listings
  /^npm (WARN|notice)\b/,
];

const LIBRARY_FRAME = [
  /^\s+at\s.*(node_modules[\\/]|node:internal|\(internal\/|bun:wrap|native)/, // JavaScript
  /^\s+File ".*([\\/]site-packages[\\/]|[\\/]lib[\\/]python\d[\d.]*[\\/])/, // Python frame line
  /^\s+[\w./\\-]*[\\/](go|golang)[\\/]src[\\/]/, // Go stdlib path line
  /^\s+at (java|javax|jdk|sun|kotlin)\./, // JVM
  /[\\/]gems[\\/]/, // Ruby gems
];

const matchesAny = (line: string, patterns: RegExp[]) => patterns.some((p) => p.test(line));

/** Keeps only the last frame of carriage-return progress redraws. */
const lastFrame = (line: string) => (line.includes("\r") ? line.slice(line.lastIndexOf("\r") + 1) : line);

/** Replaces each run of lines matching `patterns` (blank lines inside a run are absorbed) by one counted line. */
function foldRuns(lines: string[], patterns: RegExp[], minRun: number, label: (n: number) => string, counter: { n: number }): string[] {
  const out: string[] = [];
  let run: string[] = [];
  let matched = 0;
  const flush = () => {
    if (matched >= minRun) {
      out.push(label(matched));
      counter.n += matched;
    } else out.push(...run);
    run = [];
    matched = 0;
  };
  for (const line of lines) {
    if (matchesAny(line, patterns)) {
      run.push(line);
      matched++;
    } else if (!line.trim() && matched > 0) {
      run.push(line);
    } else {
      flush();
      out.push(line);
    }
  }
  flush();
  return out;
}

function collapseRepeats(lines: string[], counter: { n: number }): string[] {
  const out: string[] = [];
  for (let i = 0; i < lines.length; ) {
    let j = i + 1;
    while (j < lines.length && lines[j] === lines[i] && lines[i]!.trim()) j++;
    const n = j - i;
    if (n > 2) {
      out.push(`${lines[i]} (x${n})`);
      counter.n += n - 1;
    } else out.push(...lines.slice(i, j));
    i = j;
  }
  return out;
}

const ATTACHMENT_HEAD = /^(\s*attachment #\d+: .*?)\s*(\([^)]*\))?\s*─{3,}\s*$/; // Playwright list/line reporter
const RULE = /^\s*─{3,}\s*$/;

/** Shortens each Playwright `attachment #N: name (type) ───` ... `───` block to one line holding its first path. */
function foldAttachments(lines: string[], counter: { n: number }): string[] {
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const m = ATTACHMENT_HEAD.exec(lines[i]!);
    const end = m ? lines.findIndex((l, j) => j > i && j <= i + 12 && RULE.test(l)) : -1;
    if (!m || end < 0) {
      out.push(lines[i]!);
      continue;
    }
    const path = lines.slice(i + 1, end).find((l) => l.trim())?.trim();
    out.push(path ? `${m[1]}: ${path}` : m[1]!);
    counter.n++;
    i = end;
  }
  return out;
}

const GREP = /^([^\s:][^:]*):(\d+):(.*)$/;

/** Groups runs of `file:line:text` matches under one file header so the path is printed once. */
function groupMatches(lines: string[], counter: { n: number }): string[] {
  const out: string[] = [];
  for (let i = 0; i < lines.length; ) {
    const m = GREP.exec(lines[i]!);
    if (!m) {
      out.push(lines[i]!);
      i++;
      continue;
    }
    let j = i + 1;
    while (j < lines.length && GREP.exec(lines[j]!)?.[1] === m[1]) j++;
    if (j - i >= 3) {
      out.push(`${m[1]}:`);
      for (const line of lines.slice(i, j)) {
        const g = GREP.exec(line)!;
        out.push(`  ${g[2]}:${g[3]}`);
      }
      counter.n += j - i;
    } else out.push(...lines.slice(i, j));
    i = j;
  }
  return out;
}

/** Keeps every key; arrays over 20 items keep their first 3 and last 1 plus a count. */
function trimJson(value: unknown, counter: { n: number }): unknown {
  if (Array.isArray(value)) {
    const items = value.map((v) => trimJson(v, counter));
    if (items.length <= JSON_MAX_ITEMS) return items;
    const dropped = items.length - JSON_KEEP_HEAD - 1;
    counter.n += dropped;
    return [...items.slice(0, JSON_KEEP_HEAD), `... ${dropped} more items ...`, items.at(-1)];
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, trimJson(v, counter)]));
  }
  return value;
}

const STATUS_LINE = /^\[(exit -?\d+|timed out|exit null)[^\]]*\]$/;

/**
 * Deterministic, content-aware shortening of tool output, modelled on context-mode's output folding: passing tests,
 * progress noise, library stack frames, repeated lines, grep matches and long JSON arrays shrink to counted lines, and
 * Playwright attachment blocks to one line each.
 * Failing tests, error lines and summaries are left exactly as printed. The caller archives the full output.
 */
export function foldOutput(output: string): Folded {
  const before = byteLen(output);
  if (before < FOLD_MIN_BYTES) return { text: output, notes: [], saved: 0 };
  const notes: string[] = [];

  // A whole-output JSON document (sieve_execute appends a status line after it).
  const lines0 = output.split("\n");
  const status = lines0.length > 1 && STATUS_LINE.test(lines0.at(-1)!.trim()) ? lines0.at(-1)! : null;
  const body = status ? lines0.slice(0, -1).join("\n") : output;
  if (byteLen(body) > JSON_FOLD_BYTES && /^\s*[[{]/.test(body)) {
    try {
      const counter = { n: 0 };
      const trimmed = JSON.stringify(trimJson(JSON.parse(body), counter), null, 1);
      if (counter.n > 0) {
        const text = status ? `${trimmed}\n${status}` : trimmed;
        return { text, notes: [`${counter.n} JSON array items`], saved: before - byteLen(text) };
      }
    } catch {}
  }

  let lines = lines0.map(lastFrame);
  const passed = { n: 0 };
  lines = foldRuns(lines, PASSING, 3, (n) => `... ${n} passing tests folded`, passed);
  const progress = { n: 0 };
  lines = foldRuns(lines, PROGRESS, 3, (n) => `... ${n} progress lines folded`, progress);
  const frames = { n: 0 };
  lines = foldRuns(lines, LIBRARY_FRAME, 2, (n) => `    ... ${n} library frames`, frames);
  const attachments = { n: 0 };
  lines = foldAttachments(lines, attachments);
  const repeats = { n: 0 };
  lines = collapseRepeats(lines, repeats);
  const grouped = { n: 0 };
  lines = groupMatches(lines, grouped);

  if (passed.n) notes.push(`${passed.n} passing tests`);
  if (progress.n) notes.push(`${progress.n} progress lines`);
  if (frames.n) notes.push(`${frames.n} library stack frames`);
  if (attachments.n) notes.push(`${attachments.n} attachment blocks`);
  if (repeats.n) notes.push(`${repeats.n} repeated lines`);
  if (grouped.n) notes.push(`${grouped.n} matches grouped by file`);
  const text = lines.join("\n");
  return { text, notes, saved: before - byteLen(text) };
}

/** Folding is worth it only when it removes at least 768 bytes and 10% of the output. */
export const foldIsWorthIt = (output: string, folded: Folded): boolean =>
  byteLen(output) >= FOLD_MIN_BYTES && folded.saved >= FOLD_MIN_SAVED && folded.saved >= byteLen(output) * 0.1;
