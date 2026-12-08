import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { codeStatus, pull, runUpgrade } from "../src/setup/upgrade";
import { ENTRY, hookCommand, mcpEntry, sessionHookCommand } from "../src/setup/targets";
import { testSocket } from "./util";

const saved = { HOME: process.env.HOME, PATH: process.env.PATH, CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR, SOCK: process.env.SIEVE_DAEMON_SOCKET, SIEVE_HOME: process.env.SIEVE_HOME };
const fakeHome = realpathSync(mkdtempSync(join(tmpdir(), "sieve-up-home-")));

beforeAll(() => {
  process.env.HOME = fakeHome;
  process.env.CLAUDE_CONFIG_DIR = join(fakeHome, ".claude");
  process.env.SIEVE_HOME = join(fakeHome, ".sieve");
  process.env.SIEVE_DAEMON_SOCKET = testSocket();
  // No claude CLI on PATH (it would touch the real ~/.claude.json); keep git for the checkout tests.
  if (process.platform !== "win32") process.env.PATH = ["/usr/bin", "/bin", "/opt/homebrew/bin", "/usr/local/bin"].join(delimiter);
});
afterAll(() => {
  for (const [k, v] of Object.entries({ HOME: saved.HOME, PATH: saved.PATH, CLAUDE_CONFIG_DIR: saved.CLAUDE_CONFIG_DIR, SIEVE_DAEMON_SOCKET: saved.SOCK, SIEVE_HOME: saved.SIEVE_HOME })) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

const json = (path: string) => JSON.parse(readFileSync(path, "utf8"));
const project = () => realpathSync(mkdtempSync(join(tmpdir(), "sieve-up-proj-")));

/** An install from an older version: stale MCP path, old rules, PreToolUse hook at an old checkout, no session journal. */
function oldInstall(dir: string) {
  writeFileSync(join(dir, ".mcp.json"), JSON.stringify({ mcpServers: { sieve: { type: "stdio", command: process.execPath, args: ["run", "/old/sieve/packages/mcp/src/index.ts"] }, other: { command: "x" } } }));
  writeFileSync(join(dir, "CLAUDE.md"), "# Team\n\n<!-- sieve:start -->\nold rules\n<!-- sieve:end -->\n");
  mkdirSync(join(dir, ".claude"), { recursive: true });
  writeFileSync(
    join(dir, ".claude", "settings.local.json"),
    JSON.stringify({ hooks: { PreToolUse: [{ matcher: "Read|WebFetch|Bash", hooks: [{ type: "command", command: 'bun run "/old/sieve/packages/mcp/hooks/pre-tool-use.ts"' }] }, { matcher: "Edit", hooks: [{ type: "command", command: "./lint.sh" }] }] } }),
  );
}

describe("sieve_upgrade", () => {
  test("refreshes stale configs, rules and hooks, adds the session journal, and is idempotent", async () => {
    const dir = project();
    oldInstall(dir);
    const report = await runUpgrade({ project: dir, checkCode: false });
    expect(report).toContain("| Claude Code (project) MCP server | args run /old/sieve/packages/mcp/src/index.ts |");
    expect(report).toContain("agent rules | older template | current template");
    expect(report).toContain("Claude Code session hooks");
    expect(json(join(dir, ".mcp.json")).mcpServers.sieve).toEqual(mcpEntry("claude", { mode: "local" }));
    expect(json(join(dir, ".mcp.json")).mcpServers.other).toEqual({ command: "x" });
    expect(readFileSync(join(dir, "CLAUDE.md"), "utf8")).toContain("sieve_resume");
    const settings = json(join(dir, ".claude", "settings.local.json"));
    expect(settings.hooks.PreToolUse.flatMap((g: { hooks: Array<{ command: string }> }) => g.hooks.map((h) => h.command))).toEqual(["./lint.sh", hookCommand()]);
    expect(settings.hooks.SessionStart[0].hooks[0].command).toBe(sessionHookCommand());

    expect(await runUpgrade({ project: dir, checkCode: false })).toContain("| integrations | 1 install(s) | already current |");
  });

  test("with nothing installed it says so", async () => {
    expect(await runUpgrade({ project: project(), checkCode: false })).toContain("not configured for any agent");
  });

  test("uninstall removes sieve everywhere but keeps other content, and data unless purged", async () => {
    const dir = project();
    oldInstall(dir);
    await runUpgrade({ project: dir, checkCode: false });
    mkdirSync(join(dir, ".cursor", "rules"), { recursive: true });
    writeFileSync(join(dir, ".cursor", "mcp.json"), JSON.stringify({ mcpServers: { sieve: mcpEntry("cursor", { mode: "local" }) } }));
    writeFileSync(join(dir, ".cursor", "rules", "sieve.mdc"), "---\nalwaysApply: true\n---\nrules");
    mkdirSync(process.env.SIEVE_HOME!, { recursive: true });

    const report = await runUpgrade({ project: dir, mode: "uninstall" });
    expect(json(join(dir, ".mcp.json")).mcpServers).toEqual({ other: { command: "x" } });
    expect(json(join(dir, ".cursor", "mcp.json")).mcpServers).toEqual({});
    expect(existsSync(join(dir, ".cursor", "rules", "sieve.mdc"))).toBe(false);
    expect(readFileSync(join(dir, "CLAUDE.md"), "utf8")).toBe("# Team\n");
    const hooks = json(join(dir, ".claude", "settings.local.json")).hooks;
    expect(hooks).toEqual({ PreToolUse: [{ matcher: "Edit", hooks: [{ type: "command", command: "./lint.sh" }] }] });
    expect(report).toContain("kept; pass purge_data");
    expect(existsSync(process.env.SIEVE_HOME!)).toBe(true);

    await runUpgrade({ project: dir, mode: "uninstall", purgeData: true });
    expect(existsSync(process.env.SIEVE_HOME!)).toBe(false);
  });
});

describe("code status and pull", () => {
  const sh = (cwd: string, ...cmd: string[]) => {
    const p = Bun.spawnSync(cmd, { cwd, stdout: "pipe", stderr: "pipe", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } });
    if (p.exitCode !== 0) throw new Error(`${cmd.join(" ")}: ${p.stderr}`);
    return p.stdout.toString().trim();
  };

  test("reports commits behind upstream and fast-forwards a clean checkout", () => {
    const base = realpathSync(mkdtempSync(join(tmpdir(), "sieve-up-git-")));
    const upstream = join(base, "upstream");
    mkdirSync(upstream);
    sh(upstream, "git", "init", "-q", "-b", "main");
    writeFileSync(join(upstream, "package.json"), "{}");
    sh(upstream, "git", "add", ".");
    sh(upstream, "git", "commit", "-q", "-m", "v1");
    sh(base, "git", "clone", "-q", upstream, "checkout");
    const checkout = join(base, "checkout");
    // codeStatus only trusts repos that really are a sieve checkout.
    mkdirSync(join(upstream, "packages", "mcp"), { recursive: true });
    writeFileSync(join(upstream, "packages", "mcp", "package.json"), JSON.stringify({ name: "@agungkes/sieve" }));
    sh(upstream, "git", "add", ".");
    sh(upstream, "git", "commit", "-q", "-m", "layout");
    sh(checkout, "git", "pull", "-q");
    writeFileSync(join(upstream, "CHANGELOG"), "v2");
    sh(upstream, "git", "add", ".");
    sh(upstream, "git", "commit", "-q", "-m", "v2");

    const status = codeStatus(checkout);
    expect(status.behind).toBe(1);
    expect(status.after).toContain("1 commit(s) behind upstream");
    expect(pull(status).after).toStartWith("now at");
    expect(codeStatus(checkout).after).toStartWith("up to date");

    writeFileSync(join(upstream, "CHANGELOG"), "v3");
    sh(upstream, "git", "commit", "-qam", "v3");
    writeFileSync(join(checkout, "package.json"), '{"local":"change"}');
    expect(pull(codeStatus(checkout)).after).toContain("local changes");
  }, 60_000);

  test("another repo (for example a project with sieve in node_modules) is never treated as the checkout", () => {
    const repo = realpathSync(mkdtempSync(join(tmpdir(), "sieve-up-other-")));
    sh(repo, "git", "init", "-q");
    writeFileSync(join(repo, "package.json"), "{}");
    sh(repo, "git", "add", ".");
    sh(repo, "git", "commit", "-q", "-m", "app");
    expect(codeStatus(repo).before).toBe("installed package");
    mkdirSync(join(repo, "node_modules", "@agungkes", "sieve", "src"), { recursive: true });
    expect(codeStatus(join(repo, "node_modules", "@agungkes", "sieve", "src")).before).toBe("installed package");
  });

  test("outside a git checkout it points at the package manager", () => {
    expect(codeStatus(realpathSync(mkdtempSync(join(tmpdir(), "plain-")))).after).toContain("bun add -g @agungkes/sieve@latest");
    expect(ENTRY).toContain("index.ts");
  });
});
