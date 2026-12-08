import { describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { discover } from "../src/registry/capabilities";
import { forwardedEnv, runCode } from "../src/sandbox/runner";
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

  test("queries and query are both accepted, as a string or a list", () => {
    expect(toQueries({ queries: "a" })).toEqual(["a"]);
    expect(toQueries({ query: ["b", " c "] })).toEqual(["b", "c"]);
    expect(toQueries({ queries: ["a"], query: "b" })).toEqual(["a", "b"]);
    expect(toQueries({})).toEqual([]);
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
      expect((await call("sieve_search", { query: "rollback" })).content[0]!.text).toContain("runbook");
      expect((await call("sieve_search", {})).isError).toBe(true);
      expect((await call("sieve_batch", { commands: ["echo needle-in-output"], query: "needle" })).content[0]!.text).toContain("needle-in-output");
      expect((await call("sieve_stats", {})).content[0]!.text).toContain("counts tool output only");
    } finally {
      await client.close();
    }
  }, 30_000);
});
