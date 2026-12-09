import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { testSocket } from "./util";
import { connectSocket, writeLine } from "../src/daemon/common";
import { collectChecks, referencedVars } from "../src/setup/doctor";
import { probeSync } from "../src/setup/probe";
import { applyPlan, planSetup, type SetupOptions } from "../src/setup/setup";
import { ENTRY, HOOK_MATCHER, SESSION_HOOK_EVENTS } from "../src/setup/targets";

// Isolate everything that would otherwise touch the real home directory, Claude CLI or daemon.
const saved = { HOME: process.env.HOME, PATH: process.env.PATH, CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR, SOCK: process.env.SIEVE_DAEMON_SOCKET, SIEVE_HOME: process.env.SIEVE_HOME };
const fakeHome = realpathSync(mkdtempSync(join(tmpdir(), "sieve-home-")));
const socket = testSocket();

beforeAll(() => {
  process.env.HOME = fakeHome;
  process.env.CLAUDE_CONFIG_DIR = join(fakeHome, ".claude");
  // Only Bun (and system tools) on PATH: a real `claude` CLI must never be called (it would edit the real ~/.claude.json).
  // Windows CI has no claude CLI and symlinks need extra privileges there, so PATH stays as it is.
  if (process.platform !== "win32") {
    const bin = mkdtempSync(join(tmpdir(), "sieve-bin-"));
    symlinkSync(process.execPath, join(bin, "bun"));
    process.env.PATH = [bin, "/usr/bin", "/bin"].join(delimiter);
  }
  process.env.SIEVE_DAEMON_SOCKET = socket;
  process.env.SIEVE_HOME = join(fakeHome, ".sieve");
});

afterAll(async () => {
  try {
    const s = await connectSocket(socket);
    writeLine(s, { type: "shutdown" });
    s.end();
  } catch {}
  process.env.HOME = saved.HOME;
  process.env.PATH = saved.PATH;
  process.env.CLAUDE_CONFIG_DIR = saved.CLAUDE_CONFIG_DIR;
  process.env.SIEVE_DAEMON_SOCKET = saved.SOCK;
  process.env.SIEVE_HOME = saved.SIEVE_HOME;
});

const newProject = () => realpathSync(mkdtempSync(join(tmpdir(), "sieve-proj-")));
const json = (path: string) => JSON.parse(readFileSync(path, "utf8"));
const all = { mcp: true, rules: true, hook: true };

describe("setup", () => {
  test("project scope, local with cloud sync: writes every agent's config, rules and hook", async () => {
    const project = newProject();
    writeFileSync(join(project, ".mcp.json"), JSON.stringify({ mcpServers: { other: { command: "x" } } }));
    writeFileSync(join(project, "CLAUDE.md"), "# Team notes\n");
    const opts: SetupOptions = { project, agents: ["claude", "cursor", "gemini"], scope: "project", mode: "local", cloudUrl: "https://sync.example.dev", components: all };

    await applyPlan(await planSetup(opts));
    const firstRun = readFileSync(join(project, ".mcp.json"), "utf8");
    await applyPlan(await planSetup(opts));

    const claude = json(join(project, ".mcp.json"));
    expect(readFileSync(join(project, ".mcp.json"), "utf8")).toBe(firstRun);
    expect(claude.mcpServers.other).toEqual({ command: "x" });
    expect(claude.mcpServers.sieve).toEqual({
      command: process.execPath,
      args: [ENTRY],
      type: "stdio",
      env: { SIEVE_CLOUD_URL: "https://sync.example.dev", SIEVE_API_KEY: "${SIEVE_API_KEY}" },
    });
    expect(existsSync(join(project, ".mcp.json.sieve.bak"))).toBe(true);

    const cursor = json(join(project, ".cursor", "mcp.json")).mcpServers.sieve;
    expect(cursor.env).toEqual({ SIEVE_ROOT: "${workspaceFolder}", SIEVE_CLOUD_URL: "https://sync.example.dev", SIEVE_API_KEY: "${env:SIEVE_API_KEY}" });
    const gemini = json(join(project, ".gemini", "settings.json")).mcpServers.sieve;
    expect(gemini.type).toBeUndefined();
    expect(gemini.timeout).toBe(60000);

    const claudeMd = readFileSync(join(project, "CLAUDE.md"), "utf8");
    expect(claudeMd.startsWith("# Team notes\n\n<!-- sieve:start -->")).toBe(true);
    expect(claudeMd.match(/sieve:start/g)).toHaveLength(1);
    expect(readFileSync(join(project, ".cursor", "rules", "sieve.mdc"), "utf8")).toStartWith("---\ndescription:");
    expect(readFileSync(join(project, "GEMINI.md"), "utf8")).toContain("sieve_recall");
    expect(json(join(project, ".claude", "settings.local.json")).hooks.PreToolUse).toHaveLength(1);
  });

  test("remote mode writes HTTP entries with env-referenced keys and skips the hook", async () => {
    const project = newProject();
    const plan = await planSetup({ project, agents: ["claude", "cursor", "gemini"], scope: "project", mode: "remote", cloudUrl: "https://sync.example.dev", components: all });
    await applyPlan(plan);
    expect(plan.notes.join(" ")).toContain("skipped in remote mode");
    expect(json(join(project, ".mcp.json")).mcpServers.sieve).toEqual({
      type: "http",
      url: "https://sync.example.dev/mcp",
      headers: { Authorization: "Bearer ${SIEVE_API_KEY}" },
    });
    expect(json(join(project, ".cursor", "mcp.json")).mcpServers.sieve.headers.Authorization).toBe("Bearer ${env:SIEVE_API_KEY}");
    expect(json(join(project, ".gemini", "settings.json")).mcpServers.sieve.httpUrl).toBe("https://sync.example.dev/mcp");
    expect(existsSync(join(project, ".claude", "settings.local.json"))).toBe(false);
  });

  test("an unreadable config aborts the plan before anything is written", async () => {
    const project = newProject();
    await Bun.write(join(project, ".gemini", "settings.json"), "{ broken");
    await expect(planSetup({ project, agents: ["claude", "gemini"], scope: "project", mode: "local", components: all })).rejects.toThrow(/not a valid JSON/);
    expect(existsSync(join(project, ".mcp.json"))).toBe(false);
  });

  test("user scope: Claude without its CLI and Cursor rules become notes, not edits", async () => {
    const plan = await planSetup({ project: newProject(), agents: ["claude", "cursor"], scope: "user", mode: "local", components: all });
    expect(plan.notes.some((n) => n.includes("claude mcp add-json sieve"))).toBe(true);
    expect(plan.notes.some((n) => n.includes("Settings > Rules"))).toBe(true);
    expect(plan.changes.map((c) => c.file)).toContain(join(fakeHome, ".cursor", "mcp.json"));
    expect(plan.changes.map((c) => c.file)).toContain(join(fakeHome, ".claude", "settings.json"));
  });

  test("non-interactive CLI", async () => {
    const project = newProject();
    const proc = Bun.spawn([process.execPath, "run", ENTRY, "setup", "--yes", "--agents", "cursor", "--scope", "project", "--dir", project], {
      stdout: "pipe",
      stderr: "pipe",
      env: { ...process.env },
    });
    const [out, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
    expect(code).toBe(0);
    expect(out).toMatch(/created \.cursor[\\/]mcp\.json/);
    expect(json(join(project, ".cursor", "mcp.json")).mcpServers.sieve.args).toEqual([ENTRY]);
  });
});

describe("doctor", () => {
  test("referencedVars understands every client's syntax", () => {
    expect(referencedVars({ a: "${SIEVE_API_KEY}", b: "${env:GITHUB_TOKEN}", c: "Bearer $OTHER", d: "${workspaceFolder}", e: "${X:-d}" }).sort()).toEqual(
      ["GITHUB_TOKEN", "OTHER", "SIEVE_API_KEY", "X"],
    );
  });

  test("probeSync reports reachable, rejected and unreachable", async () => {
    const server = Bun.serve({ port: 0, fetch: (req) => new Response("{}", { status: req.headers.get("authorization") === "Bearer good" ? 200 : 401 }) });
    try {
      const base = server.url.href.replace(/\/$/, "");
      expect((await probeSync(base, "good")).ok).toBe(true);
      expect((await probeSync(base, "bad")).detail).toContain("rejected");
      expect((await probeSync(base, undefined)).detail).toContain("not set");
    } finally {
      server.stop(true);
    }
    expect((await probeSync("http://127.0.0.1:9", "k")).detail).toContain("unreachable");
  });

  test("a fresh local setup passes; breaking it is reported", async () => {
    const project = newProject();
    await applyPlan(await planSetup({ project, agents: ["claude", "cursor", "gemini"], scope: "project", mode: "local", components: all }));

    const healthy = await collectChecks(project);
    expect(healthy.filter((c) => c.status === "fail")).toEqual([]);
    const titles = healthy.map((c) => `${c.status} ${c.title}`);
    expect(titles).toContain("ok PreToolUse hook works");
    expect(titles.filter((t) => t === "ok local MCP server configured")).toHaveLength(3);
    expect(titles.filter((t) => t === "ok agent rules up to date")).toHaveLength(3);
    expect(titles.some((t) => /^ok session for .* answered$/.test(t))).toBe(true);

    const config = json(join(project, ".mcp.json"));
    config.mcpServers.sieve.args = ["run", "/nowhere/index.ts"];
    writeFileSync(join(project, ".mcp.json"), JSON.stringify(config));
    writeFileSync(join(project, "GEMINI.md"), "<!-- sieve:start -->\nold rules\n<!-- sieve:end -->\n");
    const broken = await collectChecks(project, { e2e: false });
    expect(broken.some((c) => c.status === "fail" && c.title.includes("entry file does not exist"))).toBe(true);
    expect(broken.some((c) => c.status === "warn" && c.section === "Gemini CLI" && c.title.includes("outdated"))).toBe(true);
  }, 30_000);

  test("nothing configured is a failure with a fix", async () => {
    const checks = await collectChecks(newProject(), { e2e: false });
    expect(checks).toContainEqual(expect.objectContaining({ status: "fail", title: "no agent is configured to use sieve", fix: "sieve setup" }));
  });
});

describe("sieve login credentials", () => {
  test("only linked folders sync, env wins, the stored key only goes to its own cloud, and login configs carry no secrets", async () => {
    const { cloudAuth, removeCredentials, removeLink, writeCredentials, writeLink } = await import("../src/auth/credentials");
    const { mcpEntry } = await import("../src/setup/targets");
    const linked = realpathSync(mkdtempSync(join(tmpdir(), "sieve-linked-")));
    const other = realpathSync(mkdtempSync(join(tmpdir(), "sieve-unlinked-")));
    writeCredentials({
      cloud_url: "https://cloud.example",
      account_key: "sk_sieve_acct_x",
      account_key_id: "acct_1",
      user: { name: "Dev", email: "dev@example.com" },
      created_at: 1,
      projects: { "repo-1a2b3c4d": { api_key: "sk_sieve_project", key_id: "key_1", name: "repo" } },
    });
    writeLink(linked, { cloud_url: "https://cloud.example", project_id: "repo-1a2b3c4d" });
    const synced = { url: "https://cloud.example", key: "sk_sieve_project", projectId: "repo-1a2b3c4d" };
    try {
      expect(cloudAuth({}, linked)).toEqual(synced);
      expect(cloudAuth({}, other)).toEqual({ url: undefined, key: undefined, projectId: undefined });
      expect(cloudAuth({})).toEqual({ url: undefined, key: undefined, projectId: undefined });
      expect(cloudAuth({ SIEVE_API_KEY: "${SIEVE_API_KEY}" }, linked)).toEqual(synced);
      expect(cloudAuth({ SIEVE_API_KEY: "sk_sieve_env" }, linked)).toMatchObject({ key: "sk_sieve_env", projectId: undefined });
      expect(cloudAuth({ SIEVE_CLOUD_URL: "https://other.example" }, linked)).toMatchObject({ url: "https://other.example", key: undefined });

      const local = mcpEntry("claude", { mode: "local", cloudUrl: "https://cloud.example", auth: "login" });
      expect(local.env).toBeUndefined();
      const remote = mcpEntry("claude", { mode: "remote", cloudUrl: "https://cloud.example", auth: "login" });
      expect(remote).toMatchObject({ type: "http", url: "https://cloud.example/mcp" });
      expect(String(remote.headersHelper)).toEndWith(" auth header");
      expect(JSON.stringify(remote)).not.toContain("sk_sieve");
      expect(mcpEntry("cursor", { mode: "remote", cloudUrl: "https://cloud.example", auth: "login" }).headers).toEqual({ Authorization: "Bearer ${env:SIEVE_API_KEY}" });
    } finally {
      removeCredentials();
    }
    expect(cloudAuth({}, linked)).toEqual({ url: undefined, key: undefined, projectId: undefined });
    removeLink(linked);
  });
});

describe("Claude Code plugin", () => {
  test("an enabled plugin replaces setup for Claude Code, and doctor counts it", async () => {
    const project = newProject();
    mkdirSync(join(project, ".claude"));
    writeFileSync(join(project, ".claude", "settings.json"), JSON.stringify({ enabledPlugins: { "sieve@sieve": true } }));
    const plan = await planSetup({ project, agents: ["claude", "cursor"], scope: "project", mode: "local", components: all });
    expect(plan.changes.some((c) => c.what.startsWith("Claude Code"))).toBe(false);
    expect(plan.changes.some((c) => c.what.startsWith("Cursor"))).toBe(true);
    expect(plan.notes.join("\n")).toContain("sieve plugin");

    const checks = await collectChecks(project, { e2e: false });
    expect(checks.some((c) => c.title.startsWith("sieve plugin enabled") && c.status === "ok")).toBe(true);
    expect(checks.some((c) => c.title === "no agent is configured to use sieve")).toBe(false);

    // A more specific file that turns it off wins.
    writeFileSync(join(project, ".claude", "settings.local.json"), JSON.stringify({ enabledPlugins: { "sieve@sieve": false } }));
    const again = await planSetup({ project, agents: ["claude"], scope: "project", mode: "local", components: all });
    expect(again.changes.some((c) => c.what.startsWith("Claude Code"))).toBe(true);
  });

  test("the manifest follows the package version and setup's hook events", () => {
    const root = join(import.meta.dir, "..");
    const pkg = json(join(root, "package.json"));
    const manifest = json(join(root, ".claude-plugin", "plugin.json"));
    const hooks = json(join(root, "hooks", "hooks.json")).hooks as Record<string, Array<{ matcher?: string; hooks: Array<{ args: string[] }> }>>;
    expect(manifest.version).toBe(pkg.version);
    expect(Object.keys(hooks).sort()).toEqual(["PreToolUse", ...SESSION_HOOK_EVENTS].sort());
    expect(hooks.PreToolUse![0]!.matcher).toBe(HOOK_MATCHER);
    for (const groups of Object.values(hooks)) {
      for (const file of groups.flatMap((g) => g.hooks.map((h) => h.args[0]!))) {
        expect(pkg.files).toContain("dist");
        expect(file.startsWith("${CLAUDE_PLUGIN_ROOT}/dist/hooks/")).toBe(true);
      }
    }
    expect(hooks.SessionStart![0]!.hooks[0]!.args).toContain("--rules");
  });
});
