import { describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { byteLen } from "@agungkes/sieve-core";
import { existsSync, mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "../src/db/client";
import { search } from "../src/db/fts";
import { projectDbPath, sieveHome } from "../src/paths";
import { currentIndexPath } from "../src/project";
import { INLINE_INDEX_BYTES } from "../src/session/deferred";
import { eventFromHook, type HookPayload, pruneEvents, recordEvent } from "../src/session/events";
import { redact } from "../src/session/redact";
import { latestSession, summarizeSession, SUMMARY_BYTES } from "../src/session/summary";
import { applySessionHooks } from "../src/setup/setup";
import { SESSION_HOOK_PATH, sessionHookCommand } from "../src/setup/targets";

process.env.SIEVE_HOME ??= mkdtempSync(join(tmpdir(), "sieve-home-"));
const tempDir = () => realpathSync(mkdtempSync(join(tmpdir(), "sieve-session-")));
const big = (n: number) => "line of output\n".repeat(Math.ceil(n / 15));

describe("redact", () => {
  test("masks common credential shapes and leaves ordinary text alone", () => {
    const text = [
      "curl -H 'Authorization: Bearer abcdef123456789xyz' https://api.example.com",
      "export GITHUB_TOKEN=ghp_0123456789abcdefghijABCDEFGHIJ012345",
      "OPENAI=sk-proj-abcdefghijklmnopqrstuvwxyz0123",
      "postgres://admin:hunter2@db.internal:5432/app",
      "password: hunter2",
      "AWS AKIAIOSFODNN7EXAMPLE",
      "git status && bun test",
    ].join("\n");
    const out = redact(text);
    for (const leak of ["abcdef123456789xyz", "ghp_0123", "sk-proj-abc", "hunter2", "AKIAIOSFODNN7EXAMPLE"]) expect(out).not.toContain(leak);
    expect(out).toContain("Bearer [redacted]");
    expect(out).toContain("postgres://[redacted]@db.internal");
    expect(out).toContain("git status && bun test");
  });

  test("masks email addresses but not git remotes or package versions", () => {
    const out = redact("git commit --author 'Dev <dev.ops+ci@mail.example.co.id>'\ngit@github.com:org/repo.git\nbun add @scope/pkg@1.2.3 zod@4.0.0");
    expect(out).toContain("Dev <[email]>");
    expect(out).toContain("git@github.com:org/repo.git");
    expect(out).toContain("@scope/pkg@1.2.3 zod@4.0.0");
  });
});

describe("events from hooks", () => {
  const db = openDb(":memory:");
  const base: HookPayload = { session_id: "s1", cwd: "/p" };
  const map = (p: HookPayload) => eventFromHook({ ...base, ...p }, "/p");

  test("records prompts, commands, edits (path only), failures and decisions", () => {
    expect(map({ hook_event_name: "UserPromptSubmit", prompt: "fix the login bug" })).toMatchObject({ kind: "prompt", body: "fix the login bug" });
    expect(map({ hook_event_name: "PostToolUse", tool_name: "Bash", tool_input: { command: "bun   test" }, tool_response: { stdout: "4 pass", stderr: "" } })).toMatchObject({
      kind: "cmd",
      key: "bun test",
      body: "4 pass",
      exitCode: 0,
    });
    expect(map({ hook_event_name: "PostToolUse", tool_name: "Edit", tool_input: { file_path: "/p/src/a.ts", old_string: "x", new_string: "y" } })).toEqual({
      sessionId: "s1",
      root: "/p",
      agent: "claude-code",
      kind: "edit",
      tool: "Edit",
      key: "/p/src/a.ts",
      path: "/p/src/a.ts",
    });
    expect(map({ hook_event_name: "PostToolUseFailure", tool_name: "Bash", tool_input: { command: "bun test" }, error: "Exit code 1\n1 fail" })).toMatchObject({
      kind: "toolerr",
      key: "Bash:bun test",
      ok: false,
      exitCode: 1,
    });
    expect(map({ hook_event_name: "PostToolUse", tool_name: "AskUserQuestion", tool_input: { questions: [{ question: "Which DB?" }] }, tool_response: "D1" })).toMatchObject({
      kind: "decision",
      key: "Which DB?",
    });
  });

  test("small reads and sieve's own tools are skipped; large outputs are indexed; .env is never stored", () => {
    expect(map({ hook_event_name: "PostToolUse", tool_name: "Read", tool_input: { file_path: "/p/a.ts" }, tool_response: "short" })).toBeNull();
    expect(map({ hook_event_name: "PostToolUse", tool_name: "mcp__sieve__sieve_execute", tool_input: {}, tool_response: big(9000) })).toBeNull();
    expect(map({ hook_event_name: "PostToolUse", tool_name: "Read", tool_input: { file_path: "/p/.env" }, tool_response: big(9000) })).toBeNull();
    const indexed = map({ hook_event_name: "PostToolUse", tool_name: "Read", tool_input: { file_path: "/p/big.log" }, tool_response: big(9000) });
    expect(indexed).toMatchObject({ kind: "index", key: "Read: /p/big.log" });
    expect(indexed!.sourceId).toStartWith("src_");
    const bash = map({ hook_event_name: "PostToolUse", tool_name: "Bash", tool_input: { command: "cat log" }, tool_response: big(9000) });
    expect(byteLen(bash!.body!)).toBeLessThanOrEqual(4096);
    expect(bash!.sourceId).toStartWith("src_");
  });

  test("secrets in commands and outputs are redacted before storage", () => {
    const e = map({ hook_event_name: "PostToolUse", tool_name: "Bash", tool_input: { command: "API_KEY=supersecret123 ./deploy" }, tool_response: "token ghp_0123456789abcdefghijABCDEFGHIJ012345" });
    expect(JSON.stringify(e)).not.toContain("supersecret123");
    expect(JSON.stringify(e)).not.toContain("ghp_0123");
  });
});

describe("summary", () => {
  test("open errors drop once the same command succeeds; edits are counted; the budget holds", () => {
    const db = openDb(":memory:");
    const add = (e: Partial<Parameters<typeof recordEvent>[1]>) => recordEvent(db, { sessionId: "s1", root: "/p", agent: "claude-code", kind: "prompt", ...e });
    add({ kind: "prompt", body: "make the tests pass" });
    add({ kind: "toolerr", tool: "Bash", key: "Bash:bun test", ok: false, body: "Exit code 1\n2 fail" });
    add({ kind: "toolerr", tool: "Bash", key: "Bash:bun run lint", ok: false, body: "lint error in a.ts" });
    add({ kind: "edit", tool: "Edit", key: "/p/a.ts", path: "/p/a.ts" });
    add({ kind: "edit", tool: "Edit", key: "/p/a.ts", path: "/p/a.ts" });
    add({ kind: "cmd", tool: "Bash", key: "bun test", body: "4 pass" });
    add({ kind: "memory", tool: "sieve_remember", key: "testing/flaky-timeouts" });
    add({ kind: "prompt", body: "now fix lint" });
    const s = summarizeSession(db, "s1")!;
    expect(s).toContain("now: now fix lint");
    expect(s).toContain("bun run lint");
    expect(s).not.toContain("Bash: bun test");
    expect(s).toContain("/p/a.ts x2");
    expect(s).toContain("testing/flaky-timeouts");
    expect(s).toContain("- make the tests pass");

    for (let i = 0; i < 300; i++) add({ kind: "prompt", body: `request number ${i} with some extra words to take space` });
    const capped = summarizeSession(db, "s1")!;
    expect(byteLen(capped)).toBeLessThanOrEqual(SUMMARY_BYTES);
    expect(capped).toContain("not shown:");
  });

  test("latestSession skips the caller's session; pruning drops old events", () => {
    const db = openDb(":memory:");
    recordEvent(db, { sessionId: "old", root: "/p", agent: "claude-code", kind: "prompt", body: "a" });
    recordEvent(db, { sessionId: "new", root: "/p", agent: "claude-code", kind: "prompt", body: "b" });
    recordEvent(db, { sessionId: "elsewhere", root: "/q", agent: "claude-code", kind: "prompt", body: "c" });
    expect(latestSession(db, "/p")).toBe("new");
    expect(latestSession(db, "/p", "new")).toBe("old");
    db.run("UPDATE session_events SET created_at = 0 WHERE session_id = 'old'");
    pruneEvents(db, 30);
    expect(latestSession(db, "/p", "new")).toBeNull();
  });
});

describe("hook process and server", () => {
  const runHook = (payload: object) => {
    const p = Bun.spawnSync([process.execPath, "run", SESSION_HOOK_PATH], { stdin: new TextEncoder().encode(JSON.stringify(payload)), stdout: "pipe", stderr: "pipe", env: { ...process.env } });
    expect(p.exitCode).toBe(0);
    return p.stdout.toString().trim();
  };

  test("a new session gets the previous session's digest; a compaction gets the current one", () => {
    const cwd = tempDir();
    runHook({ hook_event_name: "SessionStart", session_id: "first", cwd, source: "startup" });
    runHook({ hook_event_name: "UserPromptSubmit", session_id: "first", cwd, prompt: "add rate limiting to the API" });
    runHook({ hook_event_name: "PostToolUseFailure", session_id: "first", cwd, tool_name: "Bash", tool_input: { command: "bun test" }, error: "Exit code 1" });
    const next = JSON.parse(runHook({ hook_event_name: "SessionStart", session_id: "second", cwd, source: "startup" }));
    expect(next.hookSpecificOutput.hookEventName).toBe("SessionStart");
    expect(next.hookSpecificOutput.additionalContext).toContain("previous session");
    expect(next.hookSpecificOutput.additionalContext).toContain("add rate limiting to the API");
    expect(next.hookSpecificOutput.additionalContext).toContain("bun test");

    runHook({ hook_event_name: "UserPromptSubmit", session_id: "second", cwd, prompt: "write the docs" });
    const compacted = JSON.parse(runHook({ hook_event_name: "SessionStart", session_id: "second", cwd, source: "compact" }));
    expect(compacted.hookSpecificOutput.additionalContext).toContain("now: write the docs");
    expect(runHook({ hook_event_name: "SessionStart", session_id: "x", cwd: "/definitely/missing" })).toBe("");
    expect(runHook({ hook_event_name: "PostToolUse" })).toBe("");
  }, 30_000);

  test("output over 1 MB: the event is recorded at once and a detached process indexes the output", async () => {
    const cwd = tempDir();
    runHook({ hook_event_name: "UserPromptSubmit", session_id: "big", cwd, prompt: "run the build" });
    const stdout = `zebraquux start\n${big(INLINE_INDEX_BYTES + 100_000)}zebraquux end\n`;
    runHook({ hook_event_name: "PostToolUse", session_id: "big", cwd, tool_name: "Bash", tool_input: { command: "cat build.log" }, tool_response: { stdout, stderr: "" } });
    const db = openDb(currentIndexPath(cwd)!);
    try {
      const id = db.query<{ source_id: string }, []>("SELECT source_id FROM session_events WHERE kind = 'cmd'").get()!.source_id;
      expect(id).toStartWith("src_");
      let kind: string | undefined;
      for (let i = 0; i < 150 && kind !== "session"; i++) {
        await Bun.sleep(100);
        kind = db.query<{ kind: string }, [string]>("SELECT kind FROM sources WHERE id = ?").get(id)?.kind;
      }
      expect(kind).toBe("session");
      expect(search(db, "zebraquux end")[0]?.sourceId).toBe(id);
      await Bun.sleep(200); // the job file is removed right after the last piece
      expect(existsSync(join(sieveHome(), "pending", `${id}.json`))).toBe(false);
    } finally {
      db.close();
    }
  }, 30_000);

  test("sieve tool calls join the Claude session via _meta, and sieve_resume summarizes the previous session", async () => {
    const cwd = tempDir();
    runHook({ hook_event_name: "UserPromptSubmit", session_id: "claude-1", cwd, prompt: "investigate the slow query" });
    const client = new Client({ name: "t", version: "0" });
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: ["run", join(import.meta.dir, "../src/index.ts")],
        env: { ...(process.env as Record<string, string>), SIEVE_NO_DAEMON: "1", SIEVE_ROOT: cwd },
      }),
    );
    try {
      await client.callTool({ name: "sieve_remember", arguments: { key: "db/slow-query", content: "missing index on orders.user_id" }, _meta: { "claudecode/sessionId": "claude-1" } });
      const db = openDb(projectDbPath(cwd));
      const rows = db.query<{ session_id: string; kind: string; key: string }, []>("SELECT session_id, kind, key FROM session_events ORDER BY seq").all();
      expect(rows).toEqual([
        { session_id: "claude-1", kind: "prompt", key: "" },
        { session_id: "claude-1", kind: "memory", key: "db/slow-query" },
      ]);
      const resume = ((await client.callTool({ name: "sieve_resume", arguments: {}, _meta: { "claudecode/sessionId": "claude-2" } })) as { content: Array<{ text: string }> }).content[0]!.text;
      expect(resume).toContain("investigate the slow query");
      expect(resume).toContain("db/slow-query");
      const one = ((await client.callTool({ name: "sieve_resume", arguments: { seq: 1 } })) as { content: Array<{ text: string }> }).content[0]!.text;
      expect(one).toContain("investigate the slow query");
      const byPrefix = ((await client.callTool({ name: "sieve_resume", arguments: { session: "claude-1" } })) as { content: Array<{ text: string }> }).content[0]!.text;
      expect(byPrefix).toContain("investigate the slow query");
    } finally {
      await client.close();
    }
  }, 30_000);
});

describe("setup", () => {
  test("session hooks merge into settings on all four events, idempotently", async () => {
    const dir = tempDir();
    const file = join(dir, "settings.json");
    await Bun.write(file, JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: "command", command: "other" }] }] } }));
    await applySessionHooks(file);
    await applySessionHooks(file);
    const settings = await Bun.file(file).json();
    for (const event of ["PostToolUse", "PostToolUseFailure", "UserPromptSubmit", "SessionStart"]) {
      const commands = settings.hooks[event].flatMap((g: { hooks: Array<{ command: string }> }) => g.hooks.map((h) => h.command));
      expect(commands.filter((c: string) => c === sessionHookCommand())).toHaveLength(1);
    }
    expect(settings.hooks.SessionStart[0].hooks[0].command).toBe("other");
  });
});

describe("history-based steering", () => {
  test("declines a command that printed a lot last time, once per session", async () => {
    const { handle } = await import("../hooks/session");
    const { decide } = await import("../hooks/pre-tool-use");
    const cwd = tempDir();
    const bash = (session: string, command: string) => decide({ session_id: session, cwd, tool_name: "Bash", tool_input: { command } });

    expect(bash("s1", "bun test")).toBeNull();
    handle({ hook_event_name: "PostToolUse", session_id: "s1", cwd, tool_name: "Bash", tool_input: { command: "bun  test" }, tool_response: { stdout: big(40_000) } });
    handle({ hook_event_name: "PostToolUse", session_id: "s1", cwd, tool_name: "Bash", tool_input: { command: "git status" }, tool_response: { stdout: big(6000) } });

    const reason = bash("s2", "bun test");
    expect(reason).toContain("sieve: not run.");
    expect(reason).toContain('sieve_execute({ language: "shell", code: "bun test"');
    expect(bash("s2", "bun test")).toBeNull();
    expect(bash("s3", "bun test # sieve-allow")).toBeNull();
    expect(bash("s3", "git status")).toBeNull();

    // A later small run of the same command stops the steering.
    handle({ hook_event_name: "PostToolUse", session_id: "s3", cwd, tool_name: "Bash", tool_input: { command: "bun test" }, tool_response: { stdout: "3 pass" } });
    expect(bash("s4", "bun test")).toBeNull();
  });

  test("never creates an index for a folder sieve has not seen", async () => {
    const { decide } = await import("../hooks/pre-tool-use");
    const cwd = tempDir();
    expect(decide({ session_id: "s1", cwd, tool_name: "Bash", tool_input: { command: "ls" } })).toBeNull();
    expect(Bun.file(projectDbPath(cwd)).size).toBe(0);
  });
});
