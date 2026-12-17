import { describe, expect, test } from "bun:test";
import { legacyDbPath, projectDataDir, projectDbPath, projectId, projectIdentity } from "../src/paths";
import { closeAllProjects, openProject } from "../src/project";
import { testSocket } from "./util";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { type ClientHello, connectSocket, type DaemonReply, readFirstLine, writeLine } from "../src/daemon/common";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { byteLen, chunkMarkdown, formatMemories, htmlToMarkdown, isBlockedIp, makeSnippet, MAX_CHUNK_BYTES, RECALL_MAX_BYTES, SNIPPET_BYTES, snippetTerms } from "@agungkes/sieve-core";
import { getStats, openDb, recordSavings } from "../src/db/client";
import { forgetSources, indexContent, indexContentInPieces, search, searchMany, sourceIdOf } from "../src/db/fts";
import { memoryId, recallMemories, upsertMemory } from "../src/db/memory";
import type { SyncEvent } from "@agungkes/sieve-core";
import { createCloudAdapter } from "../src/sync/adapter";
import { createSyncWorker, formatSyncStatus } from "../src/sync/worker";
import { CAPABILITIES, searchCapabilities } from "../src/registry/capabilities";
import { guardedLookup, safeFetch } from "../src/sandbox/net-guard";
import { forwardedEnv, runCode, sanitizedEnv } from "../src/sandbox/runner";
import { sdk } from "../src/sdk/index";
import { resolveInRoot } from "../src/sdk/workspace";


// Keep every index this suite creates (daemon tests included, they inherit process.env) out of the real ~/.sieve.
process.env.SIEVE_HOME = mkdtempSync(join(tmpdir(), "sieve-home-"));

describe("chunker", () => {
  test("respects the byte cap and keeps fences whole", () => {
    const fence = "```ts\n" + "const x = 1;\n".repeat(50) + "```";
    const md = `# Intro\n${"word ".repeat(2000)}\n\n## Code\n${fence}\n\n${"tail line\n".repeat(600)}`;
    const chunks = chunkMarkdown(md);
    expect(chunks.every((c) => byteLen(c.content) <= MAX_CHUNK_BYTES)).toBe(true);
    expect(chunks.some((c) => c.content.includes(fence))).toBe(true);
    expect(chunks.find((c) => c.content.includes(fence))?.heading).toBe("Intro > Code");
  });

  test("re-wraps a single oversize fence into valid fences", () => {
    const chunks = chunkMarkdown("```py\n" + "print('hello world')\n".repeat(500) + "```");
    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks) {
      expect(c.content.startsWith("```py\n")).toBe(true);
      expect(c.content.endsWith("\n```")).toBe(true);
      expect(byteLen(c.content)).toBeLessThanOrEqual(MAX_CHUNK_BYTES);
    }
  });

  test("splits a single huge line of multibyte text", () => {
    const chunks = chunkMarkdown("\u00E9".repeat(10_000));
    expect(chunks.map((c) => c.content).join("")).toBe("\u00E9".repeat(10_000));
    expect(chunks.every((c) => byteLen(c.content) <= MAX_CHUNK_BYTES)).toBe(true);
  });
});

describe("htmlToMarkdown", () => {
  test("drops chrome, keeps structure and code indentation", async () => {
    const md = await htmlToMarkdown(
      `<!DOCTYPE html><html><head><title>x</title><style>.a{}</style></head><body><nav><a href="/x">Menu</a></nav>
       <h2>Usage &amp; setup</h2><p>Run <code>bun i</code> then   read <a href="/docs">docs</a>.</p>
       <ul><li>one</li><li>two</li></ul><pre><code>if (a) {\n  b();\n}</code></pre><script>alert(1)</script></body></html>`,
      "https://example.com/page",
    );
    expect(md).not.toContain("Menu");
    expect(md).not.toContain("alert");
    expect(md).not.toMatch(/doctype/i);
    expect(md).toContain("## Usage & setup");
    expect(md).toContain("Run `bun i` then read [docs](https://example.com/docs).");
    expect(md).toContain("- one\n- two");
    expect(md).toContain("```\nif (a) {\n  b();\n}\n```");
  });
});

describe("fts", () => {
  const db = openDb(":memory:");
  const doc = indexContent(db, "# Auth\nThe login handler validates tokens.\n\n# Paths\nSee src/db/fts.ts and parseConfig()", {
    label: "doc",
    kind: "text",
  });
  const other = indexContent(db, "Unrelated text about logging in later.", { label: "other", kind: "text" });

  test("porter stems natural language", () => {
    expect(search(db, "validating token")[0]?.sourceId).toBe(doc.sourceId);
  });

  test("trigram finds symbols and paths", () => {
    expect(search(db, "src/db/fts.ts")[0]?.heading).toBe("Paths");
    expect(search(db, "parseConf")[0]?.sourceId).toBe(doc.sourceId);
  });

  test("source filter, dedupe, FTS syntax safety", () => {
    expect(search(db, "logging", { sourceIds: [doc.sourceId] })).toHaveLength(0);
    expect(search(db, "logging", { sourceIds: [other.sourceId] })).toHaveLength(1);
    expect(indexContent(db, "Unrelated text about logging in later.", { label: "dup", kind: "text" }).reused).toBe(true);
    expect(() => search(db, 'NEAR( "unbalanced * OR')).not.toThrow();
  });

  test("searchMany leaves out chunks an earlier query already returned", () => {
    const out = searchMany(db, ["login tokens", "login handler"]);
    expect(out.match(new RegExp(doc.sourceId, "g"))).toHaveLength(1);
    expect(out).toContain('## "login handler": only hits already shown above');
  });

  test("forgetSources removes sources but keeps memories", () => {
    const junk = indexContent(db, "jira dump forgetme", { label: "jira", kind: "exec" });
    upsertMemory(db, { key: "keepme", content: "kept", tags: [], scope: "local" });
    const mem = memoryId("keepme");
    expect(forgetSources(db, [junk.sourceId, mem, "src_nope"])).toEqual({ removed: [junk.sourceId], missing: ["src_nope"], memories: [mem] });
    expect(search(db, "forgetme")).toHaveLength(0);
    expect(search(db, "keepme")).toHaveLength(1);
  });

  test("indexContentInPieces finishes a source that a killed run left pending", () => {
    const text = Array.from({ length: 300 }, (_, i) => `## part ${i}\n${"word ".repeat(200)}piecetoken${i}`).join("\n\n");
    const id = sourceIdOf(text);
    let calls = 0;
    const killAtThird = () => {
      if (++calls === 3) throw new Error("killed");
    };
    expect(() => indexContentInPieces(db, text, { label: "big", kind: "session" }, killAtThird, 10)).toThrow("killed");
    expect(db.query<{ kind: string }, [string]>("SELECT kind FROM sources WHERE id = ?").get(id)).toEqual({ kind: "pending" });
    indexContentInPieces(db, text, { label: "big", kind: "session" }, () => {}, 10);
    const row = db
      .query<{ kind: string; chunk_count: number; n: number }, [string, string]>(
        "SELECT kind, chunk_count, (SELECT count(*) FROM chunks WHERE source_id = ?) AS n FROM sources WHERE id = ?",
      )
      .get(id, id)!;
    expect(row.kind).toBe("session");
    expect(row.n).toBe(row.chunk_count);
    expect(row.n).toBeGreaterThan(20);
    expect(search(db, "piecetoken299")[0]?.sourceId).toBe(id);
  });

  test("snippets stay on the match with length-changing case and astral characters", () => {
    expect(makeSnippet("İ".repeat(300) + " needle tail", snippetTerms("needle"))).toContain("needle");
    expect(makeSnippet("İ".repeat(300) + " NEEDLE tail", snippetTerms("needle"))).toContain("NEEDLE");
    // A query holding İ: lowercasing it first would turn it into i + U+0307, which no longer matches the text.
    expect(makeSnippet("x".repeat(300) + " İstanbul tail", snippetTerms("İstanbul"))).toStartWith("...x");
    const astral = makeSnippet("𐐨".repeat(150) + " needle", snippetTerms("needle"));
    expect(astral).toStartWith("...𐐨");
    expect(astral.isWellFormed()).toBe(true);
    expect(makeSnippet("a.b (x) needle", snippetTerms("a.b (x)"))).toStartWith("a.b (x)");
  });

  test("snippets are capped", () => {
    const big = indexContent(db, "needle " + "x".repeat(5000), { label: "big", kind: "text" });
    const [hit] = search(db, "needle", { sourceIds: [big.sourceId] });
    expect(byteLen(hit!.snippet)).toBeLessThanOrEqual(SNIPPET_BYTES);
  });

  test("savings metrics accumulate", () => {
    recordSavings(db, 1000, 100);
    recordSavings(db, 500, 50);
    expect(getStats(db)).toMatchObject({ raw: 1500, sent: 150 });
  });
});

describe("net-guard", () => {
  test.each([
    ["127.0.0.1", true], ["10.1.2.3", true], ["172.31.0.1", true], ["172.32.0.1", false], ["192.168.1.1", true],
    ["169.254.169.254", true], ["0.0.0.0", true], ["8.8.8.8", false], ["::1", true], ["::", true],
    ["::ffff:127.0.0.1", true], ["::ffff:7f00:1", true], ["fe80::1", true], ["fd00::1", true],
    ["2606:4700::1111", false], ["garbage", true],
  ])("%s blocked=%p", (ip, blocked) => {
    expect(isBlockedIp(ip)).toBe(blocked);
  });

  test("refuses loopback and non-http urls before fetching", async () => {
    await expect(safeFetch("http://127.0.0.1:1/")).rejects.toThrow(/private/);
    await expect(safeFetch("http://localhost/")).rejects.toThrow(/private/);
    await expect(safeFetch("file:///etc/passwd")).rejects.toThrow(/protocol/);
  });

  test("the connect-time resolver rejects private answers", async () => {
    const result = await new Promise<string>((resolve) =>
      guardedLookup("localhost", { all: true }, (err) => resolve(err ? err.message : "allowed")),
    );
    expect(result).toMatch(/private address/);
  });
});

describe("registry", () => {
  test("every capability exists on the sdk object", () => {
    for (const cap of CAPABILITIES) {
      const value = cap.name.split(".").slice(1).reduce<unknown>((o, k) => (o as Record<string, unknown>)?.[k], sdk);
      expect(value, cap.name).toBeDefined();
    }
  });

  test("keyword search ranks by relevance", () => {
    expect(searchCapabilities("github issues")[0]?.name).toBe("sdk.apis.github.issues");
    expect(searchCapabilities("all")).toHaveLength(CAPABILITIES.length);
  });
});

describe("sandbox", () => {
  test("typescript gets sdk pre-imported and a sanitized env", async () => {
    process.env.SIEVE_TEST_SECRET = "leak";
    const r = await runCode("typescript", "console.log(typeof sdk.fs.grep, process.env.SIEVE_TEST_SECRET ?? 'none')", {
      root: process.cwd(),
      env: forwardedEnv(),
    });
    expect(r.stdout.trim()).toBe("function none");
    expect(sanitizedEnv({ PATH: "/bin", SECRET: "x", SIEVE_ENV_ALLOW: "SECRET" }, "/r").SECRET).toBe("x");
    expect(forwardedEnv({ PATH: "/bin", SECRET: "x", SIEVE_API_KEY: "k" })).toEqual({ PATH: "/bin", SIEVE_API_KEY: "k" });
  });

  test("timeout kills the whole process group", async () => {
    const started = performance.now();
    const r = await runCode("shell", "sleep 20 & sleep 20; echo never", { root: process.cwd(), env: forwardedEnv(), timeoutMs: 500 });
    expect(r.timedOut).toBe(true);
    expect(performance.now() - started).toBeLessThan(5000);
  });

  test("paths cannot escape the project root", () => {
    expect(() => resolveInRoot("../../etc/passwd")).toThrow(/escapes/);
  });
});

describe("memory", () => {
  test("upsert replaces the indexed text and stays searchable", () => {
    const db = openDb(":memory:");
    upsertMemory(db, { key: "deploy", content: "use blue-green rollout", tags: ["ops"], scope: "local" });
    upsertMemory(db, { key: "deploy", content: "use canary rollout", tags: ["ops"], scope: "local" });
    expect(recallMemories(db, "canary", 10).map((m) => m.key)).toEqual(["deploy"]);
    expect(recallMemories(db, "blue-green", 10)).toHaveLength(0);
    expect(search(db, "canary")[0]?.sourceId).toBe(memoryId("deploy"));
    expect(db.query("SELECT count(*) AS n FROM memories").get()).toEqual({ n: 1 });
  });

  test("recall without query is newest first and output is capped", () => {
    const db = openDb(":memory:");
    for (let i = 0; i < 20; i++) {
      upsertMemory(db, { key: `k${i}`, content: "x".repeat(500), tags: [], scope: "local", updated_at: i });
    }
    const recent = recallMemories(db, undefined, 10);
    expect(recent[0]?.key).toBe("k19");
    expect(byteLen(formatMemories(recent, undefined))).toBeLessThanOrEqual(RECALL_MAX_BYTES);
  });

  test("ifNewer keeps the later write", () => {
    const db = openDb(":memory:");
    upsertMemory(db, { key: "a", content: "new", tags: [], scope: "local", updated_at: 200 });
    expect(upsertMemory(db, { key: "a", content: "old", tags: [], scope: "cloud", updated_at: 100 }, { ifNewer: true })).toBeNull();
    expect(recallMemories(db, undefined, 1)[0]?.content).toBe("new");
  });
});

describe("cloud sync", () => {
  function fakeCloud(opts: { pushStatus?: number; events?: SyncEvent[] } = {}) {
    const pushed: SyncEvent[] = [];
    const pulls: string[] = [];
    let auth = "";
    const server = Bun.serve({
      port: 0,
      async fetch(req) {
        const url = new URL(req.url);
        auth = req.headers.get("authorization") ?? "";
        if (url.pathname === "/v1/sync/push") {
          if (opts.pushStatus) return new Response("nope", { status: opts.pushStatus });
          pushed.push(...((await req.json()) as { events: SyncEvent[] }).events);
          return Response.json({ ok: true });
        }
        if (url.pathname === "/v1/sync/pull") {
          pulls.push(url.searchParams.get("since") ?? "");
          return Response.json({ events: opts.events ?? [], cursor: "42" });
        }
        return new Response("not found", { status: 404 });
      },
    });
    const adapter = createCloudAdapter({ SIEVE_CLOUD_URL: server.url.href, SIEVE_API_KEY: "k", SIEVE_PROJECT_ID: "p" })!;
    return { server, adapter, pushed, pulls, auth: () => auth };
  }

  test("enqueue flushes to the cloud and clears the outbox", async () => {
    const cloud = fakeCloud();
    const db = openDb(":memory:");
    const worker = createSyncWorker(db, cloud.adapter);
    worker.enqueue("memory", { key: "a", content: "b", tags: [], updated_at: 1 });
    worker.enqueue("memory", { key: "c", content: "d", tags: [], updated_at: 2 });
    await worker.flush();
    cloud.server.stop(true);
    expect(cloud.pushed.map((e) => (e.payload as { key: string }).key)).toEqual(["a", "c"]);
    expect(cloud.auth()).toBe("Bearer k");
    expect(worker.status()).toMatchObject({ connected: true, pending: 0 });
  });

  test("unreachable or 5xx keeps events queued; 4xx parks them as failed", async () => {
    const db = openDb(":memory:");
    const offline = createSyncWorker(db, createCloudAdapter({ SIEVE_CLOUD_URL: "http://127.0.0.1:9/" }));
    offline.enqueue("memory", { key: "a", content: "b", tags: [], updated_at: 1 });
    await offline.flush();
    expect(offline.status()).toMatchObject({ connected: false, pending: 1 });
    expect(formatSyncStatus(offline.status())).toStartWith("cloud sync: Offline / Local-Only");

    const down = fakeCloud({ pushStatus: 503 });
    await createSyncWorker(db, down.adapter).flush();
    down.server.stop(true);
    expect(db.query("SELECT status FROM sync_outbox").all()).toEqual([{ status: "pending" }]);

    const rejecting = fakeCloud({ pushStatus: 400 });
    await createSyncWorker(db, rejecting.adapter).flush();
    rejecting.server.stop(true);
    expect(db.query("SELECT status FROM sync_outbox").all()).toEqual([{ status: "failed" }]);
  });

  test("local-only mode queues without network", async () => {
    const worker = createSyncWorker(openDb(":memory:"), createCloudAdapter({}));
    worker.enqueue("memory", { key: "a", content: "b", tags: [], updated_at: 1 });
    await worker.flush();
    expect(worker.status()).toMatchObject({ configured: false, pending: 1 });
    expect(formatSyncStatus(worker.status())).toContain("SIEVE_CLOUD_URL not set");
    expect(await worker.pull()).toBe(0);
  });

  test("pull applies valid events, skips invalid ones, and advances the cursor", async () => {
    const cloud = fakeCloud({
      events: [
        { id: "1", entity_type: "memory", payload: { key: "remote", content: "from laptop", updated_at: 5 }, created_at: 5 },
        { id: "2", entity_type: "memory", payload: { key: 123 }, created_at: 6 },
        {
          id: "3",
          entity_type: "chunks",
          payload: { source_id: "src_shared1", label: "team doc", chunks: [{ heading: "", content: "shared runbook" }] },
          created_at: 7,
        },
      ],
    });
    const db = openDb(":memory:");
    const worker = createSyncWorker(db, cloud.adapter);
    expect(await worker.pull(2000)).toBe(2);
    await worker.pull(2000);
    cloud.server.stop(true);
    expect(recallMemories(db, "laptop", 5)[0]).toMatchObject({ key: "remote", scope: "cloud" });
    expect(search(db, "runbook")[0]?.sourceId).toBe("src_shared1");
    expect(cloud.pulls).toEqual(["", "42"]);
  });
});

const TOOLS = ["sieve_batch", "sieve_discover", "sieve_execute", "sieve_forget", "sieve_index", "sieve_recall", "sieve_remember", "sieve_resume", "sieve_search", "sieve_stats", "sieve_upgrade"];
const ENTRY = join(import.meta.dir, "../src/index.ts");

async function mcpClient(env: Record<string, string>) {
  const client = new Client({ name: "test", version: "0" });
  await client.connect(
    new StdioClientTransport({ command: process.execPath, args: ["run", ENTRY], env: { ...(process.env as Record<string, string>), ...env }, stderr: "inherit" }),
  );
  const call = async (name: string, args: Record<string, unknown>) =>
    ((await client.callTool({ name, arguments: args })) as { content: Array<{ text: string }> }).content[0]!.text;
  return { client, call };
}

async function daemonRequest(path: string, hello: ClientHello): Promise<DaemonReply> {
  const socket = await connectSocket(path);
  writeLine(socket, hello);
  const { line } = await readFirstLine(socket);
  socket.destroy();
  return JSON.parse(line) as DaemonReply;
}

describe("mcp server", () => {
  test("in-process mode lists the tools and sieves large output", async () => {
    const { client, call } = await mcpClient({ SIEVE_NO_DAEMON: "1", SIEVE_ROOT: mkdtempSync(join(tmpdir(), "sieve-root-")) });
    try {
      expect((await client.listTools()).tools.map((t) => t.name).sort()).toEqual(TOOLS);
      const out = await call("sieve_execute", { language: "shell", code: "seq 1 5000", intent: "4999" });
      expect(out).toContain("indexed as src_");
      expect(out).toContain("4999");
      expect(byteLen(out)).toBeLessThan(4096);
    } finally {
      await client.close();
    }
  }, 20_000);

  test("sessions share one daemon, keep their own root and env, and survive a daemon restart", async () => {
    const socket = testSocket();
    const rootA = realpathSync(mkdtempSync(join(tmpdir(), "sieve-a-")));
    const rootB = realpathSync(mkdtempSync(join(tmpdir(), "sieve-b-")));
    const a = await mcpClient({ SIEVE_DAEMON_SOCKET: socket, SIEVE_ROOT: rootA });
    const b = await mcpClient({ SIEVE_DAEMON_SOCKET: socket, SIEVE_ROOT: rootB, SIEVE_ENV_ALLOW: "SIEVE_TEST_TOKEN", SIEVE_TEST_TOKEN: "only-b" });
    try {
      expect((await a.client.listTools()).tools.map((t) => t.name).sort()).toEqual(TOOLS);
      const status = await daemonRequest(socket, { type: "status" });
      expect(status).toMatchObject({ type: "status", sessions: 2 });
      expect((status as { projects: string[] }).projects.sort()).toEqual([rootA, rootB].sort());

      // A script rather than shell: `$(pwd)` under Git Bash on Windows prints /c/... instead of the real path.
      const env = 'console.log(`[${process.env.SIEVE_TEST_TOKEN ?? ""}] ${process.cwd()}`)';
      expect(await a.call("sieve_execute", { language: "typescript", code: env })).toContain(`[] ${rootA}`);
      expect(await b.call("sieve_execute", { language: "typescript", code: env })).toContain(`[only-b] ${rootB}`);

      await a.call("sieve_remember", { key: "note", content: "stored before restart" });
      expect(await daemonRequest(socket, { type: "shutdown" })).toEqual({ type: "ok" });
      await Bun.sleep(300);
      expect(await a.call("sieve_recall", { query: "restart" })).toContain("stored before restart");
      expect(await b.call("sieve_recall", {})).toBe("No memories saved yet.");
      const after = await daemonRequest(socket, { type: "status" });
      expect((after as { pid: number }).pid).not.toBe((status as { pid: number }).pid);
    } finally {
      await a.client.close();
      await b.client.close();
      await daemonRequest(socket, { type: "shutdown" }).catch(() => {});
    }
  }, 30_000);
});

/**
 * Runs `body` in a fresh Bun process, the way a daemon start would. Windows cannot delete or rename a SQLite file
 * that this test process still has open, so setup that writes and closes a database happens out of process.
 */
function inFreshProcess(body: string): string {
  const src = (f: string) => JSON.stringify(join(import.meta.dir, "../src", f));
  const script = `
    const { openDb } = await import(${src("db/client.ts")});
    const { upsertMemory, recallMemories } = await import(${src("db/memory.ts")});
    const { openProject, closeAllProjects } = await import(${src("project.ts")});
    const { projectIdentity, projectDataDir } = await import(${src("paths.ts")});
    ${body}
    process.exit(0);`;
  const proc = Bun.spawnSync([process.execPath, "-e", script], { env: { ...process.env }, stdout: "pipe", stderr: "pipe" });
  if (proc.exitCode !== 0) throw new Error(proc.stderr.toString());
  return proc.stdout.toString().trim();
}

describe("index location", () => {
  test("indexes live under SIEVE_HOME, and an old in-repo index is moved there once", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "sieve-legacy-")));
    inFreshProcess(`
      const legacy = openDb(${JSON.stringify(legacyDbPath(root))});
      upsertMemory(legacy, { key: "old/note", content: "written before the move", tags: [], scope: "local" });
      legacy.close();`);

    const project = openProject(root, forwardedEnv());
    expect(recallMemories(project.db, "move", 5)[0]?.key).toBe("old/note");
    expect(projectDbPath(root).startsWith(process.env.SIEVE_HOME!)).toBe(true);
    expect(existsSync(projectDbPath(root))).toBe(true);
    expect(existsSync(join(root, ".sieve"))).toBe(false);
    expect(readFileSync(join(projectDbPath(root), "..", "roots.txt"), "utf8").trim()).toBe(root);
  }, 30_000); // spawns fresh Bun processes, slow to start on Windows runners

  // chmod does not restrict directory writes on Windows, so the failure cannot be provoked there.
  test.skipIf(process.platform === "win32")("a failed move keeps using the old file instead of starting empty", () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "sieve-legacy-")));
    const legacy = openDb(legacyDbPath(root));
    upsertMemory(legacy, { key: "keep", content: "must survive", tags: [], scope: "local" });
    legacy.close();
    const projects = join(process.env.SIEVE_HOME!, "projects");
    mkdirSync(projects, { recursive: true });
    chmodSync(projects, 0o500);
    try {
      const project = openProject(root, forwardedEnv());
      expect(recallMemories(project.db, "survive", 5)[0]?.key).toBe("keep");
      expect(existsSync(legacyDbPath(root))).toBe(true);
    } finally {
      chmodSync(projects, 0o700);
    }
  });
});

describe("project identity", () => {
  const sh = (cwd: string, ...cmd: string[]) => {
    const p = Bun.spawnSync(cmd, { cwd, stdout: "pipe", stderr: "pipe", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } });
    if (p.exitCode !== 0) throw new Error(`${cmd.join(" ")}: ${p.stderr}`);
    return p.stdout.toString().trim();
  };
  const repo = (name: string) => {
    const dir = join(realpathSync(mkdtempSync(join(tmpdir(), "sieve-id-"))), name);
    mkdirSync(dir);
    sh(dir, "git", "init", "-q");
    // A distinct message per repo: identical empty commits made in the same second would share a hash.
    sh(dir, "git", "commit", "-q", "--allow-empty", "-m", `first commit of ${dir}`);
    return dir;
  };

  test("worktrees and subfolders of one repo share an index, keyed by repo name and first commit", () => {
    const main = repo("shop-api");
    const first = sh(main, "git", "rev-list", "--max-parents=0", "HEAD").slice(0, 8);
    const wt = join(main, "..", "wt-feature-x");
    sh(main, "git", "worktree", "add", "-q", "-b", "feature-x", wt);
    mkdirSync(join(main, "src"));
    expect(projectId(main)).toBe(`shop-api-${first}`);
    expect(projectId(realpathSync(wt))).toBe(`shop-api-${first}`);
    expect(projectId(join(main, "src"))).toBe(`shop-api-${first}`);
  });

  test("unrelated repos with the same name stay apart; non-git folders fall back to name + path hash", () => {
    const a = repo("api");
    const b = repo("api");
    expect(projectId(a)).not.toBe(projectId(b));
    const plain = realpathSync(mkdtempSync(join(tmpdir(), "plain-")));
    expect(projectId(plain)).toMatch(/^plain-[a-z0-9]+-[0-9a-f]{8}$/);
  });

  test("two worktrees open one SQLite handle", () => {
    const main = repo("shared");
    const wt = join(main, "..", "wt");
    sh(main, "git", "worktree", "add", "-q", "-b", "other", wt);
    const a = openProject(main, forwardedEnv());
    const b = openProject(wt, forwardedEnv());
    expect(a.db).toBe(b.db);
    expect(a.sync).toBe(b.sync);
    upsertMemory(a.db, { key: "from-main", content: "visible in the worktree", tags: [], scope: "local" });
    expect(recallMemories(b.db, "worktree", 5)[0]?.key).toBe("from-main");
  });

  test("a greenfield folder keeps its index through git init and the first commit", () => {
    const dir = join(realpathSync(mkdtempSync(join(tmpdir(), "sieve-green-"))), "greenfield");
    mkdirSync(dir);
    const env = forwardedEnv();
    // Each phase is a new process, like a daemon restart: an index is only renamed when nothing has it open.
    const phase = (write: boolean) =>
      JSON.parse(
        inFreshProcess(`
          const p = openProject(${JSON.stringify(dir)}, {});
          ${write ? 'upsertMemory(p.db, { key: "idea", content: "written before git existed", tags: [], scope: "local" });' : ""}
          console.log(JSON.stringify({ kind: projectIdentity(${JSON.stringify(dir)}).kind, dataDir: projectDataDir(${JSON.stringify(dir)}), keys: recallMemories(p.db, "git", 5).map((m) => m.key) }));
          closeAllProjects();`),
      ) as { kind: string; dataDir: string; keys: string[] };

    const greenfield = phase(true);
    expect(greenfield.kind).toBe("path");

    sh(dir, "git", "init", "-q");
    const afterInit = phase(false);
    expect(afterInit).toMatchObject({ kind: "gitdir", keys: ["idea"] });
    expect(existsSync(greenfield.dataDir)).toBe(false);

    sh(dir, "git", "commit", "-q", "--allow-empty", "-m", "first");
    const afterCommit = openProject(dir, env);
    expect(projectIdentity(dir)).toMatchObject({ kind: "commit", id: expect.stringMatching(/^greenfield-[0-9a-f]{8}$/) });
    expect(recallMemories(afterCommit.db, "git", 5)[0]?.key).toBe("idea");
    expect(readdirSync(join(process.env.SIEVE_HOME!, "projects")).filter((d) => d.startsWith("greenfield-"))).toEqual([projectId(dir)]);
    closeAllProjects();
  }, 30_000); // spawns fresh Bun processes, slow to start on Windows runners

  test("an index keyed by a commit is never inherited by a different repo at the same path", () => {
    const dir = repo("reused-path");
    const env = forwardedEnv();
    upsertMemory(openProject(dir, env).db, { key: "old-repo", content: "belongs to the first repo", tags: [], scope: "local" });
    closeAllProjects();
    rmSync(join(dir, ".git"), { recursive: true, force: true });
    sh(dir, "git", "init", "-q");
    sh(dir, "git", "commit", "-q", "--allow-empty", "-m", "an unrelated project");
    expect(recallMemories(openProject(dir, env).db, "first repo", 5)).toEqual([]);
    closeAllProjects();
  });
});

