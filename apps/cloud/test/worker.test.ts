import { describe, expect, test } from "bun:test";
import { MAX_EVENT_PAYLOAD_BYTES, MAX_PULL_EVENTS, type SyncEvent } from "@agungkes/sieve-core";
import worker from "@worker/index";
import { themeScript } from "@worker/renderer";
import { createTestEnv } from "./d1";
import { addKey } from "./helpers";

const BASE = "https://sync.test";

function client(env: ReturnType<typeof createTestEnv>, key?: string) {
  const call = async (method: string, path: string, body?: unknown) => {
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (key) headers.authorization = `Bearer ${key}`;
    const res = await worker.fetch(
      new Request(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }),
      env,
    );
    return { status: res.status, body: (await res.json()) as any };
  };
  return {
    call,
    push: (events: SyncEvent[], project_id?: string) => call("POST", "/v1/sync/push", { project_id, events }),
    pull: (since?: string) => call("GET", `/v1/sync/pull${since ? `?since=${since}` : ""}`),
    search: (query: string) => call("POST", "/v1/sync/search", { query }),
  };
}

let n = 0;
const memory = (key: string, content: string, updated_at: number): SyncEvent => ({
  id: `evt-${++n}`,
  entity_type: "memory",
  payload: { key, content, tags: ["t"], updated_at },
  created_at: updated_at,
});

describe("auth and routing", () => {
  test("health is public, unknown routes 404, sync routes need a valid key", async () => {
    const env = createTestEnv();
    expect((await client(env).call("GET", "/health")).status).toBe(200);
    expect((await client(env).call("GET", "/nope")).status).toBe(404);
    expect((await client(env).pull()).status).toBe(401);
    expect((await client(env, "sk_sieve_wrong").pull()).status).toBe(401);
    expect((await client(env, await addKey(env, "a")).pull()).status).toBe(200);
  });

  test("console paths get the HTML shell with the theme script", async () => {
    const env = createTestEnv();
    for (const path of ["/profile", "/projects/p/overview", "/projects/p/sessions/s-1"]) {
      const res = await worker.fetch(new Request(BASE + path), env);
      expect([path, res.status, res.headers.get("content-type")]).toEqual([path, 200, expect.stringContaining("text/html")]);
      expect(await res.text()).toContain(themeScript);
    }
  });

  test("the theme script applies the saved theme, else the OS setting", () => {
    const run = (saved: string | null, osDark: boolean) => {
      const classes = new Set<string>();
      const globals = {
        matchMedia: () => ({ matches: osDark, addEventListener: () => {} }),
        localStorage: { getItem: () => saved },
        document: { documentElement: { classList: { toggle: (c: string, on: boolean) => (on ? classes.add(c) : classes.delete(c)) } } },
      };
      new Function(...Object.keys(globals), themeScript)(...Object.values(globals));
      return classes.has("dark");
    };
    expect([run(null, true), run(null, false), run("dark", false), run("light", true)]).toEqual([true, false, true, false]);
  });

  test("revoked keys stop working", async () => {
    const env = createTestEnv();
    const key = await addKey(env, "a");
    env.sqlite.run("UPDATE api_keys SET revoked_at = 1");
    expect((await client(env, key).pull()).status).toBe(401);
  });

  test("a key cannot touch another project", async () => {
    const env = createTestEnv();
    const a = client(env, await addKey(env, "a"));
    const b = client(env, await addKey(env, "b"));
    await a.push([memory("secret", "only for a", 1)]);
    expect((await b.pull()).body.events).toHaveLength(0);
    expect((await b.search("secret")).body.results).toHaveLength(0);
    expect((await b.push([memory("x", "y", 1)], "a")).status).toBe(403);
    expect((await b.call("GET", "/v1/sync/pull?project_id=a")).status).toBe(403);
  });
});

describe("push and pull", () => {
  test("round trip, cursor, and idempotent retries", async () => {
    const env = createTestEnv();
    const c = client(env, await addKey(env, "p"));
    const events = [memory("a", "first", 1), memory("b", "second", 2)];
    expect((await c.push(events, "p")).body).toEqual({ accepted: 2 });
    await c.push(events);
    const first = await c.pull();
    expect(first.body.events.map((e: SyncEvent) => e.id)).toEqual(events.map((e) => e.id));
    expect(first.body.has_more).toBe(false);
    expect((await c.pull(first.body.cursor)).body.events).toHaveLength(0);
  });

  test("pagination reports has_more", async () => {
    const env = createTestEnv();
    const c = client(env, await addKey(env, "p"));
    for (let i = 0; i < MAX_PULL_EVENTS + 5; i += 20) {
      await c.push(Array.from({ length: 20 }, (_, j) => memory(`k${i + j}`, "v", i + j)));
    }
    const page1 = await c.pull();
    expect(page1.body.events).toHaveLength(MAX_PULL_EVENTS);
    expect(page1.body.has_more).toBe(true);
    const page2 = await c.pull(page1.body.cursor);
    expect(page2.body.events).toHaveLength(20);
    expect(page2.body.has_more).toBe(false);
  });

  test("rejects invalid payloads, oversize events, and bad cursors", async () => {
    const env = createTestEnv();
    const c = client(env, await addKey(env, "p"));
    expect((await c.push([{ id: "x", entity_type: "memory", payload: { key: 1 }, created_at: 1 }])).status).toBe(400);
    const huge = memory("big", "x".repeat(10), 1);
    huge.payload = { source_id: "src_big", label: "big", chunks: [{ heading: "", content: "x".repeat(MAX_EVENT_PAYLOAD_BYTES) }] };
    huge.entity_type = "chunks";
    expect((await c.push([huge])).status).toBe(413);
    expect((await c.pull("-1")).status).toBe(400);
    expect((await c.call("POST", "/v1/sync/push", "not an object")).status).toBe(400);
    expect(env.sqlite.query("SELECT count(*) AS n FROM events").get()).toEqual({ n: 0 });
  });
});

describe("search", () => {
  test("last write wins and FTS ranks, LIKE catches substrings", async () => {
    const env = createTestEnv();
    const c = client(env, await addKey(env, "p"));
    await c.push([memory("deploy", "use canary rollout", 20)]);
    await c.push([memory("deploy", "use blue-green rollout", 10)]);
    await c.push([memory("config", "call parseConfig() at boot", 5)]);
    const canary = await c.search("canary rollouts");
    expect(canary.body.results.map((r: { key: string }) => r.key)).toEqual(["deploy"]);
    expect(canary.body.results[0].content).toBe("use canary rollout");
    expect((await c.search("blue-green")).body.results).toHaveLength(0);
    expect((await c.search("parseConf")).body.results[0].key).toBe("config");
  });
});
