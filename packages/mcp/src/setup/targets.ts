import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { userHome as home } from "../paths";

export type Agent = "claude" | "cursor" | "gemini";
export type Scope = "project" | "user";
export type Mode = "local" | "remote";

export const AGENTS: Agent[] = ["claude", "cursor", "gemini"];
export const AGENT_LABEL: Record<Agent, string> = { claude: "Claude Code", cursor: "Cursor", gemini: "Gemini CLI" };

/** Read at call time (os.homedir() and Bun.which keep startup values), so tests and overrides take effect. */
export { home };
export const which = (cmd: string): string | null => Bun.which(cmd, { PATH: process.env.PATH ?? "" });

export const ENTRY = fileURLToPath(new URL("../index.ts", import.meta.url));
export const HOOK_PATH = fileURLToPath(new URL("../../hooks/pre-tool-use.ts", import.meta.url));
export const SESSION_HOOK_PATH = fileURLToPath(new URL("../../hooks/session.ts", import.meta.url));
/** Claude Code events the session journal listens to; no matcher means every tool. */
export const SESSION_HOOK_EVENTS = ["PostToolUse", "PostToolUseFailure", "UserPromptSubmit", "SessionStart"] as const;
export const RULES_TEMPLATE = fileURLToPath(new URL("../../templates/AGENT_RULES.md", import.meta.url));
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
export const authHeaderCommand = (): string =>
  `${JSON.stringify(process.execPath.replaceAll("\\", "/"))} run ${JSON.stringify(ENTRY.replaceAll("\\", "/"))} auth header`;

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
  // GUI-launched clients often lack ~/.bun/bin on PATH, so use the absolute Bun binary.
  const entry: Record<string, unknown> = { command: process.execPath, args: ["run", ENTRY] };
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
// Forward slashes work for Bun on Windows too and avoid backslash escaping in the shell Claude Code uses.
export const hookCommand = (): string => `bun run ${JSON.stringify(HOOK_PATH.replaceAll("\\", "/"))}`;
export const sessionHookCommand = (): string => `bun run ${JSON.stringify(SESSION_HOOK_PATH.replaceAll("\\", "/"))}`;
export const isSieveSessionHookCommand = (command: unknown): boolean =>
  typeof command === "string" && command.replaceAll("\\", "/").includes("/hooks/session.ts") && command.includes("sieve");
export const isSieveHookCommand = (command: unknown): boolean =>
  typeof command === "string" && command.replaceAll("\\", "/").includes("/hooks/pre-tool-use.ts") && command.includes("sieve");

export const CURSOR_RULE_FRONTMATTER = "---\ndescription: How to use the sieve MCP tools to keep large output out of context\nalwaysApply: true\n---\n";
