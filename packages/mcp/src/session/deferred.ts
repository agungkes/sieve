import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { byteLen } from "@agungkes/sieve-core";
import { openDb } from "../db/client";
import { indexContent, indexContentInPieces, sourceIdOf } from "../db/fts";
import type { Database } from "../db/sqlite";
import { sieveHome } from "../paths";
import { currentIndexPath } from "../project";
import { runArgs, SESSION_HOOK_PATH } from "../runtime";
import type { PendingIndex } from "./events";

/**
 * The FTS insert costs about 0.25 s per MB and Claude Code kills a hook after 5 s, so output over 1 MB is indexed by a
 * detached process after the hook has exited. Its job file survives a kill or a reboot and is picked up again later.
 */
export const INLINE_INDEX_BYTES = 1 << 20;
const ORPHAN_MS = 10 * 60_000;
export const INDEX_PENDING_FLAG = "--index-pending";

// Between pieces: long enough for a hook waiting on the lock (its busy handler sleeps up to 25 ms early on) to get it.
const PIECE_PAUSE_MS = 30;

const pendingDir = () => join(sieveHome(), "pending");
const pause = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

interface Job extends PendingIndex {
  root: string;
}

export function indexSessionOutput(db: Database, root: string, pending: PendingIndex): void {
  if (byteLen(pending.content) <= INLINE_INDEX_BYTES) {
    indexContent(db, pending.content, { label: pending.label, kind: "session" });
    return;
  }
  const dir = pendingDir();
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, `${sourceIdOf(pending.content)}.json`);
  // Write then rename, so a job file is never half written.
  writeFileSync(`${file}.tmp`, JSON.stringify({ root, ...pending } satisfies Job), { mode: 0o600 });
  renameSync(`${file}.tmp`, file);
  spawnIndexer(file);
}

/** On SessionStart: restarts jobs whose indexer died (killed, machine rebooted). */
export function resumePendingIndex(): void {
  if (staleJobs().length) spawnIndexer();
}

function spawnIndexer(file?: string): void {
  const [cmd, ...args] = runArgs(SESSION_HOOK_PATH);
  spawn(cmd!, [...args, INDEX_PENDING_FLAG, ...(file ? [file] : [])], { detached: true, stdio: "ignore", windowsHide: true }).unref();
}

function staleJobs(): string[] {
  let names: string[];
  try {
    names = readdirSync(pendingDir());
  } catch {
    return [];
  }
  const stale: string[] = [];
  for (const name of names) {
    const path = join(pendingDir(), name);
    const age = Date.now() - (statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? Date.now());
    if (age < ORPHAN_MS) continue;
    if (name.endsWith(".tmp")) rmSync(path, { force: true }); // a hook killed before its rename
    else if (name.endsWith(".json")) stale.push(path);
  }
  return stale;
}

/** The detached indexer: its own job, then any stale one. A job file is removed once its source is in the index. */
export function runPendingIndex(file?: string): void {
  for (const job of [...(file ? [file] : []), ...staleJobs().filter((f) => f !== file)]) indexJob(job);
}

function indexJob(file: string): void {
  let job: Job;
  try {
    job = JSON.parse(readFileSync(file, "utf8")) as Job;
  } catch (e) {
    // Gone means another indexer finished it; anything else is a corrupt file that would fail forever.
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") rmSync(file, { force: true });
    return;
  }
  // Never create an index: the project may have been removed or its index moved since the hook ran.
  const path = currentIndexPath(job.root);
  if (path && existsSync(path)) {
    const db = openDb(path);
    try {
      indexContentInPieces(db, job.content, { label: job.label, kind: "session" }, () => pause(PIECE_PAUSE_MS));
    } finally {
      db.close();
    }
  }
  rmSync(file, { force: true });
}
