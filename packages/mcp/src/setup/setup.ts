import * as p from "@clack/prompts";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { PKG_ROOT, viaShim } from "../runtime";
import { join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import { readCredentials, readLink } from "../auth/credentials";
import { type Json, readJson, upsertBlock, writeJson, writeText } from "./files";
import { probeRemote, probeSync } from "./probe";
import {
  AGENT_LABEL,
  AGENTS,
  type Agent,
  agentPaths,
  CURSOR_RULE_FRONTMATTER,
  detectAgents,
  HOOK_MATCHER,
  hookCommand,
  isSieveHookCommand,
  isSieveSessionHookCommand,
  KEY_VAR,
  type Mode,
  mcpEntry,
  normalizeUrl,
  RULES_TEMPLATE,
  type Scope,
  SERVER_NAME,
  SESSION_HOOK_EVENTS,
  sievePluginSettings,
  sessionHookCommand,
  home,
  which,
} from "./targets";

export interface Components {
  mcp: boolean;
  rules: boolean;
  hook: boolean;
  /** Claude Code session journal hooks; defaults to on where hooks apply. */
  session?: boolean;
}

export interface SetupOptions {
  project: string;
  agents: Agent[];
  scope: Scope;
  mode: Mode;
  cloudUrl?: string;
  auth?: "env" | "login";
  components: Components;
}

/** True when `sieve login` holds a key for this cloud. */
const loggedInTo = (cloudUrl: string | undefined) => {
  const creds = readCredentials();
  return !!(creds && cloudUrl && new URL(creds.cloud_url).origin === new URL(cloudUrl).origin);
};

export interface Change {
  file: string;
  action: "create" | "update";
  what: string;
  apply: () => Promise<void>;
}

export interface Plan {
  changes: Change[];
  notes: string[];
}

type HookEntry = { type?: string; command?: string; [k: string]: unknown };
type HookGroup = { matcher?: string; hooks?: HookEntry[]; [k: string]: unknown };

/** Claude Code user scope: replace the server through its CLI, never by editing ~/.claude.json. */
export async function applyMcpViaClaudeCli(opts: SetupOptions): Promise<void> {
  const run = async (args: string[]) => {
    return new Promise<{ code: number | null; err: string }>((done, fail) => {
      const [cmd, argv, shell] = viaShim("claude", ["mcp", ...args]);
      const proc = spawn(cmd, argv, { ...shell, stdio: ["ignore", "ignore", "pipe"], windowsHide: true });
      let err = "";
      proc.stderr.setEncoding("utf8").on("data", (d: string) => (err += d));
      proc.on("error", fail);
      proc.on("close", (code) => done({ code, err: err.trim() }));
    });
  };
  await run(["remove", SERVER_NAME, "--scope", "user"]);
  const added = await run(["add-json", SERVER_NAME, JSON.stringify(mcpEntry("claude", opts)), "--scope", "user"]);
  if (added.code !== 0) throw new Error(`claude mcp add-json failed: ${added.err}`);
}

export async function applyMcp(file: string, agent: Agent, opts: SetupOptions): Promise<void> {
  const config = await readJson(file);
  const servers = (config.mcpServers ??= {}) as Json;
  servers[SERVER_NAME] = mcpEntry(agent, opts);
  await writeJson(file, config);
}

/** Keeps every other hook; replaces sieve's own entry so reruns never duplicate it. */
export async function applyHook(file: string): Promise<void> {
  const settings = await readJson(file);
  const hooks = (settings.hooks ??= {}) as Record<string, HookGroup[]>;
  const others = (hooks.PreToolUse ?? [])
    .map((g) => ({ ...g, hooks: (g.hooks ?? []).filter((h) => !isSieveHookCommand(h.command)) }))
    .filter((g) => g.hooks.length);
  hooks.PreToolUse = [...others, { matcher: HOOK_MATCHER, hooks: [{ type: "command", command: hookCommand(), timeout: 10 }] }];
  await writeJson(file, settings);
}

/** Adds the session journal hook to each of its events, replacing sieve's earlier entry and keeping every other hook. */
export async function applySessionHooks(file: string): Promise<void> {
  const settings = await readJson(file);
  const hooks = (settings.hooks ??= {}) as Record<string, HookGroup[]>;
  for (const event of SESSION_HOOK_EVENTS) {
    const others = (hooks[event] ?? [])
      .map((g) => ({ ...g, hooks: (g.hooks ?? []).filter((h) => !isSieveSessionHookCommand(h.command)) }))
      .filter((g) => g.hooks.length);
    hooks[event] = [...others, { hooks: [{ type: "command", command: sessionHookCommand(), timeout: 5 }] }];
  }
  await writeJson(file, settings);
}

/** `sieve setup-hooks`: the Claude Code PreToolUse hook and CLAUDE.md rules for one project, no prompts. */
export async function installHooks(target: string): Promise<{ settingsPath: string; rulesPath: string }> {
  const settingsPath = join(target, ".claude", "settings.local.json");
  const rulesPath = join(target, "CLAUDE.md");
  // Hook first: it validates settings.local.json, so a broken file stops before CLAUDE.md is touched.
  await applyHook(settingsPath);
  await applyRules(rulesPath, false);
  return { settingsPath, rulesPath };
}

export async function applyRules(file: string, owned: boolean): Promise<void> {
  const rules = (await readFile(RULES_TEMPLATE, "utf8")).trim();
  if (owned) return writeText(file, `${CURSOR_RULE_FRONTMATTER}\n${rules}\n`);
  const current = existsSync(file) ? await readFile(file, "utf8") : "";
  await writeText(file, upsertBlock(current, rules));
}

/** Validates every target up front (an unreadable config aborts the whole plan) and lists what would change. */
export async function planSetup(opts: SetupOptions): Promise<Plan> {
  const changes: Change[] = [];
  const notes: string[] = [];
  const action = (file: string): Change["action"] => (existsSync(file) ? "update" : "create");
  const plugin = opts.agents.includes("claude") ? await sievePluginSettings(opts.project) : null;
  for (const agent of opts.agents) {
    const paths = agentPaths(agent, opts.scope, opts.project);
    const label = AGENT_LABEL[agent];
    if (agent === "claude" && plugin) {
      notes.push(`Claude Code already gets sieve from the sieve plugin (enabled in ${display(plugin, home())}), so its MCP server, rules and hooks were skipped.`);
      continue;
    }
    if (opts.components.mcp && paths.mcpViaCli) {
      const what = `${label}: MCP server "${SERVER_NAME}" (${opts.mode}, via claude mcp add-json --scope user)`;
      if (which("claude")) {
        changes.push({ file: paths.mcpConfig, action: "update", what, apply: () => applyMcpViaClaudeCli(opts) });
      } else {
        notes.push(`claude CLI not found, so the user-scope MCP server was not added. Run: claude mcp add-json ${SERVER_NAME} '${JSON.stringify(mcpEntry("claude", opts))}' --scope user`);
      }
    } else if (opts.components.mcp) {
      await readJson(paths.mcpConfig);
      changes.push({ file: paths.mcpConfig, action: action(paths.mcpConfig), what: `${label}: MCP server "${SERVER_NAME}" (${opts.mode})`, apply: () => applyMcp(paths.mcpConfig, agent, opts) });
    }
    if (opts.components.rules) {
      if (paths.rules) {
        const file = paths.rules;
        changes.push({ file, action: action(file), what: `${label}: agent rules`, apply: () => applyRules(file, paths.rulesOwned) });
      } else {
        notes.push(`${label} keeps user-level rules in its settings UI: paste templates/AGENT_RULES.md into Settings > Rules.`);
      }
    }
    if (opts.components.hook && paths.hookSettings) {
      if (opts.mode === "remote") {
        notes.push("The Claude Code hook points agents at local-only tools (sieve_execute, sieve_index with path), so it is skipped in remote mode.");
      } else {
        await readJson(paths.hookSettings);
        const file = paths.hookSettings;
        changes.push({ file, action: action(file), what: `${label}: PreToolUse hook (large reads, WebFetch, curl)`, apply: () => applyHook(file) });
      }
    }
    if (opts.components.session !== false && paths.hookSettings && opts.mode === "local") {
      await readJson(paths.hookSettings);
      const file = paths.hookSettings;
      changes.push({ file, action: action(file), what: `${label}: session journal hooks (prompts, commands, edits, errors; summary at session start)`, apply: () => applySessionHooks(file) });
    }
  }
  if (opts.mode === "remote" && opts.auth === "login" && opts.agents.some((a) => a !== "claude")) {
    notes.push(`Cursor and Gemini CLI send the key from $${KEY_VAR}: export ${KEY_VAR}="$(sieve auth token)" in the environment they start from.`);
  }
  if (opts.mode === "local" && /[\\/](_npx|bunx-[^\\/]*)[\\/]/.test(PKG_ROOT)) {
    notes.push("sieve is running from a temporary npx or bunx cache and the configs point into it. Install it first (npm install -g @agungkes/sieve, or bun add -g @agungkes/sieve), then rerun sieve setup.");
  }
  if (opts.mode === "local" && opts.scope === "project" && opts.components.mcp) {
    notes.push("Project-scope local configs contain absolute paths to this machine's Bun and sieve install; teammates should run setup themselves (user scope avoids committing them).");
  }
  return { changes, notes };
}

export async function applyPlan(plan: Plan): Promise<void> {
  for (const change of plan.changes) await change.apply();
}

const display = (file: string, project: string) => {
  const rel = relative(project, file);
  if (!rel.startsWith("..")) return rel;
  return file.startsWith(home()) ? `~${file.slice(home().length)}` : file;
};


function ask<T>(value: T): Exclude<T, symbol> {
  if (p.isCancel(value)) {
    p.cancel("Setup cancelled, nothing was changed.");
    process.exit(0);
  }
  return value as Exclude<T, symbol>;
}

/** `sieve setup [--yes] [--agents claude,cursor] [--scope user] [--mode local] [--cloud-url URL] [--skip hook,rules] [--dir PATH]` */
export async function runSetup(argv: string[]): Promise<void> {
  const { values } = parseArgs({
    args: argv,
    options: {
      yes: { type: "boolean", short: "y", default: false },
      agents: { type: "string" },
      scope: { type: "string" },
      mode: { type: "string" },
      "cloud-url": { type: "string" },
      skip: { type: "string", default: "" },
      dir: { type: "string" },
    },
  });
  const project = resolve(values.dir ?? process.cwd());
  const skip = new Set(values.skip.split(",").map((s) => s.trim()));
  // Remote gives up shell, files and hooks, so it is only for machines that cannot run the local server.
  const mode = (values.mode ?? "local") as Mode;
  if (mode !== "local" && mode !== "remote") throw new Error("--mode must be local or remote");

  if (values.yes || !process.stdin.isTTY) {
    if (!values.yes) throw new Error("No terminal for prompts; rerun with --yes and flags (see --help in the README).");
    const opts: SetupOptions = {
      project,
      agents: (values.agents?.split(",").map((a) => a.trim()) as Agent[] | undefined) ?? detectAgents(project),
      scope: (values.scope ?? (mode === "local" ? "user" : "project")) as Scope,
      mode,
      cloudUrl: values["cloud-url"] ? normalizeUrl(values["cloud-url"]) : undefined,
      auth: undefined,
      components: { mcp: !skip.has("mcp"), rules: !skip.has("rules"), hook: !skip.has("hook"), session: !skip.has("session") },
    };
    if (!opts.agents.length || opts.agents.some((a) => !AGENTS.includes(a))) throw new Error(`--agents must list some of: ${AGENTS.join(", ")}`);
    if (mode === "remote" && !opts.cloudUrl) throw new Error("--mode remote needs --cloud-url");
    opts.auth = !process.env[KEY_VAR] && loggedInTo(opts.cloudUrl) ? "login" : "env";
    const plan = await planSetup(opts);
    await applyPlan(plan);
    for (const c of plan.changes) console.log(`${c.action === "create" ? "created" : "updated"} ${display(c.file, project)}  (${c.what})`);
    for (const n of plan.notes) console.log(`note: ${n}`);
    return;
  }

  p.intro("sieve setup");
  const detected = detectAgents(project);
  const agents = ask(
    await p.multiselect({
      message: "Which agents should use sieve?",
      options: AGENTS.map((a) => ({ value: a, label: AGENT_LABEL[a], hint: detected.includes(a) ? "detected" : undefined })),
      initialValues: detected.length ? detected : ["claude"],
      required: true,
    }),
  ) as Agent[];

  let cloudUrl: string | undefined;
  let key: string | undefined;
  let auth: "env" | "login" = "env";
  const wantsCloud =
    mode === "remote" ||
    ask(await p.confirm({ message: "Sync memories with a sieve cloud project?", initialValue: false }));
  if (wantsCloud) {
    cloudUrl = normalizeUrl(
      ask(
        await p.text({
          message: "sieve cloud URL",
          placeholder: "https://sieve.example.com",
          initialValue: readCredentials()?.cloud_url,
          validate: (v) => {
            try {
              normalizeUrl(v ?? "");
            } catch (e) {
              return e instanceof Error ? e.message : "invalid URL";
            }
          },
        }),
      ),
    );
    if (process.env[KEY_VAR]) {
      key = process.env[KEY_VAR];
    } else {
      const { here, linkInteractive, loginInteractive } = await import("./login-cli");
      let creds = loggedInTo(cloudUrl) ? readCredentials() : null;
      if (creds) p.log.info(`Logged in as ${creds.user.name} <${creds.user.email}>.`);
      else {
        const how = ask(
          await p.select({
            message: "How should this machine authenticate?",
            options: [
              { value: "login", label: "Log in with the browser", hint: "recommended: no keys to copy, no env vars to set" },
              { value: "paste", label: "Paste an API key", hint: `configs then reference $${KEY_VAR}` },
            ],
          }),
        );
        if (how === "login") creds = await loginInteractive(cloudUrl);
        else {
          key = ask(
            await p.password({
              message: `API key for this project (from the sieve console). Used only to test the connection; configs reference $${KEY_VAR}.`,
              validate: (v) => (v?.startsWith("sk_sieve_") ? undefined : "keys start with sk_sieve_"),
            }),
          );
        }
      }
      if (creds) {
        auth = "login";
        const root = here();
        if (!readLink(root) && ask(await p.confirm({ message: "Sync this repo with a sieve cloud project? (sieve link; creates it if nobody has it yet)", initialValue: true }))) {
          try {
            await linkInteractive(root);
          } catch (e) {
            p.log.warn(`Not linked: ${e instanceof Error ? e.message : String(e)}`);
          }
        }
        const linked = readLink(root);
        key = linked ? readCredentials()?.projects[linked.project_id]?.api_key : undefined;
        if (!key) p.log.info("A repo syncs once you run sieve link in it; other repos stay local.");
      }
    }
    if (!key && mode === "remote") {
      p.cancel("Remote mode needs a linked project or an API key. Run sieve link here, then sieve setup again.");
      return;
    }
    if (key) {
      const spin = p.spinner();
      spin.start("Testing the connection");
      const result = mode === "remote" ? await probeRemote(cloudUrl, key) : await probeSync(cloudUrl, key);
      spin.stop(result.ok ? `Connected: ${result.detail}` : `Connection failed: ${result.detail}`);
      if (!result.ok && !ask(await p.confirm({ message: "Write the configuration anyway?", initialValue: false }))) {
        p.cancel("Nothing was changed.");
        return;
      }
    }
  }

  const scope = ask(
    await p.select({
      message: "Install for",
      initialValue: mode === "local" ? "user" : "project",
      options: [
        { value: "user", label: "Me, in every project", hint: mode === "local" ? "recommended for local: configs hold paths on this machine" : "home-directory configs" },
        { value: "project", label: `This project only (${display(project, home())})`, hint: mode === "remote" ? "recommended for remote: shareable with the team" : undefined },
      ],
    }),
  ) as Scope;

  const componentOptions = [
    { value: "mcp", label: "MCP server config" },
    { value: "rules", label: "Agent rules", hint: "CLAUDE.md / GEMINI.md / .cursor/rules" },
  ];
  if (agents.includes("claude") && mode === "local") {
    componentOptions.push({ value: "hook", label: "Claude Code hook", hint: "steers large reads, WebFetch and curl to sieve" });
    componentOptions.push({ value: "session", label: "Session journal", hint: "records prompts, commands, edits, errors; previous session summary at start" });
  }
  const picked = ask(
    await p.multiselect({ message: "What to install", options: componentOptions, initialValues: componentOptions.map((o) => o.value), required: true }),
  ) as string[];

  const opts: SetupOptions = {
    project,
    agents,
    scope,
    mode,
    cloudUrl,
    auth,
    components: { mcp: picked.includes("mcp"), rules: picked.includes("rules"), hook: picked.includes("hook"), session: picked.includes("session") },
  };
  let plan: Plan;
  try {
    plan = await planSetup(opts);
  } catch (e) {
    p.cancel(e instanceof Error ? e.message : String(e));
    process.exit(1);
  }
  p.note(
    [...plan.changes.map((c) => `${c.action === "create" ? "+" : "~"} ${display(c.file, project)}\n  ${c.what}`), ...plan.notes.map((n) => `! ${n}`)].join("\n"),
    "Planned changes",
  );
  if (!ask(await p.confirm({ message: "Apply these changes?" }))) {
    p.cancel("Nothing was changed.");
    return;
  }
  await applyPlan(plan);
  p.log.success(`Wrote ${plan.changes.length} file(s). Existing files were backed up as <file>.sieve.bak.`);
  const next = ["Restart the agents (or reload MCP servers) to pick up the config.", "Check everything with: sieve doctor"];
  if (cloudUrl && !process.env[KEY_VAR]) next.unshift(`Add to your shell profile (not to the repo): export ${KEY_VAR}=${key}`);
  p.outro(next.join("\n"));
}
