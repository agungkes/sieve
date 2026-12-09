import { existsSync } from "node:fs";
import { join } from "node:path";
import { userHome as home } from "../paths";
import { readJson } from "./files";
import { ENTRY, HOOK_PATH, SESSION_HOOK_PATH, which } from "../runtime";

export type Agent = "claude" | "cursor" | "gemini";
export type Scope = "project" | "user";
export type Mode = "local" | "remote";

export const AGENTS: Agent[] = ["claude", "cursor", "gemini"];
export const AGENT_LABEL: Record<Agent, string> = { claude: "Claude Code", cursor: "Cursor", gemini: "Gemini CLI" };

/** Both read HOME and PATH at call time (os.homedir() keeps its startup value), so tests and overrides take effect. */
export { home };
export { ENTRY, HOOK_PATH, RULES_TEMPLATE, SESSION_HOOK_PATH, which } from "../runtime";

/** Claude Code events the session journal listens to; no matcher means every tool. */
export const SESSION_HOOK_EVENTS = ["PostToolUse", "PostToolUseFailure", "UserPromptSubmit", "SessionStart"] as const;
export const SERVER_NAME = "sieve";
export const KEY_VAR = "SIEVE_API_KEY";

/** Claude Code moves all of its user files when CLAUDE_CONFIG_DIR is set. */
export const claudeDir = (): string => process.env.CLAUDE_CONFIG_DIR ?? join(home(), ".claude");
const claudeUserJson = (): string =>
  process.env.CLAUDE_CONFIG_DIR ? join(process.env.CLAUDE_CONFIG_DIR, ".claude.json") : join(home(), ".claude.json");

export interface AgentPaths {
  mcpConfig: string;
  /** Claude Code's user config is owned by Claude Code itself; write it through `claude mcp add-json` instead. */
  mcpViaCli: boolean;
  /** Where the rules go; null when the agent only takes them through its settings UI. */
  rules: string | null;
  /** Cursor rule files belong to sieve entirely; the others get a marked block inside a shared file. */
  rulesOwned: boolean;
  /** Claude Code settings file that receives the PreToolUse hook. */
  hookSettings: string | null;
}

export function agentPaths(agent: Agent, scope: Scope, project: string): AgentPaths {
  const userHome = home();
  const base = scope === "project" ? project : userHome;
  switch (agent) {
    case "claude":
      return {
        mcpConfig: scope === "project" ? join(project, ".mcp.json") : claudeUserJson(),
        mcpViaCli: scope === "user",
        rules: scope === "project" ? join(project, "CLAUDE.md") : join(claudeDir(), "CLAUDE.md"),
        rulesOwned: false,
        hookSettings: scope === "project" ? join(project, ".claude", "settings.local.json") : join(claudeDir(), "settings.json"),
      };
    case "cursor":
      return {
        mcpConfig: join(base, ".cursor", "mcp.json"),
        mcpViaCli: false,
        rules: scope === "project" ? join(project, ".cursor", "rules", "sieve.mdc") : null,
        rulesOwned: true,
        hookSettings: null,
      };
    case "gemini":
      return {
        mcpConfig: join(base, ".gemini", "settings.json"),
        mcpViaCli: false,
        rules: scope === "project" ? join(project, "GEMINI.md") : join(userHome, ".gemini", "GEMINI.md"),
        rulesOwned: false,
        hookSettings: null,
      };
  }
}

/** Reference to an environment variable in each client's config interpolation syntax. */
export function envRef(agent: Agent, name: string): string {
  if (agent === "cursor") return `\${env:${name}}`;
  return `\${${name}}`;
}

export interface EntryOptions {
  mode: Mode;
  /** Base URL of the sieve cloud Worker, without a trailing slash. Remote mode, or local mode with sync. */
  cloudUrl?: string;
  /** "login": the key comes from `sieve login` (~/.sieve/credentials.json) instead of $SIEVE_API_KEY. */
  auth?: "env" | "login";
}

export function normalizeUrl(value: string): string {
  const url = new URL(value.trim());
  if (url.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(url.hostname)) {
    throw new Error("use https:// (plain http is only accepted for localhost)");
  }
  return url.href.replace(/\/+$/, "").replace(/\/mcp$/, "");
}

/** Claude Code runs this before connecting to a remote server and sends the JSON it prints as headers. */
export const authHeaderCommand = (): string => `${runCommand(ENTRY)} auth header`;

/** The `mcpServers.sieve` value for one client. Secrets are always env references, never literal values. */
export function mcpEntry(agent: Agent, opts: EntryOptions): Record<string, unknown> {
  const auth = { Authorization: `Bearer ${envRef(agent, KEY_VAR)}` };
  if (opts.mode === "remote") {
    const url = `${opts.cloudUrl}/mcp`;
    if (agent === "claude" && opts.auth === "login") return { type: "http", url, headersHelper: authHeaderCommand() };
    if (agent === "claude") return { type: "http", url, headers: auth };
    if (agent === "cursor") return { url, headers: auth };
    return { httpUrl: url, headers: auth };
  }
  const env: Record<string, string> = {};
  // Cursor may start servers outside the workspace folder; pin the project root explicitly.
  if (agent === "cursor") env.SIEVE_ROOT = "${workspaceFolder}";
  // With a login the daemon reads URL and key from ~/.sieve/credentials.json, so the config carries neither.
  if (opts.cloudUrl && opts.auth !== "login") {
    env.SIEVE_CLOUD_URL = opts.cloudUrl;
    env[KEY_VAR] = envRef(agent, KEY_VAR);
  }
  // GUI-launched clients often lack ~/.bun/bin or a version manager's node on PATH, so use the absolute runtime binary.
  const entry: Record<string, unknown> = { command: process.execPath, args: [ENTRY] };
  if (agent !== "gemini") entry.type = "stdio";
  if (Object.keys(env).length) entry.env = env;
  if (agent === "gemini") entry.timeout = 60_000;
  return entry;
}

export function detectAgents(project: string): Agent[] {
  const userHome = home();
  const found: Agent[] = [];
  if (which("claude") || existsSync(join(userHome, ".claude")) || existsSync(join(project, ".mcp.json"))) found.push("claude");
  if (which("cursor") || existsSync(join(userHome, ".cursor")) || existsSync(join(project, ".cursor"))) found.push("cursor");
  if (which("gemini") || existsSync(join(userHome, ".gemini")) || existsSync(join(project, ".gemini"))) found.push("gemini");
  return found;
}

export const HOOK_MATCHER = "Read|WebFetch|Bash";
// Forward slashes work for Node and Bun on Windows too and avoid backslash escaping in the shell Claude Code uses.
const runCommand = (file: string): string =>
  `${JSON.stringify(process.execPath.replaceAll("\\", "/"))} ${JSON.stringify(file.replaceAll("\\", "/"))}`;
export const hookCommand = (): string => runCommand(HOOK_PATH);
export const sessionHookCommand = (): string => runCommand(SESSION_HOOK_PATH);
// Older installs ran the TypeScript hooks with `bun run`; both forms belong to sieve.
const runsSieveFile = (command: unknown, name: string): boolean =>
  typeof command === "string" && new RegExp(`/hooks/${name}\\.(ts|mjs)\\b`).test(command.replaceAll("\\", "/")) && command.includes("sieve");
export const isSieveSessionHookCommand = (command: unknown): boolean => runsSieveFile(command, "session");
export const isSieveHookCommand = (command: unknown): boolean => runsSieveFile(command, "pre-tool-use");

/**
 * The Claude Code settings file that turns the sieve plugin on for this project, or null. The most specific file that
 * mentions the plugin decides, as in Claude Code; the plugin brings its own MCP server, rules and hooks.
 */
export async function sievePluginSettings(project: string): Promise<string | null> {
  for (const file of [join(project, ".claude", "settings.local.json"), join(project, ".claude", "settings.json"), join(claudeDir(), "settings.json")]) {
    let plugins: Record<string, unknown>;
    try {
      plugins = ((await readJson(file)).enabledPlugins as Record<string, unknown> | undefined) ?? {};
    } catch {
      continue;
    }
    const key = Object.keys(plugins).find((k) => k.startsWith("sieve@"));
    if (key) return plugins[key] === true ? file : null;
  }
  return null;
}

export const CURSOR_RULE_FRONTMATTER = "---\ndescription: How to use the sieve MCP tools to keep large output out of context\nalwaysApply: true\n---\n";
