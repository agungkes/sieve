import { spawn } from "node:child_process";
import { existsSync, readdirSync, realpathSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import picomatch from "picomatch";
import { countProcessed } from "./metrics";

export const ROOT = resolve(process.env.SIEVE_ROOT ?? process.cwd());

const IGNORED_DIRS = new Set(["node_modules", ".git", ".sieve"]);
// Local secrets: never listed or grepped, git repo or not (an untracked .env is not always gitignored).
export const isSecretFile = (path: string): boolean => /(^|[\\/])\.env(\.[^\\/]*)?$/.test(path);
const MAX_GREP_FILE_BYTES = 2 * 1024 * 1024;

/** Resolves `path` against the project root and rejects anything that escapes it (including via symlinks). */
export function resolveInRoot(path: string, root = ROOT): string {
  const abs = resolve(root, path);
  const real = existsSync(abs) ? realpathSync(abs) : abs;
  const rootReal = realpathSync(root);
  if (real !== rootReal && !real.startsWith(rootReal + sep)) {
    throw new Error(`Path escapes project root: ${path}`);
  }
  return real;
}

export async function read(path: string): Promise<string> {
  const text = await readFile(resolveInRoot(path), "utf8");
  countProcessed(text);
  return text;
}

/**
 * Project files relative to ROOT. In a git repo this is `git ls-files` (respects .gitignore); elsewhere a glob walk
 * that skips node_modules, .git and .sieve. `.env*` files are left out in both cases.
 */
export async function listFiles(pattern = "**/*"): Promise<string[]> {
  return counted(await projectFiles(pattern));
}

// Uncounted listing for grep, which only reports what it matched.
async function projectFiles(pattern: string): Promise<string[]> {
  const match = picomatch(pattern, { dot: true });
  const out = await gitOrNull(["ls-files", "-co", "--exclude-standard"]);
  if (out !== null) {
    return out.split("\n").filter((f) => f && !isSecretFile(f) && match(f) && existsSync(join(ROOT, f)));
  }
  // shortcut: the fallback still walks into ignored dirs before filtering, slow on huge non-git trees.
  return (readdirSync(ROOT, { recursive: true, withFileTypes: true }) as import("node:fs").Dirent[])
    .filter((d) => d.isFile())
    .map((d) => join(d.parentPath, d.name).slice(ROOT.length + 1).replaceAll("\\", "/"))
    .filter((f) => match(f) && !isSecretFile(f) && !f.split("/").some((part) => IGNORED_DIRS.has(part)))
    .sort();
}

export interface GrepMatch {
  file: string;
  line: number;
  text: string;
}

export interface GrepOptions {
  glob?: string;
  ignoreCase?: boolean;
  /** Treat `pattern` as a literal string instead of a regex. */
  fixed?: boolean;
  maxResults?: number;
}

export async function grep(pattern: string, opts: GrepOptions = {}): Promise<GrepMatch[]> {
  const source = opts.fixed ? pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") : pattern;
  const re = new RegExp(source, opts.ignoreCase ? "i" : "");
  const max = opts.maxResults ?? 200;
  const matches: GrepMatch[] = [];
  for (const file of await projectFiles(opts.glob ?? "**/*")) {
    const abs = join(ROOT, file);
    if ((statSync(abs, { throwIfNoEntry: false })?.size ?? 0) > MAX_GREP_FILE_BYTES) continue;
    const text = await readFile(abs, "utf8");
    if (text.includes("\0")) continue;
    const lines = text.split("\n");
    for (let i = 0; i < lines.length; i++) {
      if (!re.test(lines[i]!)) continue;
      matches.push({ file, line: i + 1, text: lines[i]!.slice(0, 300) });
      if (matches.length >= max) return countedMatches(matches);
    }
  }
  return countedMatches(matches);
}

const counted = (files: string[]) => {
  countProcessed(files.join("\n"));
  return files;
};
const countedMatches = (matches: GrepMatch[]) => {
  countProcessed(matches.map((m) => `${m.file}:${m.line}:${m.text}`).join("\n"));
  return matches;
};

async function git(args: string[]): Promise<string> {
  const { out, err, code } = await new Promise<{ out: string; err: string; code: number | null }>((done, fail) => {
    const proc = spawn("git", args, { cwd: ROOT, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    let out = "";
    let err = "";
    proc.stdout.setEncoding("utf8").on("data", (d: string) => (out += d));
    proc.stderr.setEncoding("utf8").on("data", (d: string) => (err += d));
    proc.on("error", fail);
    proc.on("close", (code) => done({ out, err, code }));
  });
  if (code !== 0) throw new Error(`git ${args[0]} failed: ${err.trim()}`);
  return out;
}

/** Like git(), but returns null when ROOT is not inside a git repository (or git is missing); other failures still throw. */
async function gitOrNull(args: string[]): Promise<string | null> {
  try {
    return await git(args);
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    if (/not a git repository|ENOENT|No such file/i.test(message)) return null;
    throw e;
  }
}

export interface GitCommit {
  hash: string;
  author: string;
  date: string;
  subject: string;
}

export async function gitLog(opts: { limit?: number; path?: string; since?: string } = {}): Promise<GitCommit[]> {
  const args = ["log", `-n${opts.limit ?? 20}`, "--format=%H%x1f%an%x1f%aI%x1f%s"];
  if (opts.since) args.push(`--since=${opts.since}`);
  if (opts.path) args.push("--", opts.path);
  const out = (await gitOrNull(args)) ?? "";
  countProcessed(out);
  return out
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [hash = "", author = "", date = "", subject = ""] = line.split("\x1f");
      return { hash, author, date, subject };
    });
}

export interface GitStatus {
  isRepo: boolean;
  branch: string;
  files: Array<{ status: string; path: string }>;
}

/** Outside a git repository: `{ isRepo: false, branch: "", files: [] }` instead of throwing. */
export async function gitStatus(): Promise<GitStatus> {
  const out = await gitOrNull(["status", "--porcelain=v1", "-b"]);
  if (out === null) return { isRepo: false, branch: "", files: [] };
  countProcessed(out);
  const [head = "", ...rest] = out.split("\n");
  return {
    isRepo: true,
    branch: head.replace(/^## /, ""),
    files: rest.filter(Boolean).map((l) => ({ status: l.slice(0, 2).trim(), path: l.slice(3) })),
  };
}

export async function gitDiff(opts: { staged?: boolean; stat?: boolean; path?: string } = {}): Promise<string> {
  const args = ["diff", "--no-color"];
  if (opts.staged) args.push("--staged");
  if (opts.stat) args.push("--stat");
  if (opts.path) args.push("--", opts.path);
  const out = (await gitOrNull(args)) ?? "";
  countProcessed(out);
  return out;
}
