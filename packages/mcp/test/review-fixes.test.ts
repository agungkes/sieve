import { describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { discover } from "../src/registry/capabilities";
import { forwardedEnv, pythonCommand, runCode } from "../src/sandbox/runner";
import { isSecretFile } from "../src/sdk/workspace";
import { executionLabel, toQueries } from "../src/server";

process.env.SIEVE_HOME ??= mkdtempSync(join(tmpdir(), "sieve-home-"));

const tempDir = () => realpathSync(mkdtempSync(join(tmpdir(), "sieve-fix-")));
const script = async (root: string, code: string) => {
  const r = await runCode("typescript", code, { root, env: forwardedEnv() });
  if (r.exitCode !== 0) throw new Error(r.stderr);
  return JSON.parse(r.stdout);
};

describe("sdk outside and inside git", () => {
  test("git helpers return empty results instead of throwing in a non-repo folder", async () => {
    const out = await script(tempDir(), "console.log(JSON.stringify({ s: await sdk.git.status(), l: await sdk.git.log(), d: await sdk.git.diff() }))");
    expect(out).toEqual({ s: { isRepo: false, branch: "", files: [] }, l: [], d: "" });
  });

  test("fs.list never returns .env files, with or without git", async () => {
    const plain = tempDir();
    for (const f of ["a.ts", ".env", ".env.local", "env.ts"]) writeFileSync(join(plain, f), "x");
    expect(await script(plain, "console.log(JSON.stringify(await sdk.fs.list()))")).toEqual(["a.ts", "env.ts"]);

    const repo = tempDir();
    Bun.spawnSync(["git", "init", "-q", repo]);
    for (const f of ["b.ts", ".env"]) writeFileSync(join(repo, f), "x");
    expect(await script(repo, "console.log(JSON.stringify(await sdk.fs.list()))")).toEqual(["b.ts"]);
    expect(await script(repo, "console.log(JSON.stringify((await sdk.git.status()).isRepo))")).toBe(true);
  });

  test("isSecretFile matches .env variants only", () => {
    expect([".env", ".env.local", "config/.env.production", "a\\.env"].every(isSecretFile)).toBe(true);
    expect(["env.ts", ".envrc", "src/environment.ts", "docs/.env.md.txt/x"].some(isSecretFile)).toBe(false);
  });
});

describe("tool ergonomics", () => {
  test("execution labels prefer intent, then a leading comment, then the first real line", () => {
    expect(executionLabel("typescript", "const a = 1", "count TODOs")).toBe("typescript: count TODOs");
    expect(executionLabel("typescript", "// count TODOs per file\nconst x = 1")).toBe("typescript: count TODOs per file");
    expect(executionLabel("shell", "#!/bin/sh\n# list big files\ndu -sh *")).toBe("shell: list big files");
    expect(executionLabel("shell", "bun test")).toBe("$ bun test");
    expect(executionLabel("typescript", 'import x from "y";\n\nconst files = await sdk.fs.list();\nconsole.log(files.length);')).toBe(
      "typescript (3 lines): const files = await sdk.fs.list();",
    );
  });

  test("queries accepts a string or a list", () => {
    expect(toQueries("a")).toEqual(["a"]);
    expect(toQueries(["b", " c ", ""])).toEqual(["b", "c"]);
    expect(toQueries(undefined)).toEqual([]);
  });

  test("discover 'all' is a compact list; a keyword returns signatures", () => {
    const all = discover("all");
    expect(all).toContain("sdk.fs.grep");
    expect(all).not.toContain("Promise<");
    expect(all.length).toBeLessThan(2000);
    expect(discover("grep")).toContain("Promise<Array<");
  });
});

describe("tools end to end", () => {
  test("search and batch take query as an alias; .env files are not indexed", async () => {
    const root = tempDir();
    writeFileSync(join(root, ".env"), "API_TOKEN=supersecret");
    const client = new Client({ name: "t", version: "0" });
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: ["run", join(import.meta.dir, "../src/index.ts")],
        env: { ...(process.env as Record<string, string>), SIEVE_NO_DAEMON: "1", SIEVE_ROOT: root },
      }),
    );
    const call = async (name: string, args: Record<string, unknown>) =>
      (await client.callTool({ name, arguments: args })) as { content: Array<{ text: string }>; isError?: boolean };
    try {
      const refused = await call("sieve_index", { path: ".env" });
      expect(refused.isError).toBe(true);
      expect(refused.content[0]!.text).toContain("does not index");

      await call("sieve_index", { text: "# Deploy\nRoll back with wrangler rollback", label: "runbook" });
      expect((await call("sieve_search", { queries: "rollback" })).content[0]!.text).toContain("runbook");
      expect((await call("sieve_search", {})).isError).toBe(true);
      const old = await call("sieve_search", { query: "rollback" });
      expect(old.isError).toBe(true);
      expect(old.content[0]!.text).toContain("queries");
      const { tools } = await client.listTools();
      expect(tools.length).toBe(10);
      expect(JSON.stringify(tools)).not.toContain("$schema");
      expect((await call("sieve_batch", { commands: ["echo needle-in-output"], queries: "needle" })).content[0]!.text).toContain("needle-in-output");
      expect((await call("sieve_stats", {})).content[0]!.text).toContain("counts what sieve can see");
    } finally {
      await client.close();
    }
  }, 30_000);
});

describe("python in sieve_execute", () => {
  const hasPython = pythonCommand() !== null;

  test.skipIf(!hasPython)("runs the user's python3 isolated, in the project root, with the sanitized env", async () => {
    const root = tempDir();
    process.env.SIEVE_TEST_SECRET = "leak";
    const code = [
      "# sum and environment check",
      "import json, os, sys",
      "print(json.dumps({'sum': sum(range(10)), 'cwd': os.getcwd(), 'secret': os.environ.get('SIEVE_TEST_SECRET'), 'isolated': sys.flags.isolated, 'utf8': 'ü'}))",
    ].join("\n");
    const r = await runCode("python", code, { root, env: forwardedEnv() });
    expect(r.exitCode).toBe(0);
    const out = JSON.parse(r.stdout);
    expect(out).toMatchObject({ sum: 45, secret: null, isolated: 1, utf8: "ü" });
    expect(realpathSync(out.cwd)).toBe(root);
  });

  test.skipIf(!hasPython)("timeouts and errors behave like the other languages", async () => {
    const root = tempDir();
    const started = performance.now();
    const slow = await runCode("python", "import time\ntime.sleep(20)", { root, env: forwardedEnv(), timeoutMs: 500 });
    expect(slow.timedOut).toBe(true);
    expect(performance.now() - started).toBeLessThan(10_000);
    const broken = await runCode("python", "raise SystemExit('boom')", { root, env: forwardedEnv() });
    expect(broken.exitCode).toBe(1);
    expect(broken.stderr).toContain("boom");
  }, 20_000);

  test("a missing interpreter is a clear error, and the label uses the python comment", async () => {
    await expect(runCode("python", "print(1)", { root: tempDir(), env: { PATH: "" } })).rejects.toThrow(/No Python 3 found/);
    expect(pythonCommand({ PATH: "" })).toBeNull();
    expect(executionLabel("python", "import json\nfrom pathlib import Path\nrows = load()")).toBe("python (3 lines): rows = load()");
    expect(executionLabel("python", "#!/usr/bin/env python3\n# parse the access log\nprint(1)")).toBe("python: parse the access log");
  });
});

describe("code mode measurement", () => {
  test("bytes read through sdk are reported; plain scripts report none", async () => {
    const root = tempDir();
    writeFileSync(join(root, "big.txt"), "x".repeat(50_000));
    const viaSdk = await runCode("typescript", 'const t = await sdk.fs.read("big.txt"); console.log(t.length)', { root, env: forwardedEnv() });
    expect(viaSdk.stdout.trim()).toBe("50000");
    expect(viaSdk.sdkBytes).toBe(50_000);
    const plain = await runCode("typescript", "console.log(1 + 1)", { root, env: forwardedEnv() });
    expect(plain.sdkBytes).toBe(0);
    const grep = await runCode("typescript", 'console.log((await sdk.fs.grep("x{3}", { maxResults: 1 })).length)', { root, env: forwardedEnv() });
    expect(grep.sdkBytes).toBeGreaterThan(0);
    expect(grep.sdkBytes).toBeLessThan(400);
  });

  test("sieve_stats adds code mode to the total kept out of context", async () => {
    const root = tempDir();
    writeFileSync(join(root, "data.json"), JSON.stringify(Array.from({ length: 2000 }, (_, i) => ({ id: i, open: i % 3 === 0 }))));
    const client = new Client({ name: "t", version: "0" });
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: ["run", join(import.meta.dir, "../src/index.ts")],
        env: { ...(process.env as Record<string, string>), SIEVE_NO_DAEMON: "1", SIEVE_ROOT: root },
      }),
    );
    const call = async (name: string, args: Record<string, unknown>) =>
      ((await client.callTool({ name, arguments: args })) as { content: Array<{ text: string }> }).content[0]!.text;
    try {
      const out = await call("sieve_execute", {
        language: "typescript",
        code: 'const rows = JSON.parse(await sdk.fs.read("data.json")); console.log(rows.filter((r) => r.open).length)',
      });
      expect(out).toContain("667");
      const stats = await call("sieve_stats", {});
      const bytes = (label: string) => Number(new RegExp(`${label}\\s+([\\d,]+) bytes`).exec(stats)![1]!.replaceAll(",", ""));
      expect(bytes("read by sdk")).toBeGreaterThan(40_000);
      expect(bytes("printed")).toBeLessThan(100);
      expect(bytes("total")).toBeGreaterThan(40_000);
      expect(stats).toMatch(/\d+\.\d% of what would have reached the context/);
    } finally {
      await client.close();
    }
  }, 30_000);
});

