import { describe, expect, test } from "bun:test";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import app from "@worker/index";
import { createTestEnv } from "./d1";
import { addKey } from "./helpers";

const URL_ = new URL("https://sync.test/mcp");

async function connect(env: ReturnType<typeof createTestEnv>, key: string) {
  const transport = new StreamableHTTPClientTransport(URL_, {
    fetch: async (url, init) => app.fetch(new Request(url, init), env),
    requestInit: { headers: { authorization: `Bearer ${key}` } },
  });
  const client = new Client({ name: "test", version: "0" });
  await client.connect(transport);
  return client;
}

const call = async (client: Client, name: string, args: Record<string, unknown> = {}) => {
  const res = (await client.callTool({ name, arguments: args })) as { content: Array<{ text: string }>; isError?: boolean };
  return { text: res.content[0]!.text, isError: !!res.isError };
};

describe("remote MCP", () => {
  test("lists exactly the five cloud tools", async () => {
    const env = createTestEnv();
    const client = await connect(env, await addKey(env, "p"));
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(["sieve_index", "sieve_recall", "sieve_remember", "sieve_search", "sieve_stats"]);
    expect(JSON.stringify(tools)).not.toContain("$schema");
    const props = (name: string) => tools.find((t) => t.name === name)!.inputSchema.properties as Record<string, any>;
    expect(props("sieve_remember").key.description).toContain("Stable identifier");
    expect(props("sieve_search").limit).toMatchObject({ description: "Hits per query", default: 5, minimum: 1, maximum: 50 });
  });

  test("invalid arguments come back as isError tool results", async () => {
    const env = createTestEnv();
    const client = await connect(env, await addKey(env, "p"));
    expect((await call(client, "sieve_search", { queries: ["x"], limit: 0 })).isError).toBe(true);
    expect((await call(client, "sieve_search", { queries: [] })).isError).toBe(true);
    expect((await call(client, "sieve_index", { url: "not a url" })).isError).toBe(true);
    expect((await call(client, "sieve_remember", { key: "", content: "x" })).isError).toBe(true);
  });

  test("remember then recall, and the memory lands in the sync log for local daemons", async () => {
    const env = createTestEnv();
    const key = await addKey(env, "p");
    const client = await connect(env, key);
    expect((await call(client, "sieve_remember", { key: "deploy/steps", content: "run wrangler deploy after vite build", tags: ["ops"] })).text).toContain(
      'Remembered "deploy/steps"',
    );
    const recalled = await call(client, "sieve_recall", { query: "wrangler" });
    expect(recalled.text).toContain("deploy/steps [ops]");
    expect(recalled.text).toContain("run wrangler deploy");
    expect((await call(client, "sieve_recall")).text).toContain("deploy/steps");

    const pulled = await app.fetch(new Request("https://sync.test/v1/sync/pull", { headers: { authorization: `Bearer ${key}` } }), env);
    const { events } = (await pulled.json()) as { events: Array<{ entity_type: string; payload: { key: string } }> };
    expect(events.map((e) => [e.entity_type, e.payload.key])).toEqual([["memory", "deploy/steps"]]);
  });

  test("index text then search it, scoped by source_id, alongside memories", async () => {
    const env = createTestEnv();
    const client = await connect(env, await addKey(env, "p"));
    const doc = "# Runbook\n\n## Rollback\n\nUse `wrangler rollback` to restore the previous deployment.\n";
    const indexed = await call(client, "sieve_index", { text: doc, label: "runbook" });
    expect(indexed.text).toMatch(/^Indexed as src_[0-9a-f]{12}: 2 chunks, 84 bytes\.$/);
    const sourceId = /src_[0-9a-f]{12}/.exec(indexed.text)![0];
    expect((await call(client, "sieve_index", { text: doc })).text).toContain("already indexed");

    await call(client, "sieve_remember", { key: "rollback-note", content: "rollback needs the deployment id" });
    const both = (await call(client, "sieve_search", { queries: ["rollback"] })).text;
    expect(both).toContain(`${sourceId} | runbook | Runbook > Rollback`);
    expect(both).toContain("memory | rollback-note");
    const scoped = (await call(client, "sieve_search", { queries: ["rollback", "wrangler rollback"], source_id: sourceId })).text;
    expect(scoped).not.toContain("rollback-note");
    expect(scoped).toContain('## "wrangler rollback"');
    expect((await call(client, "sieve_search", { queries: ["zzzz-nothing"] })).text).toBe('## "zzzz-nothing": no matches');
    expect((await call(client, "sieve_search", { queries: "rollback" })).text).toBe(both);
    expect((await call(client, "sieve_search", { queries: "rollback" })).text).toBe(both);
    expect((await call(client, "sieve_search", { queries: Array.from({ length: 11 }, (_, i) => `q${i}`) })).isError).toBe(true);
  });

  test("index needs exactly one of url or text, and refuses payloads over the event limit", async () => {
    const env = createTestEnv();
    const client = await connect(env, await addKey(env, "p"));
    expect((await call(client, "sieve_index", {})).isError).toBe(true);
    expect((await call(client, "sieve_index", { text: "a", url: "https://example.com" })).isError).toBe(true);
    const big = await call(client, "sieve_index", { text: `${"word ".repeat(400_000)}` });
    expect(big.isError).toBe(true);
    expect(big.text).toContain("Too large to share");
  });

  test("stats report counts and the remote connection line", async () => {
    const env = createTestEnv();
    const client = await connect(env, await addKey(env, "p"));
    await call(client, "sieve_remember", { key: "k", content: "v" });
    await call(client, "sieve_index", { text: "# A\n\nbody" });
    const stats = (await call(client, "sieve_stats")).text;
    expect(stats).toContain("memories: 1");
    expect(stats).toContain("shared: 1 sources, 1 chunks");
    expect(stats).toContain("events: 2");
    expect(stats).toContain("cloud sync: Connected (remote MCP), project p");
  });

  test("tools only see the key's project", async () => {
    const env = createTestEnv();
    const a = await connect(env, await addKey(env, "a"));
    const b = await connect(env, await addKey(env, "b"));
    await call(a, "sieve_remember", { key: "secret", content: "only for a" });
    await call(a, "sieve_index", { text: "# Secret doc\n\nonly for a" });
    expect((await call(b, "sieve_recall", { query: "secret" })).text).toBe('No memories match "secret".');
    expect((await call(b, "sieve_search", { queries: ["secret"] })).text).toContain("no matches");
  });

  test("2025-era clients are served statelessly with plain JSON-RPC posts", async () => {
    const env = createTestEnv();
    const key = await addKey(env, "p");
    const rpc = async (body: unknown) => {
      const res = await app.fetch(
        new Request(URL_, {
          method: "POST",
          headers: {
            authorization: `Bearer ${key}`,
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            "mcp-protocol-version": "2025-06-18",
          },
          body: JSON.stringify(body),
        }),
        env,
      );
      // The SDK's stateless 2025 leg answers with a single SSE event; 2025 clients accept JSON or SSE.
      const raw = await res.text();
      const data = res.headers.get("content-type")?.includes("text/event-stream")
        ? raw.split("\n").find((line) => line.startsWith("data: "))!.slice(6)
        : raw;
      return JSON.parse(data) as any;
    };
    const init = await rpc({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "legacy", version: "0" } },
    });
    expect(init.result.serverInfo.name).toBe("sieve");
    const list = await rpc({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
    expect(list.result.tools).toHaveLength(5);
    const stats = await rpc({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "sieve_stats", arguments: {} } });
    expect(stats.result.content[0].text).toContain("cloud sync: Connected (remote MCP), project p");
  });

  test("401 without credentials (OAuth challenge, see oauth.test.ts) or with an unknown key, 405 for GET and DELETE", async () => {
    const env = createTestEnv();
    const post = (headers: Record<string, string>) =>
      app.fetch(new Request(URL_, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: "{}" }), env);
    const anonymous = await post({});
    expect(anonymous.status).toBe(401);
    expect(anonymous.headers.get("www-authenticate")).toContain("resource_metadata=");
    const unknown = await post({ authorization: "Bearer sk_sieve_unknown" });
    expect(unknown.status).toBe(401);
    expect(await unknown.json()).toEqual({ error: "missing, unknown or revoked API key" });
    expect((await app.fetch(new Request(URL_), env)).status).toBe(405);
    expect((await app.fetch(new Request(URL_, { method: "DELETE" }), env)).status).toBe(405);
  });
});

describe("DNS rebinding guard on /mcp", () => {
  const init = { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } } };
  const post = (env: ReturnType<typeof createTestEnv>, url: string, headers: Record<string, string>) =>
    app.fetch(
      new Request(url, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers },
        body: JSON.stringify(init),
      }),
      env,
    );

  test("foreign Host is refused before the key is even checked", async () => {
    const env = createTestEnv();
    const res = await post(env, "https://sync.test/mcp", { host: "attacker.example" });
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: { message: string } }).error.message).toContain("Invalid Host");
  });

  test("foreign Origin is refused even with a valid key; own or missing Origin passes", async () => {
    const env = createTestEnv();
    const key = await addKey(env, "p");
    const auth = { authorization: `Bearer ${key}` };
    expect((await post(env, "https://sync.test/mcp", { ...auth, origin: "https://attacker.example" })).status).toBe(403);
    expect((await post(env, "https://sync.test/mcp", { ...auth, origin: "https://sync.test" })).status).toBe(200);
    expect((await post(env, "https://sync.test/mcp", auth)).status).toBe(200);
  });

  test("TRUSTED_ORIGINS hosts and localhost in local dev are allowed", async () => {
    const custom = createTestEnv({ TRUSTED_ORIGINS: "https://sieve.example.com" });
    const key = await addKey(custom, "p");
    expect((await post(custom, "https://sieve.example.com/mcp", { authorization: `Bearer ${key}` })).status).toBe(200);

    // The addKey helper signs up with Origin https://sync.test, so trust it alongside the dev URL.
    const dev = createTestEnv({ BETTER_AUTH_URL: "http://localhost:5173", TRUSTED_ORIGINS: "https://sync.test" });
    const devKey = await addKey(dev, "p");
    expect((await post(dev, "http://127.0.0.1:5173/mcp", { authorization: `Bearer ${devKey}` })).status).toBe(200);
    expect((await post(dev, "http://127.0.0.1:5173/mcp", { authorization: `Bearer ${devKey}`, host: "rebound.example:5173" })).status).toBe(403);
    expect((await post(createTestEnv(), "http://localhost/mcp", {})).status).toBe(403);
  });
});
