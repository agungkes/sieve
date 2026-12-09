import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { viaShim } from "../runtime";
import { dirname, join } from "node:path";
import { connectSocket, writeLine } from "../daemon/common";
import { sieveHome } from "../paths";
import { sieveEntry } from "./doctor";
import { extractBlock, type Json, readJson, removeBlock, writeJson, writeText } from "./files";
import { applyHook, applyMcp, applyMcpViaClaudeCli, applyRules, applySessionHooks, type SetupOptions } from "./setup";
import {
  AGENT_LABEL,
  AGENTS,
  type Agent,
  agentPaths,
  claudeDir,
  ENTRY,
  hookCommand,
  isSieveHookCommand,
  isSieveSessionHookCommand,
  mcpEntry,
  type Mode,
  RULES_TEMPLATE,
  type Scope,
  SERVER_NAME,
  sessionHookCommand,
  which,
} from "./targets";

export interface Row {
  area: string;
  before: string;
  after: string;
}

export interface UpgradeOptions {
  project: string;
  mode?: "upgrade" | "uninstall";
  /** Fast-forward the sieve checkout and reinstall dependencies when it is behind its upstream. */
  pull?: boolean;
  /** Uninstall only: also delete ~/.sieve (every project's index, memories and journal). */
  purgeData?: boolean;
  /** Skip the git fetch against the sieve checkout's upstream (tests, offline use). */
  checkCode?: boolean;
}

interface Install {
  agent: Agent;
  scope: Scope;
  mode: Mode;
  cloudUrl?: string;
  auth?: "env" | "login";
  entry: Json;
  file: string;
}

type HookGroup = { matcher?: string; hooks?: Array<{ command?: string; [k: string]: unknown }>; [k: string]: unknown };

const where = (agent: Agent, scope: Scope) => `${AGENT_LABEL[agent]} (${scope})`;
const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

function modeOf(entry: Json): { mode: Mode; cloudUrl?: string; auth?: "env" | "login" } {
  const url = (entry.httpUrl ?? entry.url) as string | undefined;
  if (url) return { mode: "remote", cloudUrl: url.replace(/\/+$/, "").replace(/\/mcp$/, ""), auth: entry.headersHelper ? "login" : "env" };
  return { mode: "local", cloudUrl: (entry.env as Record<string, string> | undefined)?.SIEVE_CLOUD_URL };
}

/** Every place sieve's MCP server is configured, for the project and the user. */
async function findInstalls(project: string): Promise<Install[]> {
  const installs: Install[] = [];
  for (const agent of AGENTS) {
    for (const scope of ["project", "user"] as Scope[]) {
      const file = agentPaths(agent, scope, project).mcpConfig;
      let config: Json;
      try {
        config = await readJson(file);
      } catch {
        continue;
      }
      const entry = sieveEntry(config, agent, scope, project);
      if (entry) installs.push({ agent, scope, entry, file, ...modeOf(entry) });
    }
  }
  return installs;
}

const settingsFiles = (project: string) => [
  join(project, ".claude", "settings.local.json"),
  join(project, ".claude", "settings.json"),
  join(claudeDir(), "settings.json"),
];

async function hookCommands(file: string, match: (command: unknown) => boolean): Promise<string[]> {
  try {
    const hooks = ((await readJson(file)).hooks as Record<string, HookGroup[]> | undefined) ?? {};
    return Object.values(hooks).flatMap((groups) => groups.flatMap((g) => (g.hooks ?? []).map((h) => h.command).filter(match) as string[]));
  } catch {
    return [];
  }
}

// Drops the runtime binary (`bun run`, or an absolute node or bun path) and keeps the script path.
const shortPath = (command: string) => command.replace(/^(bun run |"[^"]*" )/, "").replaceAll('"', "");

async function refresh(project: string): Promise<Row[]> {
  const rows: Row[] = [];
  const installs = await findInstalls(project);
  if (!installs.length) {
    return [{ area: "sieve", before: "not configured for any agent", after: "nothing to upgrade; run sieve setup" }];
  }
  for (const install of installs) {
    const { agent, scope, mode, cloudUrl, auth } = install;
    const opts: SetupOptions = { project, agents: [agent], scope, mode, cloudUrl, auth, components: { mcp: true, rules: true, hook: true } };
    const expected = mcpEntry(agent, { mode, cloudUrl, auth });
    if (!sameJson(install.entry, expected)) {
      const paths = agentPaths(agent, scope, project);
      if (paths.mcpViaCli && !which("claude")) {
        rows.push({ area: `${where(agent, scope)} MCP server`, before: "outdated", after: "claude CLI not found; rerun sieve setup" });
      } else {
        await (paths.mcpViaCli ? applyMcpViaClaudeCli(opts) : applyMcp(install.file, agent, opts));
        const before = Array.isArray(install.entry.args) ? `args ${(install.entry.args as string[]).join(" ")}` : String(install.entry.url ?? install.entry.httpUrl ?? "outdated");
        rows.push({ area: `${where(agent, scope)} MCP server`, before, after: mode === "local" ? `${process.execPath} ${ENTRY}` : `${cloudUrl}/mcp` });
      }
    }

    const { rules, rulesOwned } = agentPaths(agent, scope, project);
    if (rules && existsSync(rules)) {
      const text = await readFile(rules, "utf8");
      const body = rulesOwned ? text.replace(/^---[\s\S]*?---\s*/, "").trim() : extractBlock(text);
      const template = (await readFile(RULES_TEMPLATE, "utf8")).trim();
      if (body !== null && body !== template) {
        await applyRules(rules, rulesOwned);
        rows.push({ area: `${where(agent, scope)} agent rules`, before: "older template", after: "current template" });
      }
    }

    // Claude Code hooks: refresh sieve's own entries where they exist; add the session journal (new in this version) for local installs.
    if (agent === "claude") {
      const target = agentPaths(agent, scope, project).hookSettings!;
      for (const file of settingsFiles(project)) {
        const guards = await hookCommands(file, isSieveHookCommand);
        if (guards.length && guards.some((c) => c !== hookCommand())) {
          await applyHook(file);
          rows.push({ area: `Claude Code PreToolUse hook (${file})`, before: shortPath(guards[0]!), after: shortPath(hookCommand()) });
        }
        const sessions = await hookCommands(file, isSieveSessionHookCommand);
        if (sessions.length && (sessions.some((c) => c !== sessionHookCommand()) || sessions.length < 4)) {
          await applySessionHooks(file);
          rows.push({ area: `Claude Code session hooks (${file})`, before: `${sessions.length} of 4 events, ${shortPath(sessions[0]!)}`, after: "4 events, current path" });
        }
      }
      const anySession = (await Promise.all(settingsFiles(project).map((f) => hookCommands(f, isSieveSessionHookCommand)))).some((c) => c.length);
      // SIEVE_SESSION=off is how someone keeps the journal out; upgrade respects it instead of adding the hooks back.
      if (mode === "local" && !anySession && process.env.SIEVE_SESSION !== "off") {
        await applySessionHooks(target);
        rows.push({ area: `Claude Code session hooks (${target})`, before: "not installed", after: "PostToolUse, PostToolUseFailure, UserPromptSubmit, SessionStart" });
      }
    }
  }
  if (!rows.length) rows.push({ area: "integrations", before: `${installs.length} install(s)`, after: "already current" });
  return rows;
}

function git(root: string, args: string[], timeoutMs = 20_000): { ok: boolean; out: string } {
  const proc = spawnSync("git", ["-C", root, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: timeoutMs, windowsHide: true });
  return { ok: proc.status === 0, out: ((proc.status === 0 ? proc.stdout : proc.stderr) ?? "").trim() };
}

function isSieveCheckout(root: string): boolean {
  try {
    return (JSON.parse(readFileSync(join(root, "packages", "mcp", "package.json"), "utf8")) as { name?: string }).name === "@agungkes/sieve";
  } catch {
    return false;
  }
}

/** Where this sieve runs from, and whether a newer version is available there. */
export function codeStatus(checkout = dirname(ENTRY)): Row & { root?: string; behind?: number; dirty?: boolean } {
  const installed: Row = { area: "sieve code", before: "installed package", after: "update with: npm install -g @agungkes/sieve@latest (or bun add -g @agungkes/sieve@latest)" };
  // An installed copy can sit inside someone's own repo (node_modules); never treat that repo as the sieve checkout.
  if (/[\\/]node_modules[\\/]/.test(checkout)) return installed;
  const top = git(checkout, ["rev-parse", "--show-toplevel"]);
  if (!top.ok || !isSieveCheckout(top.out)) return installed;
  const root = top.out;
  const fetched = git(root, ["fetch", "--quiet"]);
  const behindOut = git(root, ["rev-list", "--count", "HEAD..@{u}"]);
  const dirty = git(root, ["status", "--porcelain", "--untracked-files=no"]).out.length > 0;
  const head = git(root, ["rev-parse", "--short", "HEAD"]).out;
  if (!behindOut.ok) return { area: "sieve code", before: `checkout ${root} at ${head}`, after: "no upstream branch to compare with", root };
  const behind = Number(behindOut.out) || 0;
  const note = fetched.ok ? "" : " (fetch failed, showing the last known upstream)";
  return {
    area: "sieve code",
    before: `checkout at ${head}`,
    after: behind ? `${behind} commit(s) behind upstream${note}; run sieve_upgrade with pull, or sieve upgrade --pull` : `up to date${note}`,
    root,
    behind,
    dirty,
  };
}

export function pull(status: ReturnType<typeof codeStatus>): Row {
  if (!status.root) return status;
  if (!status.behind) return { area: "sieve code", before: status.before, after: "already up to date" };
  if (status.dirty) return { area: "sieve code", before: status.before, after: "not pulled: the checkout has local changes" };
  const pulled = git(status.root, ["pull", "--ff-only"], 120_000);
  if (!pulled.ok) return { area: "sieve code", before: status.before, after: `pull failed: ${pulled.out.split("\n")[0]}` };
  // A git checkout is a Bun workspace, so it always installs with Bun.
  const install = spawnSync("bun", ["install"], { cwd: status.root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 300_000, windowsHide: true });
  const head = git(status.root, ["rev-parse", "--short", "HEAD"]).out;
  return {
    area: "sieve code",
    before: status.before,
    after: `now at ${head}${install.status === 0 ? "" : " (bun install failed; run it in the checkout)"}; the daemon restarts on the next session`,
  };
}

async function stopDaemon(): Promise<Row> {
  try {
    const socket = await connectSocket();
    writeLine(socket, { type: "shutdown" });
    socket.end();
    return { area: "daemon", before: "running", after: "stopped" };
  } catch {
    return { area: "daemon", before: "not running", after: "not running" };
  }
}

async function uninstall(project: string, purgeData: boolean): Promise<Row[]> {
  const rows: Row[] = [];
  for (const install of await findInstalls(project)) {
    const paths = agentPaths(install.agent, install.scope, project);
    if (paths.mcpViaCli) {
      const [cmd, argv, shell] = viaShim("claude", ["mcp", "remove", SERVER_NAME, "--scope", "user"]);
      const removed = which("claude") ? spawnSync(cmd, argv, { ...shell, stdio: "ignore", windowsHide: true }).status === 0 : false;
      rows.push({ area: `${where(install.agent, install.scope)} MCP server`, before: "configured", after: removed ? "removed" : "remove it with: claude mcp remove sieve --scope user" });
    } else {
      const config = await readJson(install.file);
      delete (config.mcpServers as Json)[SERVER_NAME];
      await writeJson(install.file, config);
      rows.push({ area: `${where(install.agent, install.scope)} MCP server`, before: "configured", after: "removed" });
    }
  }
  for (const agent of AGENTS) {
    for (const scope of ["project", "user"] as Scope[]) {
      const { rules, rulesOwned } = agentPaths(agent, scope, project);
      if (!rules || !existsSync(rules)) continue;
      if (rulesOwned) {
        rmSync(rules);
        rows.push({ area: `${where(agent, scope)} agent rules`, before: rules, after: "deleted" });
        continue;
      }
      const text = await readFile(rules, "utf8");
      if (extractBlock(text) === null) continue;
      await writeText(rules, removeBlock(text));
      rows.push({ area: `${where(agent, scope)} agent rules`, before: "sieve block", after: "removed (rest of the file kept)" });
    }
  }
  for (const file of settingsFiles(project)) {
    let settings: Json;
    try {
      settings = await readJson(file);
    } catch {
      continue;
    }
    const hooks = settings.hooks as Record<string, HookGroup[]> | undefined;
    if (!hooks) continue;
    let removed = 0;
    for (const [event, groups] of Object.entries(hooks)) {
      const kept = groups
        .map((g) => {
          const remaining = (g.hooks ?? []).filter((h) => !isSieveHookCommand(h.command) && !isSieveSessionHookCommand(h.command));
          removed += (g.hooks ?? []).length - remaining.length;
          return { ...g, hooks: remaining };
        })
        .filter((g) => g.hooks.length);
      if (kept.length) hooks[event] = kept;
      else delete hooks[event];
    }
    if (removed) {
      await writeJson(file, settings);
      rows.push({ area: `Claude Code hooks (${file})`, before: `${removed} sieve hook(s)`, after: "removed" });
    }
  }
  rows.push(await stopDaemon());
  if (purgeData) {
    rmSync(sieveHome(), { recursive: true, force: true });
    rows.push({ area: "data", before: sieveHome(), after: "deleted (indexes, memories, journals of every project)" });
  } else {
    rows.push({ area: "data", before: sieveHome(), after: "kept; pass purge_data to delete it" });
  }
  return rows;
}

export function renderRows(rows: Row[]): string {
  const cell = (s: string) => s.replaceAll("|", "\\|");
  return ["| area | before | after |", "|---|---|---|", ...rows.map((r) => `| ${cell(r.area)} | ${cell(r.before)} | ${cell(r.after)} |`)].join("\n");
}

/** sieve_upgrade / `sieve upgrade`: refresh every integration to this version (or remove them), report the code status. */
export async function runUpgrade(opts: UpgradeOptions): Promise<string> {
  if (opts.mode === "uninstall") {
    return `${renderRows(await uninstall(opts.project, opts.purgeData === true))}\n\nRestart your agents so they drop the sieve server and hooks.`;
  }
  const code = opts.checkCode === false ? [] : [opts.pull ? pull(codeStatus()) : codeStatus()];
  const rows = [...code, ...(await refresh(opts.project))];
  return `${renderRows(rows)}\n\nRestart your agents (or reload MCP servers) to pick up changed configs and hooks.`;
}
