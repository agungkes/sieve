import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decide, LARGE_READ_BYTES } from "../hooks/pre-tool-use";
import { HOOK_PATH, installHooks } from "../scripts/install-hooks";
import { hookCommand } from "../src/setup/targets";

const dir = mkdtempSync(join(tmpdir(), "sieve-hook-"));
const big = join(dir, "big.log");
const small = join(dir, "small.txt");
writeFileSync(big, "x".repeat(LARGE_READ_BYTES + 1));
writeFileSync(small, "hello");
writeFileSync(join(dir, "shot.png"), "x".repeat(LARGE_READ_BYTES * 2));

const bash = (command: string) => decide({ tool_name: "Bash", tool_input: { command }, cwd: dir });

describe("decide", () => {
  test("Read: blocks large whole-file reads only", () => {
    expect(decide({ tool_name: "Read", tool_input: { file_path: big }, cwd: dir })).toContain("sieve_index({ path: \"big.log\" })");
    expect(decide({ tool_name: "Read", tool_input: { file_path: big, limit: 100 }, cwd: dir })).toBeNull();
    expect(decide({ tool_name: "Read", tool_input: { file_path: big, offset: 10 }, cwd: dir })).toBeNull();
    expect(decide({ tool_name: "Read", tool_input: { file_path: small }, cwd: dir })).toBeNull();
    expect(decide({ tool_name: "Read", tool_input: { file_path: join(dir, "shot.png") }, cwd: dir })).toBeNull();
    expect(decide({ tool_name: "Read", tool_input: { file_path: join(dir, "missing.txt") }, cwd: dir })).toBeNull();
  });

  test("WebFetch: always redirected to sieve", () => {
    expect(decide({ tool_name: "WebFetch", tool_input: { url: "https://bun.sh/docs" } })).toContain('sieve_index({ url: "https://bun.sh/docs" })');
  });

  test("Bash: blocks curl/wget to external hosts, allows local, downloads and the marker", () => {
    expect(bash("curl -s https://api.github.com/repos/oven-sh/bun | jq .stargazers_count")).toContain("sdk.http");
    expect(bash("wget -qO- https://example.com")).toContain("sieve_index");
    expect(bash("curl http://localhost:3000/health")).toBeNull();
    expect(bash("curl http://127.0.0.1:8787/v1/sync/pull")).toBeNull();
    expect(bash("curl http://10.0.0.5/metrics")).toBeNull();
    expect(bash("curl -L -o bun.zip https://example.com/bun.zip")).toBeNull();
    expect(bash("curl -sSL https://example.com/install.sh > install.sh")).toBeNull();
    expect(bash("curl -I https://example.com")).toBeNull();
    expect(bash("curl https://example.com # sieve-allow")).toBeNull();
    expect(bash("git log --oneline -5")).toBeNull();
    expect(bash("echo curl is a tool")).toBeNull();
  });

  test("Bash: SIEVE_ALLOW_HOSTS lets curl to listed hosts and their subdomains through", () => {
    process.env.SIEVE_ALLOW_HOSTS = " coda.io, *.atlassian.net ";
    try {
      expect(bash("curl -s https://coda.io/apis/v1/docs")).toBeNull();
      expect(bash("curl -s https://acme.atlassian.net/rest/api/3/issue/X-1")).toBeNull();
      expect(bash("curl -s https://notcoda.io/x")).toContain("SIEVE_ALLOW_HOSTS");
      expect(bash("curl https://coda.io/a https://example.com/b")).toContain("example.com");
    } finally {
      delete process.env.SIEVE_ALLOW_HOSTS;
    }
  });

  test("other tools and odd payloads pass", () => {
    expect(decide({ tool_name: "mcp__sieve__sieve_execute", tool_input: {} })).toBeNull();
    expect(decide({})).toBeNull();
    expect(decide({ tool_name: "Read", tool_input: { file_path: 42 } })).toBeNull();
  });
});

describe("hook process", () => {
  const run = async (stdin: string, env: Record<string, string> = {}) => {
    const proc = Bun.spawn([process.execPath, "run", HOOK_PATH], {
      stdin: new Blob([stdin]),
      stdout: "pipe",
      env: { ...process.env, ...env },
    });
    const [out, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
    return { out: out.trim(), code };
  };

  test("prints a deny decision for a large read and nothing for a small one", async () => {
    const denied = await run(JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "Read", tool_input: { file_path: big }, cwd: dir }));
    expect(denied.code).toBe(0);
    expect(JSON.parse(denied.out).hookSpecificOutput).toMatchObject({ hookEventName: "PreToolUse", permissionDecision: "deny" });
    const allowed = await run(JSON.stringify({ tool_name: "Read", tool_input: { file_path: small }, cwd: dir }));
    expect(allowed).toEqual({ out: "", code: 0 });
  });

  test("fails open on garbage input and when disabled", async () => {
    expect(await run("not json")).toEqual({ out: "", code: 0 });
    expect(await run("")).toEqual({ out: "", code: 0 });
    const disabled = await run(JSON.stringify({ tool_name: "WebFetch", tool_input: { url: "https://x.dev" } }), { SIEVE_HOOKS: "off" });
    expect(disabled).toEqual({ out: "", code: 0 });
  });
});

describe("installHooks", () => {
  test("merges into existing settings and CLAUDE.md, idempotently", async () => {
    const project = mkdtempSync(join(tmpdir(), "sieve-install-"));
    await Bun.write(
      join(project, ".claude", "settings.local.json"),
      JSON.stringify({
        permissions: { allow: ["Bash(git status)"] },
        hooks: { PreToolUse: [{ matcher: "Edit", hooks: [{ type: "command", command: "./lint.sh" }] }], Stop: [] },
      }),
    );
    await Bun.write(join(project, "CLAUDE.md"), "# My project\n\nUse pnpm.\n");

    await installHooks(project);
    await installHooks(project);

    const settings = await Bun.file(join(project, ".claude", "settings.local.json")).json();
    expect(settings.permissions).toEqual({ allow: ["Bash(git status)"] });
    expect(settings.hooks.Stop).toEqual([]);
    expect(settings.hooks.PreToolUse).toHaveLength(2);
    expect(settings.hooks.PreToolUse[0]).toEqual({ matcher: "Edit", hooks: [{ type: "command", command: "./lint.sh" }] });
    expect(settings.hooks.PreToolUse[1]).toEqual({
      matcher: "Read|WebFetch|Bash",
      hooks: [{ type: "command", command: hookCommand(), timeout: 10 }],
    });

    const rules = await Bun.file(join(project, "CLAUDE.md")).text();
    expect(rules.startsWith("# My project\n\nUse pnpm.\n\n<!-- sieve:start -->")).toBe(true);
    expect(rules.match(/<!-- sieve:start -->/g)).toHaveLength(1);
    expect(rules).toContain("sieve_recall");
  });

  test("creates files from scratch and refuses to touch invalid JSON", async () => {
    const fresh = mkdtempSync(join(tmpdir(), "sieve-install-"));
    await installHooks(fresh);
    expect((await Bun.file(join(fresh, "CLAUDE.md")).text()).startsWith("<!-- sieve:start -->")).toBe(true);

    const broken = mkdtempSync(join(tmpdir(), "sieve-install-"));
    await Bun.write(join(broken, ".claude", "settings.local.json"), "{ nope");
    await expect(installHooks(broken)).rejects.toThrow(/not a valid JSON/);
    expect(await Bun.file(join(broken, ".claude", "settings.local.json")).text()).toBe("{ nope");
    expect(await Bun.file(join(broken, "CLAUDE.md")).exists()).toBe(false);
  });
});
