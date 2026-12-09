import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFile, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { SDK_PATH, which } from "../runtime";

export const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_OUTPUT_BYTES = 16 * 1024 * 1024;
/** Variables Windows programs (cmd.exe, Bun, git) need to start at all; none of them carry secrets. */
export const WINDOWS_BASE_ENV = ["SystemRoot", "ComSpec", "PATHEXT", "TEMP", "TMP", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "WINDIR"];
const ENV_ALLOW = ["PATH", "HOME", "USER", "LOGNAME", "LANG", "LC_ALL", "LC_CTYPE", "TERM", "TMPDIR", "TZ", ...WINDOWS_BASE_ENV];

const isWindows = process.platform === "win32";

/** `sh -c` where it exists (always on macOS/Linux, with Git for Windows on Windows), otherwise `cmd.exe /d /s /c`. */
export function shellCommand(code: string, env: Record<string, string | undefined> = process.env): string[] {
  if (!isWindows) return ["sh", "-c", code];
  const sh = which("sh", env.PATH ?? env.Path ?? "");
  return sh ? [sh, "-c", code] : ["cmd.exe", "/d", "/s", "/c", code];
}

/** Kills a child and everything it started. Windows has no process groups, so use taskkill's tree mode there. */
function killTree(pid: number, fallback: () => void): void {
  if (isWindows) {
    spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
    return;
  }
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    fallback();
  }
}

export type Language = "typescript" | "javascript" | "shell" | "python";

export interface RunResult {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  timedOut: boolean;
  truncated: boolean;
  durationMs: number;
  /** Bytes the script read through `sdk` (TypeScript/JavaScript only). */
  sdkBytes?: number;
}

const SYNC_VARS = ["SIEVE_CLOUD_URL", "SIEVE_API_KEY", "SIEVE_PROJECT_ID", "SIEVE_CLOUD_SESSIONS", "SIEVE_ENV_ALLOW"];

export type SessionEnv = Record<string, string>;

const allowedKeys = (source: Record<string, string | undefined>) => [
  ...ENV_ALLOW,
  ...(source.SIEVE_ENV_ALLOW ?? "").split(",").map((s) => s.trim()).filter(Boolean),
];

/** What a client session hands to the daemon: allowlisted variables plus the sync settings, nothing else. */
export function forwardedEnv(source: Record<string, string | undefined> = process.env): SessionEnv {
  const env: SessionEnv = {};
  for (const key of [...allowedKeys(source), ...SYNC_VARS]) {
    const value = source[key];
    if (value !== undefined) env[key] = value;
  }
  return env;
}

/** Only allowlisted variables reach child processes; extend with SIEVE_ENV_ALLOW="GITHUB_TOKEN,OTHER". */
export function sanitizedEnv(source: Record<string, string | undefined>, root: string): SessionEnv {
  const env: SessionEnv = { SIEVE_ROOT: root, NO_COLOR: "1", FORCE_COLOR: "0" };
  for (const key of allowedKeys(source)) {
    const value = source[key];
    if (value !== undefined) env[key] = value;
  }
  return env;
}

export interface RunOptions {
  root: string;
  env: SessionEnv;
  timeoutMs?: number;
  /** Set by sieve itself (never taken from the caller's env), e.g. the sdk metrics file. */
  extraEnv?: Record<string, string>;
}

const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;

export async function run(cmd: string[], { root, env, timeoutMs = DEFAULT_TIMEOUT_MS, extraEnv }: RunOptions): Promise<RunResult> {
  const started = performance.now();
  // POSIX: own process group so a timeout also kills grandchildren that would otherwise keep the pipes open.
  const proc = spawn(cmd[0]!, cmd.slice(1), {
    cwd: root,
    env: { ...sanitizedEnv(env, root), ...extraEnv },
    stdio: ["ignore", "pipe", "pipe"],
    detached: !isWindows,
    windowsHide: true,
  });
  // Stop waiting for EOF once we kill: a grandchild that escaped the kill (msys processes on Windows can) may hold the pipes open.
  const killGroup = () => {
    if (proc.pid) killTree(proc.pid, () => proc.kill("SIGKILL"));
    proc.stdout.destroy();
    proc.stderr.destroy();
  };
  let timedOut = false;
  let truncated = false;
  const timer = setTimeout(() => {
    timedOut = true;
    killGroup();
  }, timeoutMs);

  let budget = MAX_OUTPUT_BYTES;
  const collect = (stream: NodeJS.ReadableStream, parts: Buffer[]) =>
    stream.on("data", (chunk: Buffer) => {
      if (!budget) return;
      if (chunk.byteLength > budget) {
        parts.push(chunk.subarray(0, budget));
        budget = 0;
        truncated = true;
        killGroup();
        return;
      }
      budget -= chunk.byteLength;
      parts.push(chunk);
    });
  const out: Buffer[] = [];
  const err: Buffer[] = [];
  collect(proc.stdout, out);
  collect(proc.stderr, err);
  const text = (parts: Buffer[]) => new TextDecoder().decode(Buffer.concat(parts)).replace(ANSI, "");

  try {
    // "close" waits for both pipes to end as well as for the exit, like reading them to EOF did.
    const exitCode = await new Promise<number | null>((done, fail) => {
      proc.on("error", fail);
      proc.on("close", (code) => done(code));
    });
    return { stdout: text(out), stderr: text(err), exitCode, timedOut, truncated, durationMs: performance.now() - started };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The user's Python 3: `python3`, then `python`, then the Windows `py -3` launcher. The Microsoft Store stub
 * (`WindowsApps\\python.exe`) is skipped: it opens the Store instead of running anything.
 */
export function pythonCommand(env: Record<string, string | undefined> = process.env): string[] | null {
  const PATH = env.PATH ?? env.Path ?? "";
  for (const name of ["python3", "python"]) {
    const found = which(name, PATH);
    if (found && !/[\\/]WindowsApps[\\/]/i.test(found)) return [found];
  }
  const launcher = isWindows ? which("py", PATH) : null;
  return launcher ? [launcher, "-3"] : null;
}

/**
 * TS/JS runs on Bun when there is one (faster startup), otherwise on this Node, which strips the types itself.
 * The argv ends with the script path.
 */
export function scriptCommand(env: Record<string, string | undefined> = process.env): string[] {
  if (process.versions.bun) return [process.execPath];
  const bun = which("bun", env.PATH ?? env.Path ?? "");
  return bun ? [bun] : [process.execPath, "--disable-warning=ExperimentalWarning"];
}

/**
 * Shell runs via `sh -c` (or cmd.exe); TS/JS is written to a temp file with `sdk` pre-imported (see scriptCommand);
 * Python runs with the user's interpreter in isolated mode and has no `sdk`.
 */
export async function runCode(language: Language, code: string, opts: RunOptions): Promise<RunResult> {
  if (language === "shell") return run(shellCommand(code, opts.env), opts);
  if (language === "python") {
    const python = pythonCommand(opts.env);
    if (!python) throw new Error("No Python 3 found on PATH (tried python3, python, py -3). Install Python or use language: \"typescript\".");
    const file = join(tmpdir(), `sieve-exec-${randomUUID()}.py`);
    await writeFile(file, code.endsWith("\n") ? code : `${code}\n`);
    try {
      // -I: ignore PYTHON* env vars and user site-packages, and keep the temp dir off sys.path. -X utf8: UTF-8 stdout on Windows.
      return await run([...python, "-I", "-X", "utf8", file], opts);
    } finally {
      await unlink(file).catch(() => {});
    }
  }
  const id = randomUUID();
  // .mts/.mjs: always ES modules, so the import and top-level await work on Node too.
  const file = join(tmpdir(), `sieve-exec-${id}.${language === "typescript" ? "mts" : "mjs"}`);
  const metrics = join(tmpdir(), `sieve-metrics-${id}`);
  await writeFile(file, `import { sdk } from ${JSON.stringify(pathToFileURL(SDK_PATH).href)};\n${code}\n`);
  try {
    const result = await run([...scriptCommand(opts.env), file], { ...opts, extraEnv: { ...opts.extraEnv, SIEVE_METRICS_FILE: metrics } });
    const sdkBytes = Number(await readFile(metrics, "utf8").catch(() => "0"));
    return { ...result, sdkBytes: Number.isFinite(sdkBytes) ? sdkBytes : 0 };
  } finally {
    await unlink(file).catch(() => {});
    await unlink(metrics).catch(() => {});
  }
}

export function formatRun(r: RunResult, timeoutMs: number): string {
  const status = r.timedOut ? `timed out after ${timeoutMs}ms` : `exit ${r.exitCode}`;
  const notes = [status, `${Math.round(r.durationMs)}ms`];
  if (r.truncated) notes.push(`output capped at ${MAX_OUTPUT_BYTES} bytes`);
  return [r.stdout.trimEnd(), r.stderr.trim() ? `[stderr]\n${r.stderr.trimEnd()}` : "", `[${notes.join(", ")}]`]
    .filter(Boolean)
    .join("\n");
}
