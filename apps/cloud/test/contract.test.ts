import { expect, test } from "bun:test";
import { openDb } from "@agungkes/sieve/src/db/client";
import { recallMemories, upsertMemory } from "@agungkes/sieve/src/db/memory";
import { createCloudAdapter } from "@agungkes/sieve/src/sync/adapter";
import { createSyncWorker, memoryEvent } from "@agungkes/sieve/src/sync/worker";
import worker from "@worker/index";
import { createTestEnv } from "./d1";
import { addKey, call, user } from "./helpers";
import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The report writes ~/.sieve/machine-id; keep it out of the real home.
process.env.SIEVE_HOME = mkdtempSync(join(tmpdir(), "sieve-home-"));

test("two sieve instances sync memories through the real worker", async () => {
  const env = createTestEnv();
  const server = Bun.serve({ port: 0, fetch: (req) => worker.fetch(req, env) });
  const key = await addKey(env, "team");
  const machine = () => {
    const db = openDb(":memory:");
    const adapter = createCloudAdapter({ SIEVE_CLOUD_URL: server.url.href, SIEVE_API_KEY: key })!;
    return { db, adapter, sync: createSyncWorker(db, adapter) };
  };

  try {
    const laptop = machine();
    const desktop = machine();

    const note = upsertMemory(laptop.db, { key: "deploy", content: "staging deploys from release/*", tags: [], scope: "cloud" })!;
    laptop.sync.enqueue("memory", memoryEvent(note));
    await laptop.sync.flush();
    expect(laptop.sync.status()).toMatchObject({ connected: true, pending: 0 });

    expect(await desktop.sync.pull(3000)).toBe(1);
    expect(recallMemories(desktop.db, "staging", 5)[0]).toMatchObject({ key: "deploy", scope: "cloud" });
    expect((await desktop.adapter.search("release", 5))[0]?.key).toBe("deploy");

    const wrongProject = createCloudAdapter({ SIEVE_CLOUD_URL: server.url.href, SIEVE_API_KEY: key, SIEVE_PROJECT_ID: "other" })!;
    await expect(wrongProject.pull()).rejects.toThrow(/403/);
  } finally {
    server.stop(true);
  }
});

test("a local server reports daily usage and session digests, re-sending only what changed", async () => {
  const { recordSavings, recordSandbox } = await import("@agungkes/sieve/src/db/client");
  const { recordEvent } = await import("@agungkes/sieve/src/session/events");
  const { pendingReport } = await import("@agungkes/sieve/src/sync/report");
  const env = createTestEnv();
  const server = Bun.serve({ port: 0, fetch: (req) => worker.fetch(req, env) });
  const key = await addKey(env, "usage");
  try {
    const db = openDb(":memory:");
    const sync = createSyncWorker(db, createCloudAdapter({ SIEVE_CLOUD_URL: server.url.href, SIEVE_API_KEY: key })!);
    recordSavings(db, 20_000, 1_000);
    recordSandbox(db, 50_000, 200);
    recordEvent(db, { sessionId: "s-1", root: "/repo", agent: "claude-code", kind: "prompt", body: "fix the login bug, mail me at dev@example.com" });
    await sync.report();
    expect(sync.status().connected).toBe(true);

    const rows = (sql: string) => env.DB.prepare(sql).all<Record<string, unknown>>().then((r) => r.results);
    expect(await rows("SELECT output_raw, output_sent, sdk_read, sdk_printed, calls FROM usage_daily")).toEqual([
      { output_raw: 20_000, output_sent: 1_000, sdk_read: 50_000, sdk_printed: 200, calls: 1 },
    ]);
    const [session] = await rows("SELECT id, agent, events, digest FROM sessions");
    expect(session).toMatchObject({ id: "s-1", agent: "claude-code", events: 1 });
    expect(String(session!.digest)).toContain("fix the login bug");

    expect(pendingReport(db, "m", { sessions: true })).toBeNull();
    recordSavings(db, 5_000, 500);
    await sync.report();
    expect(await rows("SELECT output_raw, calls FROM usage_daily")).toEqual([{ output_raw: 25_000, calls: 2 }]);
    expect(await rows("SELECT count(*) AS n FROM sessions")).toEqual([{ n: 1 }]);
  } finally {
    server.stop(true);
  }
});

test("sieve login, whoami and link: a repo gets its own cloud project, created on first link, and logout revokes every key", async () => {
  const { link, login, logout, whoami } = await import("@agungkes/sieve/src/setup/login");
  const { readCredentials } = await import("@agungkes/sieve/src/auth/credentials");
  const { call, user } = await import("./helpers");
  const { realpathSync } = await import("node:fs");
  const env = createTestEnv();
  const server = Bun.serve({ port: 0, fetch: (req) => worker.fetch(req, env) });
  const cloudUrl = server.url.href.replace(/\/$/, "");
  const owner = await user(env, "cli-owner@test.dev");
  const repo = realpathSync(mkdtempSync(join(tmpdir(), "my-repo-")));
  const git = (...args: string[]) => Bun.spawnSync(["git", "-c", "user.name=t", "-c", "user.email=t@t.dev", ...args], { cwd: repo });
  git("init", "-q");
  git("commit", "-q", "--allow-empty", "-m", "first");
  try {
    let shownUrl = "";
    const creds = await login(cloudUrl, {
      show: (code, url) => {
        shownUrl = url;
        // Plays the browser: the signed-in owner opens the code (which claims it), then approves it.
        void call(env, owner, "GET", `/api/auth/device?user_code=${code}`).then(() => call(env, owner, "POST", "/api/auth/device/approve", { userCode: code }));
      },
    });
    expect(shownUrl).toContain("/device?user_code=");
    expect(creds).toMatchObject({ cloud_url: cloudUrl, user: { email: "cli-owner@test.dev" }, projects: {} });
    // The login session was signed out; only the owner's own console session remains.
    expect(env.sqlite.query("SELECT count(*) AS n FROM session WHERE userId = (SELECT id FROM user WHERE email = 'cli-owner@test.dev')").get()).toEqual({ n: 1 });

    expect(await whoami(repo)).toContain("This folder is not linked");
    expect(createCloudAdapter({}, repo)).toBeNull();

    const first = await link(repo);
    expect(first.created).toBe(true);
    // Named after the repo; the slug gets a random suffix because slugs are global and repos are per user.
    expect(first.project.name).toMatch(/^my-repo-[\w-]+$/);
    expect(first.project.slug).toMatch(/^my-repo-[\w-]+-[a-z0-9]{6}$/);
    expect((await link(repo)).created).toBe(false);
    expect(Object.keys(readCredentials()!.projects)).toEqual([first.project.slug]);
    expect(await whoami(repo)).toContain(`This folder syncs with project ${first.project.slug}`);

    const adapter = createCloudAdapter({}, repo)!;
    expect(adapter.projectId).toBe(first.project.slug);
    expect((await adapter.pull()).events).toEqual([]);

    const projectKey = readCredentials()!.projects[first.project.slug]!.api_key;
    expect(await logout()).toBe(`Logged out of ${new URL(cloudUrl).host}.`);
    expect(readCredentials()).toBeNull();
    expect((await fetch(`${cloudUrl}/v1/sync/pull`, { headers: { authorization: `Bearer ${projectKey}` } })).status).toBe(401);
    expect((await fetch(`${cloudUrl}/v1/account`, { headers: { authorization: `Bearer ${creds.account_key}` } })).status).toBe(401);
  } finally {
    server.stop(true);
  }
}, 20_000);

test("sieve link asks for a workspace when the user is in a team's, then creates the project there", async () => {
  const { writeCredentials } = await import("@agungkes/sieve/src/auth/credentials");
  const { link, WorkspaceNeeded } = await import("@agungkes/sieve/src/setup/login");
  const env = createTestEnv();
  const server = Bun.serve({ port: 0, fetch: (req) => worker.fetch(req, env) });
  try {
    const cookie = await user(env, "dev@link.test");
    const { key, id } = (await call(env, cookie, "POST", "/api/account-keys", { label: "laptop" })).body;
    writeCredentials({ cloud_url: server.url.href, account_key: key, account_key_id: id, user: { name: "dev", email: "dev@link.test" }, created_at: 1, projects: {} });

    // Alone in no workspace: nothing to ask.
    expect(await link(realpathSync(tmpdir()), { project: "solo" })).toMatchObject({ created: true, project: { workspace: "dev's workspace" } });

    const team = (await call(env, cookie, "POST", "/api/workspaces", { name: "Team" })).body;
    const asked = await link(realpathSync(tmpdir()), { project: "shared" }).catch((e) => e);
    expect(asked).toBeInstanceOf(WorkspaceNeeded);
    expect(asked.choices).toEqual([{ slug: "personal", name: "dev's workspace" }, { slug: team.slug, name: "Team" }]);
    expect(asked.message).toContain("--workspace");
    expect(await link(realpathSync(tmpdir()), { project: "shared", workspace: team.slug })).toMatchObject({ created: true, project: { slug: "shared", workspace: "Team" } });
    // It exists now, so linking it again asks nothing.
    expect(await link(realpathSync(tmpdir()), { project: "shared" })).toMatchObject({ created: false, project: { workspace: "Team" } });
  } finally {
    server.stop(true);
  }
});
