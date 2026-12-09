import { cloudAuth } from "../auth/credentials";
import * as p from "@clack/prompts";
import { Database } from "../db/sqlite";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import { legacyDbPath, projectDbPath, projectIdentity, sieveHome } from "../paths";
import { RUNTIME } from "../runtime";
import { pythonCommand, shellCommand } from "../sandbox/runner";
import { buildId, connectSocket, type DaemonReply, readFirstLine, socketPath, writeLine } from "../daemon/common";
import { extractBlock, type Json, readJson } from "./files";
import { probeLocal, probeRemote, probeSync } from "./probe";
import {
  AGENT_LABEL,
  AGENTS,
  type Agent,
  agentPaths,
  claudeDir,
  ENTRY,
  isSieveHookCommand,
  isSieveSessionHookCommand,
  KEY_VAR,
  RULES_TEMPLATE,
  type Scope,
  SERVER_NAME,
  SESSION_HOOK_EVENTS,
  sievePluginSettings,
  home,
  which,
} from "./targets";

export type Status = "ok" | "warn" | "fail" | "info";

export interface Check {
  section: string;
  status: Status;
  title: string;
  detail?: string;
  fix?: string;
}

// import.meta.main and node:sqlite with FTS5 need Node 24.2; Bun 1.2 added node:sqlite.
const MIN_NODE = [24, 2, 0];
const MIN_BUN = [1, 2, 0];
const LOCAL_TOOLS = 10;
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
let projectRoot = "";
/** Project-relative when inside the project, ~-relative under home, absolute otherwise. */
const tilde = (path: string) => {
  const rel = projectRoot ? relative(projectRoot, path) : "..";
  if (rel && !rel.startsWith("..")) return rel;
  return path.startsWith(home()) ? `~${path.slice(home().length)}` : path;
};

function versionAtLeast(version: string, min: number[]): boolean {
  const parts = version.split(".").map((n) => Number.parseInt(n, 10));
  for (let i = 0; i < min.length; i++) {
    if ((parts[i] ?? 0) !== min[i]) return (parts[i] ?? 0) > min[i]!;
  }
  return true;
}

/** Variable names referenced as ${X}, ${env:X} or $X anywhere in a config value. */
export function referencedVars(value: unknown): string[] {
  const text = JSON.stringify(value ?? "");
  const names = new Set<string>();
  for (const m of text.matchAll(/\$\{(?:env:)?([A-Za-z_][A-Za-z0-9_]*)(?::-[^}]*)?\}|\$([A-Za-z_][A-Za-z0-9_]*)/g)) {
    const name = m[1] ?? m[2]!;
    if (!["workspaceFolder", "workspaceFolderBasename", "userHome", "pathSeparator"].includes(name)) names.add(name);
  }
  return [...names];
}

function runtimeChecks(): Check[] {
  const checks: Check[] = [];
  const section = "Runtime";
  const [version, min, upgrade] = process.versions.bun
    ? [process.versions.bun, MIN_BUN, "bun upgrade"]
    : [process.versions.node, MIN_NODE, "install a current Node from nodejs.org"];
  checks.push(
    versionAtLeast(version, min)
      ? { section, status: "ok", title: RUNTIME, detail: process.execPath }
      : { section, status: "fail", title: `${RUNTIME} is too old`, fix: `${upgrade} (needs ${min.join(".")} or newer)` },
  );
  const python = pythonCommand();
  if (!python) {
    checks.push({ section, status: "info", title: "Python not found", detail: 'sieve_execute language "python" is unavailable (optional; typescript and shell still work)' });
  } else {
    const py = spawnSync(python[0]!, [...python.slice(1), "-I", "-c", "import sys; print(sys.version.split()[0])"], { encoding: "utf8", windowsHide: true });
    checks.push(
      py.status === 0
        ? { section, status: "ok", title: `Python ${py.stdout.trim()} for sieve_execute`, detail: python.join(" ") }
        : { section, status: "warn", title: "Python found but it does not run", detail: `${python.join(" ")}: ${(py.stderr ?? py.error?.message ?? "").trim().slice(0, 200)}` },
    );
  }
  try {
    new Database(":memory:").exec("CREATE VIRTUAL TABLE t USING fts5(x, tokenize='trigram')");
    checks.push({ section, status: "ok", title: "SQLite FTS5 with trigram tokenizer" });
  } catch (e) {
    checks.push({ section, status: "fail", title: "SQLite FTS5 trigram tokenizer unavailable", detail: message(e) });
  }
  return checks;
}

async function daemonChecks(): Promise<Check[]> {
  const section = "Daemon";
  const checks: Check[] = [];
  const sock = socketPath();
  const dir = sieveHome();
  if (process.platform !== "win32" && existsSync(dir) && (statSync(dir).mode & 0o077) !== 0) {
    checks.push({ section, status: "warn", title: `${tilde(dir)} is readable by other users`, fix: `chmod 700 ${tilde(dir)}` });
  }
  try {
    const socket = await connectSocket(sock);
    writeLine(socket, { type: "status" });
    const { line } = await readFirstLine(socket);
    socket.destroy();
    const status = JSON.parse(line) as Extract<DaemonReply, { type: "status" }>;
    checks.push({ section, status: "ok", title: `running (pid ${status.pid})`, detail: `${status.sessions} session(s), up ${Math.round(status.uptimeMs / 1000)}s, ${tilde(sock)}` });
    if (status.build !== (await buildId())) {
      checks.push({ section, status: "info", title: "daemon runs older code than what is on disk", detail: "it restarts itself on the next session" });
    }
  } catch {
    checks.push({ section, status: "info", title: "not running", detail: "it starts on the first session and stops after 15 idle minutes" });
  }
  return checks;
}

async function projectChecks(project: string): Promise<Check[]> {
  const section = "Project";
  const checks: Check[] = [];
  const real = existsSync(project) ? realpathSync(project) : project;
  const dbPath = projectDbPath(real);
  const legacy = legacyDbPath(real);
  if (existsSync(legacy)) {
    checks.push(
      existsSync(dbPath)
        ? { section, status: "warn", title: "an old in-repo index is left next to the new one", detail: tilde(legacy), fix: `remove ${tilde(dirname(legacy))} once you no longer need it` }
        : { section, status: "info", title: "old in-repo index found", detail: `${tilde(legacy)} moves to ${tilde(dbPath)} on the next session` },
    );
  }
  if (!existsSync(dbPath)) {
    checks.push({ section, status: "info", title: "no index yet", detail: `it is created at ${tilde(dbPath)} on the first session` });
    return checks;
  }
  try {
    const db = new Database(dbPath, { readonly: true });
    const count = (sql: string, ...args: string[]) => db.query<{ n: number }, string[]>(sql).get(...args)?.n ?? 0;
    const sources = count("SELECT count(*) AS n FROM sources WHERE kind != 'memory'");
    const memories = count("SELECT count(*) AS n FROM memories");
    const failed = count("SELECT count(*) AS n FROM sync_outbox WHERE status = ?", "failed");
    const pending = count("SELECT count(*) AS n FROM sync_outbox WHERE status = ?", "pending");
    db.close();
    checks.push({ section, status: "ok", title: `index: ${sources} indexed source(s), ${memories} memory note(s)`, detail: tilde(dbPath) });
    const identity = projectIdentity(real);
    if (identity.kind !== "commit") {
      const reason = identity.kind === "path" ? "the folder is not a git repo" : "the repo has no commits yet";
      checks.push({ section, status: "info", title: `provisional index id (${reason})`, detail: "it is renamed, memories included, once the repo has its first commit" });
    }
    if (failed) checks.push({ section, status: "warn", title: `${failed} sync event(s) rejected by the cloud`, detail: "they will not be retried", fix: "check sieve_stats and the cloud logs" });
    if (pending) checks.push({ section, status: "info", title: `${pending} sync event(s) waiting in the outbox` });
  } catch (e) {
    checks.push({ section, status: "fail", title: "cannot read the project index", detail: `${tilde(dbPath)}: ${message(e)}` });
  }
  return checks;
}

export function sieveEntry(config: Json, agent: Agent, scope: Scope, project: string): Json | undefined {
  const top = (config.mcpServers as Json | undefined)?.[SERVER_NAME] as Json | undefined;
  if (top || agent !== "claude" || scope !== "user") return top;
  // Claude Code also keeps per-project ("local" scope) servers inside ~/.claude.json.
  const projects = config.projects as Record<string, Json> | undefined;
  return (projects?.[project]?.mcpServers as Json | undefined)?.[SERVER_NAME] as Json | undefined;
}

async function entryChecks(agent: Agent, scope: Scope, entry: Json, file: string, root: string): Promise<Check[]> {
  const section = AGENT_LABEL[agent];
  const where = `${scope} scope (${tilde(file)})`;
  const checks: Check[] = [];
  const remoteUrl = (entry.httpUrl ?? entry.url) as string | undefined;
  if (remoteUrl) {
    if (agent === "gemini" && !entry.httpUrl) {
      checks.push({ section, status: "warn", title: "Gemini entry uses `url` (SSE)", fix: "use `httpUrl` for Streamable HTTP; rerun sieve setup" });
    }
    const base = remoteUrl.replace(/\/+$/, "").replace(/\/mcp$/, "");
    const probe = await probeRemote(base, cloudAuth({ SIEVE_CLOUD_URL: base, SIEVE_API_KEY: process.env[KEY_VAR] }, root).key);
    checks.push(
      probe.ok
        ? { section, status: "ok", title: `remote MCP at ${new URL(base).host}`, detail: `${where}, ${probe.detail}` }
        : { section, status: "fail", title: `remote MCP at ${remoteUrl} does not work`, detail: probe.detail, fix: probe.detail.includes("not set") ? `run sieve login, or export ${KEY_VAR}=sk_sieve_...` : "run sieve login again, or create a new key in the sieve console" },
    );
    return checks;
  }

  const command = String(entry.command ?? "");
  const args = (entry.args as string[] | undefined) ?? [];
  const commandOk = isAbsolute(command) ? existsSync(command) : which(command) !== null;
  if (!commandOk) checks.push({ section, status: "fail", title: `command not found: ${command}`, detail: where, fix: "rerun sieve setup (Node or Bun may have moved)" });
  const target = args.find((a) => /\.(ts|mjs)$/.test(a));
  if (!target || !existsSync(target)) {
    checks.push({ section, status: "fail", title: "the configured sieve entry file does not exist", detail: `${where}: ${target ?? "(none)"}`, fix: "rerun sieve setup" });
  } else if (resolve(target) !== ENTRY) {
    checks.push({ section, status: "warn", title: "points to a different sieve checkout", detail: target, fix: "rerun sieve setup from the checkout you want" });
  } else if (commandOk) {
    checks.push({ section, status: "ok", title: "local MCP server configured", detail: where });
  }
  const env = (entry.env as Record<string, string> | undefined) ?? {};
  if (agent === "cursor" && !env.SIEVE_ROOT) {
    checks.push({ section, status: "warn", title: "SIEVE_ROOT is not set", detail: "Cursor may start the server outside the project", fix: 'add "SIEVE_ROOT": "${workspaceFolder}" to env (rerun setup)' });
  }
  for (const name of referencedVars(entry)) {
    if (!process.env[name]) {
      checks.push({ section, status: "warn", title: `$${name} is referenced but not set in this shell`, fix: `export ${name}=... in the environment the agent starts from` });
    }
  }
  const cloud = cloudAuth({ SIEVE_CLOUD_URL: env.SIEVE_CLOUD_URL, SIEVE_API_KEY: process.env[KEY_VAR] }, root);
  if (cloud.url) {
    const probe = await probeSync(cloud.url, cloud.key);
    checks.push(
      probe.ok
        ? { section, status: "ok", title: "cloud sync reachable", detail: probe.detail }
        : { section, status: "fail", title: "cloud sync does not work", detail: probe.detail },
    );
  }
  return checks;
}

async function rulesCheck(agent: Agent, scope: Scope, project: string): Promise<Check | null> {
  const paths = agentPaths(agent, scope, project);
  if (!paths.rules || !existsSync(paths.rules)) return null;
  const text = readFileSync(paths.rules, "utf8");
  const template = readFileSync(RULES_TEMPLATE, "utf8").trim();
  const body = paths.rulesOwned ? text.replace(/^---[\s\S]*?---\s*/, "").trim() : extractBlock(text);
  if (body === null) return null;
  const section = AGENT_LABEL[agent];
  return body === template
    ? { section, status: "ok", title: "agent rules up to date", detail: tilde(paths.rules) }
    : { section, status: "warn", title: "agent rules are outdated", detail: tilde(paths.rules), fix: "rerun sieve setup" };
}

/** Runs the exact configured hook command against a large and a small file. */
async function hookChecks(project: string): Promise<{ checks: Check[]; installed: boolean }> {
  const section = AGENT_LABEL.claude;
  const files = [join(project, ".claude", "settings.local.json"), join(project, ".claude", "settings.json"), join(claudeDir(), "settings.json")];
  const checks: Check[] = [];
  let installed = false;
  for (const file of files) {
    let settings: Json;
    try {
      settings = await readJson(file);
    } catch (e) {
      checks.push({ section, status: "fail", title: message(e) });
      continue;
    }
    const groups = ((settings.hooks as Json | undefined)?.PreToolUse as Array<{ hooks?: Array<{ command?: string }> }> | undefined) ?? [];
    const command = groups.flatMap((g) => g.hooks ?? []).find((h) => isSieveHookCommand(h.command))?.command;
    if (!command) continue;
    installed = true;
    const scratch = mkdtempSync(join(tmpdir(), "sieve-doctor-"));
    const big = join(scratch, "big.log");
    const small = join(scratch, "small.txt");
    writeFileSync(big, "x".repeat(20_000));
    writeFileSync(small, "x");
    const decide = (file: string) => {
      const [shell, ...args] = shellCommand(command);
      const proc = spawnSync(shell!, args, {
        input: JSON.stringify({ tool_name: "Read", tool_input: { file_path: file }, cwd: scratch }),
        encoding: "utf8",
        env: { ...process.env, SIEVE_HOOKS: "" },
        windowsHide: true,
      });
      return (proc.stdout ?? "").includes('"deny"');
    };
    const works = decide(big) && !decide(small);
    checks.push(
      works
        ? { section, status: "ok", title: "PreToolUse hook works", detail: tilde(file) }
        : { section, status: "fail", title: "PreToolUse hook is configured but does not answer", detail: `${tilde(file)}: ${command}`, fix: "rerun sieve setup" },
    );
  }
  if (installed && process.env.SIEVE_HOOKS === "off") {
    checks.push({ section, status: "warn", title: "SIEVE_HOOKS=off disables the hook in this environment" });
  }
  checks.push(...(await sessionHookChecks(files)));
  return { checks, installed };
}

/** Runs the configured session hook end to end against a throwaway SIEVE_HOME: record a prompt, then start a new session. */
async function sessionHookChecks(files: string[]): Promise<Check[]> {
  const section = AGENT_LABEL.claude;
  const checks: Check[] = [];
  for (const file of files) {
    let settings: Json;
    try {
      settings = await readJson(file);
    } catch {
      continue;
    }
    const hooks = (settings.hooks as Record<string, Array<{ hooks?: Array<{ command?: string }> }>> | undefined) ?? {};
    const commandFor = (event: string) => (hooks[event] ?? []).flatMap((g) => g.hooks ?? []).find((h) => isSieveSessionHookCommand(h.command))?.command;
    const command = commandFor("SessionStart");
    if (!command) continue;
    const missing = SESSION_HOOK_EVENTS.filter((e) => !commandFor(e));
    const scratch = realpathSync(mkdtempSync(join(tmpdir(), "sieve-doctor-session-")));
    const env = { ...process.env, SIEVE_HOME: join(scratch, ".sieve"), SIEVE_HOOKS: "", SIEVE_SESSION: "" };
    const [shell, ...args] = shellCommand(command);
    const send = (payload: object) => spawnSync(shell!, args, { input: JSON.stringify(payload), encoding: "utf8", env, windowsHide: true }).stdout ?? "";
    send({ hook_event_name: "UserPromptSubmit", session_id: "doctor-first", cwd: scratch, prompt: "doctor session check" });
    const injected = send({ hook_event_name: "SessionStart", session_id: "doctor-second", cwd: scratch, source: "startup" });
    checks.push(
      injected.includes("doctor session check")
        ? { section, status: missing.length ? "warn" : "ok", title: "session journal hooks work", detail: missing.length ? `${tilde(file)}; missing on ${missing.join(", ")}` : tilde(file), fix: missing.length ? "rerun sieve setup" : undefined }
        : { section, status: "fail", title: "session journal hook is configured but does not record or inject", detail: `${tilde(file)}: ${command}`, fix: "rerun sieve setup; errors are logged to ~/.sieve/hook-errors.log" },
    );
  }
  if (checks.length && (process.env.SIEVE_SESSION === "off" || process.env.SIEVE_HOOKS === "off")) {
    checks.push({ section, status: "warn", title: "SIEVE_SESSION=off or SIEVE_HOOKS=off disables the session journal in this environment" });
  }
  return checks;
}

export async function collectChecks(project: string, opts: { e2e?: boolean } = {}): Promise<Check[]> {
  projectRoot = project;
  const checks: Check[] = [...runtimeChecks(), ...(await daemonChecks())];

  if (opts.e2e !== false) {
    const probe = await probeLocal(project);
    const section = "Local session";
    if (!probe.ok) {
      checks.push({ section, status: "fail", title: "could not start a session through the daemon", detail: probe.detail, fix: "run: sieve daemon (foreground) and read its output" });
    } else {
      checks.push({
        section,
        status: probe.tools?.length === LOCAL_TOOLS ? "ok" : "warn",
        title: `session for ${tilde(project)} answered`,
        detail: `${probe.detail}, sieve_stats ok`,
      });
      const sync = probe.stats?.split("\n").find((l) => l.startsWith("cloud sync:"));
      if (sync) {
        const status: Status = sync.includes("Connected") ? "ok" : sync.includes("not set") ? "info" : "warn";
        checks.push({ section, status, title: sync.replace(/^cloud sync: /, "cloud sync: ") });
      }
    }
  }
  checks.push(...(await projectChecks(project)));

  let configured = 0;
  let claudeServer = false;
  for (const agent of AGENTS) {
    for (const scope of ["project", "user"] as Scope[]) {
      const paths = agentPaths(agent, scope, project);
      let config: Json;
      try {
        config = await readJson(paths.mcpConfig);
      } catch (e) {
        checks.push({ section: AGENT_LABEL[agent], status: "fail", title: message(e) });
        continue;
      }
      const entry = sieveEntry(config, agent, scope, project);
      if (entry) {
        configured++;
        if (agent === "claude") claudeServer = true;
        checks.push(...(await entryChecks(agent, scope, entry, paths.mcpConfig, realpathSync(project))));
      }
      const rules = await rulesCheck(agent, scope, project);
      if (rules) checks.push(rules);
    }
  }
  const hooks = await hookChecks(project);
  checks.push(...hooks.checks);
  const plugin = await sievePluginSettings(project);
  if (plugin) {
    configured++;
    checks.push({ section: AGENT_LABEL.claude, status: "ok", title: "sieve plugin enabled (brings the MCP server, rules and hooks)", detail: tilde(plugin) });
    if (claudeServer || hooks.installed) {
      checks.push({
        section: AGENT_LABEL.claude,
        status: "warn",
        title: "sieve setup entries exist next to the plugin",
        detail: "the MCP server or hooks run twice",
        fix: "sieve upgrade --uninstall (the plugin stays), then sieve setup again for Cursor or Gemini CLI if you use them",
      });
    }
  } else if (hooks.installed && !claudeServer) {
    checks.push({ section: AGENT_LABEL.claude, status: "warn", title: "hook installed but Claude Code has no sieve MCP server", detail: "the hook would point the agent at tools it does not have", fix: "sieve setup" });
  }
  if (!configured) {
    checks.push({ section: "Agents", status: "fail", title: "no agent is configured to use sieve", fix: "sieve setup" });
  }
  return checks;
}

/** `sieve doctor [--dir PATH] [--json] [--skip-e2e]`; exits 1 when a check fails. */
export async function runDoctor(argv: string[]): Promise<void> {
  const { values } = parseArgs({
    args: argv,
    options: { dir: { type: "string" }, json: { type: "boolean", default: false }, "skip-e2e": { type: "boolean", default: false } },
  });
  const project = resolve(values.dir ?? process.cwd());

  if (values.json) {
    const checks = await collectChecks(project, { e2e: !values["skip-e2e"] });
    console.log(JSON.stringify(checks, null, 2));
    process.exit(checks.some((c) => c.status === "fail") ? 1 : 0);
  }

  p.intro(`sieve doctor: ${tilde(project)}`);
  const spin = p.spinner();
  spin.start("Checking runtime, daemon, a live session and agent configs");
  const checks = await collectChecks(project, { e2e: !values["skip-e2e"] });
  spin.stop("Done");
  const show = { ok: p.log.success, warn: p.log.warn, fail: p.log.error, info: p.log.info } as const;
  const sections = [...new Set(checks.map((c) => c.section))];
  for (const section of sections) {
    p.log.step(section);
    for (const c of checks.filter((x) => x.section === section)) {
      show[c.status]([c.title, c.detail, c.fix ? `fix: ${c.fix}` : undefined].filter(Boolean).join("\n"));
    }
  }
  const count = (s: Status) => checks.filter((c) => c.status === s).length;
  const summary = `${count("ok")} ok, ${count("warn")} warning(s), ${count("fail")} problem(s)`;
  if (count("fail")) {
    p.outro(summary);
    process.exit(1);
  }
  p.outro(summary);
}
