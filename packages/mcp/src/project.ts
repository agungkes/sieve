import { Database } from "./db/sqlite";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { openDb } from "./db/client";
import { clearIdentityCache, type IdentityKind, legacyDbPath, projectDataDir, projectDbPath, projectIdentity, sieveHome } from "./paths";
import type { SessionEnv } from "./sandbox/runner";
import { cloudAuth } from "./auth/credentials";
import { createCloudAdapter } from "./sync/adapter";
import { createSyncWorker, type SyncWorker } from "./sync/worker";

/** Everything a session needs; the daemon caches the expensive parts so sessions themselves hold no state. */
export interface Project {
  root: string;
  env: SessionEnv;
  db: Database;
  sync: SyncWorker;
}

const dbs = new Map<string, Database>();
const syncs = new Map<string, SyncWorker>();

const ROW_COUNT_TABLES = ["sources", "chunks", "memories", "sync_outbox", "metrics", "sync_state"];

function rowCounts(db: Database): Record<string, number> {
  const present = new Set(db.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name));
  return Object.fromEntries(
    ROW_COUNT_TABLES.filter((t) => present.has(t)).map((t) => [t, db.query<{ n: number }, []>(`SELECT count(*) AS n FROM ${t}`).get()!.n]),
  );
}

/**
 * Copies an index from the old in-repo location (`<root>/.sieve/index.db`) to the data directory.
 * The old files are deleted only after the copy passes integrity_check and has the same row counts.
 * shortcut: a process still writing to the old file at that moment (an old non-daemon server) would lose those writes.
 */
export function migrateLegacyIndex(realRoot: string, target: string): "none" | "migrated" | { error: string } {
  const legacy = legacyDbPath(realRoot);
  if (!existsSync(legacy) || existsSync(target)) return "none";
  try {
    mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
    const source = new Database(legacy);
    source.exec("PRAGMA busy_timeout = 5000;");
    source.run("VACUUM INTO ?", [target]);
    const before = rowCounts(source);
    source.close();
    const copy = new Database(target, { readonly: true });
    const integrity = copy.query<{ integrity_check: string }, []>("PRAGMA integrity_check").get()?.integrity_check;
    const after = rowCounts(copy);
    copy.close();
    if (integrity !== "ok" || JSON.stringify(before) !== JSON.stringify(after)) {
      throw new Error(`copy did not verify (integrity ${integrity}, rows ${JSON.stringify(before)} vs ${JSON.stringify(after)})`);
    }
  } catch (e) {
    rmSync(target, { force: true });
    return { error: e instanceof Error ? e.message : String(e) };
  }
  // The verified copy is the index from here on. If the old file cannot be removed (Windows keeps open files locked),
  // it stays behind as a stale duplicate that `doctor` points out.
  try {
    for (const suffix of ["", "-wal", "-shm"]) rmSync(`${legacy}${suffix}`, { force: true });
    const legacyDir = dirname(legacy);
    if (existsSync(legacyDir) && readdirSync(legacyDir).length === 0) rmdirSync(legacyDir);
  } catch (e) {
    console.error(`sieve: moved the index, but could not delete ${legacy}: ${e instanceof Error ? e.message : String(e)}`);
  }
  return "migrated";
}

const projectsDir = () => join(sieveHome(), "projects");

const readLines = (file: string) => (existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean) : []);

function readIdentityKind(dir: string): IdentityKind | null {
  try {
    return (JSON.parse(readFileSync(join(dir, "identity.json"), "utf8")) as { kind?: IdentityKind }).kind ?? null;
  } catch {
    return null;
  }
}

/**
 * Greenfield projects change identity (folder path, then `git init`, then the first commit). When the new identity
 * has no index yet, take over a provisional one that this root used before, so memories carry over. Indexes keyed
 * by a commit are never taken over: a different repo at the same path must not inherit them.
 */
function provisionalIndexFor(realRoot: string, targetDir: string): string | null {
  if (!existsSync(projectsDir())) return null;
  const candidates = readdirSync(projectsDir())
    .map((name) => join(projectsDir(), name))
    .filter((dir) => dir !== targetDir && readIdentityKind(dir) !== "commit" && readIdentityKind(dir) !== null)
    .filter((dir) => readLines(join(dir, "roots.txt")).includes(realRoot) && existsSync(join(dir, "index.db")))
    .sort((a, b) => statSync(join(b, "index.db")).mtimeMs - statSync(join(a, "index.db")).mtimeMs);
  return candidates[0] ?? null;
}

export function adoptProvisionalIndex(realRoot: string, targetDir: string): string | null {
  if (existsSync(targetDir)) return null;
  const from = provisionalIndexFor(realRoot, targetDir);
  if (!from) return null;
  renameSync(from, targetDir);
  return from;
}

/**
 * The index file a project currently writes to, without renaming or migrating anything (that only happens when the
 * daemon opens the project). Hooks use this so they never create a new index next to one the daemon has not moved
 * yet. Returns null when an old in-repo index is still waiting to be migrated.
 */
export function currentIndexPath(realRoot: string): string | null {
  const target = projectDbPath(realRoot);
  if (existsSync(target)) return target;
  const provisional = provisionalIndexFor(realRoot, projectDataDir(realRoot));
  if (provisional) return join(provisional, "index.db");
  return existsSync(legacyDbPath(realRoot)) ? null : target;
}

/** Resolves (and on first use migrates or adopts) the index file for a project root. */
export function indexPathFor(realRoot: string): string {
  const target = projectDbPath(realRoot);
  adoptProvisionalIndex(realRoot, projectDataDir(realRoot));
  const migration = migrateLegacyIndex(realRoot, target);
  if (typeof migration === "object") {
    // Keep using the old file rather than starting an empty index next to it.
    console.error(`sieve: could not move ${legacyDbPath(realRoot)} (${migration.error}); using it in place`);
    return legacyDbPath(realRoot);
  }
  return target;
}

const roots = new Set<string>();
const indexPaths = new Map<string, string>();

/** Worktrees of one repo share an index, so the SQLite handle and the sync worker are cached per index file, not per root. */
export function openProject(root: string, env: SessionEnv): Project {
  const real = realpathSync(root);
  if (!statSync(real).isDirectory()) throw new Error(`Project root is not a directory: ${root}`);
  let path = indexPaths.get(real);
  if (!path) {
    path = indexPathFor(real);
    indexPaths.set(real, path);
  }
  let db = dbs.get(path);
  if (!db) {
    db = openDb(path);
    dbs.set(path, db);
  }
  if (!roots.has(real)) {
    roots.add(real);
    if (path === projectDbPath(real)) registerRoot(real);
  }
  // shortcut: two sessions on one index with different cloud settings get two workers draining one outbox; split outboxes per target if that ever matters.
  const sessions = env.SIEVE_CLOUD_SESSIONS !== "off";
  const cloud = cloudAuth(env, real);
  const syncKey = [path, cloud.url, cloud.key, cloud.projectId, sessions].join("\0");
  let sync = syncs.get(syncKey);
  if (!sync) {
    sync = createSyncWorker(db, createCloudAdapter(env, real), { sessions });
    sync.start();
    syncs.set(syncKey, sync);
  }
  return { root: real, env, db, sync };
}

/** `roots.txt` lists every checkout (main folder and worktrees) that used this index, for humans and `doctor`. */
/** Writes `identity.json` and adds the checkout to `roots.txt`, which provisional-index adoption relies on. */
export function registerRoot(real: string, dir = projectDataDir(real)): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, "roots.txt");
  const known = readLines(file);
  if (!known.includes(real)) writeFileSync(file, `${[...known, real].join("\n")}\n`);
  // A provisional index still being written by hooks keeps its own identity; the folder of the current id gets the current one.
  if (dir === projectDataDir(real)) {
    const identity = `${JSON.stringify(projectIdentity(real))}\n`;
    const file = join(dir, "identity.json");
    // Hooks call this on every event; skip the write when nothing changed.
    if (!existsSync(file) || readFileSync(file, "utf8") !== identity) writeFileSync(file, identity);
  }
}

export const openProjectRoots = (): string[] => [...roots];

export function closeAllProjects(): void {
  for (const db of dbs.values()) db.close();
  dbs.clear();
  syncs.clear();
  roots.clear();
  indexPaths.clear();
  clearIdentityCache();
}
