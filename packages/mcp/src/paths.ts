import { homedir } from "node:os";
import { spawnSync } from "node:child_process";
import { basename, dirname, join } from "node:path";
import { sha256 } from "./runtime";

/** Read at call time: os.homedir() can keep its startup value, which would ignore HOME overrides. */
export const userHome = (): string => process.env.HOME || homedir();

/** Everything sieve stores on this machine (daemon socket, per-project indexes); `SIEVE_HOME` moves it. */
export const sieveHome = (): string => process.env.SIEVE_HOME || join(userHome(), ".sieve");

const slug = (value: string) =>
  value
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[-.]+|-+$/g, "")
    .slice(0, 40) || "root";
const shortHash = (value: string) => sha256(value).slice(0, 8);

function git(root: string, args: string[]): string | null {
  try {
    const proc = spawnSync("git", ["-C", root, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
    return proc.status === 0 ? proc.stdout.trim() || null : null;
  } catch {
    return null;
  }
}

/** `commit` ids are permanent; `path` and `gitdir` ids are provisional and are renamed once a better one exists. */
export type IdentityKind = "commit" | "gitdir" | "path";
export interface ProjectIdentity {
  id: string;
  kind: IdentityKind;
}

const identities = new Map<string, ProjectIdentity>();

/**
 * Index identity for a project root. In a git repo with commits it is `<main repo name>-<first commit>`, identical for
 * every worktree and clone and stable across moves and renames. A repo without commits uses its git dir, a folder
 * outside git uses its real path; see `adoptProvisionalIndex` in project.ts for how those carry over.
 * Cached for the life of the process, so a running daemon never renames an index it has open.
 */
export function projectIdentity(realRoot: string): ProjectIdentity {
  const cached = identities.get(realRoot);
  if (cached) return cached;
  let identity: ProjectIdentity = { id: `${slug(basename(realRoot))}-${shortHash(realRoot)}`, kind: "path" };
  const common = git(realRoot, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  if (common) {
    const name = slug(basename(common) === ".git" ? basename(dirname(common)) : basename(common).replace(/\.git$/, ""));
    const firstCommit = git(realRoot, ["rev-list", "--max-parents=0", "HEAD"])?.split("\n").sort()[0];
    identity = firstCommit ? { id: `${name}-${firstCommit.slice(0, 8)}`, kind: "commit" } : { id: `${name}-${shortHash(common)}`, kind: "gitdir" };
  }
  identities.set(realRoot, identity);
  return identity;
}

export const projectId = (realRoot: string): string => projectIdentity(realRoot).id;

export const clearIdentityCache = (): void => identities.clear();

export const projectDataDir = (realRoot: string): string => join(sieveHome(), "projects", projectId(realRoot));

export const projectDbPath = (realRoot: string): string => join(projectDataDir(realRoot), "index.db");

/** Where versions before the move kept the index. */
export const legacyDbPath = (realRoot: string): string => join(realRoot, ".sieve", "index.db");
