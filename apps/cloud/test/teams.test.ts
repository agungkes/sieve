import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { SyncEvent } from "@agungkes/sieve-core";
import { claimSql } from "@scripts/keys";
import { sha256Hex } from "@worker/auth/api-key";
import { getMigrations } from "better-auth/db/migration";
import { createAuth, INVITATION_HEADER } from "@worker/auth/better-auth";
import app from "@worker/index";
import { createTestEnv, type TestEnv } from "./d1";
import { call, createProject, mintKey, signUp, user } from "./helpers";

const MIGRATIONS = join(import.meta.dir, "../migrations");

async function sync(env: TestEnv, key: string, method: "GET" | "POST", path: string, body?: unknown) {
  const res = await app.fetch(
    new Request(`https://sync.test${path}`, {
      method,
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    env,
  );
  return { status: res.status, body: (await res.json()) as any };
}
const pull = (env: TestEnv, key: string) => sync(env, key, "GET", "/v1/sync/pull");
const memoryEvent = (key: string, content: string, at = Date.now()): SyncEvent => ({
  id: crypto.randomUUID(),
  entity_type: "memory",
  payload: { key, content, tags: [], updated_at: at },
  created_at: at,
});

async function invite(env: TestEnv, cookie: string, orgId: string, email: string, role = "member") {
  return call(env, cookie, "POST", "/api/auth/organization/invite-member", { email, role, organizationId: orgId });
}
const accept = (env: TestEnv, cookie: string, invitationId: string) => call(env, cookie, "POST", `/api/invitations/${invitationId}/accept`);

/** owner, admin and member in project "team", plus an outsider with a project of their own. */
async function team() {
  const env = createTestEnv();
  const owner = await user(env, "owner@team.dev");
  const org = await createProject(env, owner, "team");
  const join = async (email: string, role: string) => {
    const inv = await invite(env, owner, org.id, email, role);
    const cookie = await user(env, email);
    expect((await accept(env, cookie, inv.body.id)).status).toBe(200);
    return cookie;
  };
  const admin = await join("admin@team.dev", "admin");
  const member = await join("member@team.dev", "member");
  const outsider = await user(env, "outsider@else.dev");
  await createProject(env, outsider, "elsewhere");
  const memberId = async (email: string) =>
    (env.sqlite.query('SELECT m.id FROM member m JOIN "user" u ON u.id = m.userId WHERE u.email = ?').get(email) as { id: string }).id;
  return { env, org, owner, admin, member, outsider, memberId };
}

test("migrations hold every table and column better-auth needs (runtime schema validation is off)", async () => {
  const { toBeCreated, toBeAdded } = await getMigrations(createAuth(createTestEnv()).options);
  expect([...toBeCreated, ...toBeAdded].map((t) => t.table)).toEqual([]);
});

describe("sign-up policy", () => {
  test("sign-up is open by default; ALLOW_SIGNUP=false needs a live invite link, for any email", async () => {
    const env = createTestEnv({ ALLOW_SIGNUP: undefined });
    expect((await call(env, null, "GET", "/api/signup-policy")).body).toEqual({ policy: "open" });
    expect((await signUp(env, "a@x.dev")).status).toBe(200);
    expect((await signUp(env, "b@x.dev")).status).toBe(200);

    const closed = createTestEnv({ ALLOW_SIGNUP: "false" });
    expect((await call(closed, null, "GET", "/api/signup-policy")).body).toEqual({ policy: "invite-only" });
    const refused = await signUp(closed, "first@x.dev");
    expect(refused.status).toBe(403);
    expect(refused.body.message).toContain("needs an invite link");
    expect((await signUp(closed, "x@x.dev", "x", { [INVITATION_HEADER]: "not-a-real-invite" })).status).toBe(403);
    // The first owner signs up through the same database with sign-up open, as an operator would before closing it.
    const owner = await user({ ...closed, ALLOW_SIGNUP: "true" }, "owner@x.dev");
    const org = await createProject(closed, owner, "proj");
    const inv = await invite(closed, owner, org.id, "invited@x.dev");
    expect((await signUp(closed, "someone-else@x.dev", "s", { [INVITATION_HEADER]: inv.body.id })).status).toBe(200);
  });

  test("passwords are stored as PBKDF2-SHA256 and sign-in checks them", async () => {
    const env = createTestEnv();
    await user(env, "p@x.dev");
    const { password } = env.sqlite.query("SELECT password FROM account").get() as { password: string };
    expect(password).toMatch(/^pbkdf2-sha256\$50000\$[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+$/);
    const signIn = (pw: string) => call(env, null, "POST", "/api/auth/sign-in/email", { email: "p@x.dev", password: pw });
    expect((await signIn("correct horse battery")).status).toBe(200);
    expect((await signIn("wrong horse battery")).status).toBe(401);

    // Hashes made before the drop to 50,000 iterations carry their own count and must keep working.
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode("correct horse battery"), "PBKDF2", false, ["deriveBits"]);
    const bits = new Uint8Array(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: 100_000 }, key, 256));
    const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));
    env.sqlite.run("UPDATE account SET password = ?", [`pbkdf2-sha256$100000$${b64(salt)}$${b64(bits)}`]);
    expect((await signIn("correct horse battery")).status).toBe(200);
    expect((await signIn("wrong horse battery")).status).toBe(401);
  });

  test("sign-in is rate limited in the database, shared by every isolate", async () => {
    const env = createTestEnv();
    await user(env, "r@x.dev");
    const attempt = () =>
      call(env, null, "POST", "/api/auth/sign-in/email", { email: "r@x.dev", password: "nope nope nope" }, { "cf-connecting-ip": "203.0.113.9" });
    const statuses = [];
    for (let i = 0; i < 4; i++) statuses.push((await attempt()).status);
    expect(statuses).toEqual([401, 401, 401, 429]);
    expect(env.sqlite.query("SELECT count FROM rateLimit WHERE key LIKE '203.0.113.9%sign-in%'").get()).toEqual({ count: 3 });

    // Open sign-up keeps the same limit, so one address cannot mass-register accounts.
    const signups = [];
    for (let i = 0; i < 4; i++) {
      signups.push((await signUp(env, `bulk${i}@x.dev`, "bulk", { "cf-connecting-ip": "203.0.113.10" })).status);
    }
    expect(signups).toEqual([200, 200, 200, 429]);
  });
});

describe("invitations", () => {
  test("the link is the credential: any signed-in holder joins once, the invited email is a label", async () => {
    const env = createTestEnv();
    const owner = await user(env, "owner@x.dev");
    const org = await createProject(env, owner, "proj");
    const inv = await invite(env, owner, org.id, "bo@x.dev", "admin");
    expect(inv.body.id).toMatch(/^[A-Za-z0-9]{32}$/);

    const eve = await user(env, "eve@x.dev");
    expect((await call(env, eve, "GET", `/api/invitations/${inv.body.id}`)).body).toMatchObject({
      email: "bo@x.dev",
      role: "admin",
      organizationSlug: "proj",
      inviterEmail: "owner@x.dev",
      usable: true,
    });
    expect(await accept(env, eve, inv.body.id)).toMatchObject({ status: 200, body: { slug: "proj", role: "admin" } });
    expect((await call(env, eve, "GET", "/api/projects")).body.projects.map((p: any) => [p.slug, p.role])).toEqual([["proj", "admin"]]);

    const joined = (await call(env, owner, "GET", "/api/projects/proj/invitations")).body.joined;
    expect(joined).toMatchObject([{ email: "bo@x.dev", role: "admin", joined_email: "eve@x.dev", status: "accepted" }]);
    expect(joined[0].member_id).toBeString();

    const bo = await user(env, "bo@x.dev");
    expect(await accept(env, bo, inv.body.id)).toMatchObject({ status: 410, body: { error: "this invite link was already used or has been revoked" } });
    expect((await accept(env, eve, inv.body.id)).status).toBe(409);
    expect((await call(env, bo, "GET", "/api/projects")).body.projects).toEqual([]);
  });

  test("expired, revoked, unknown and already-member cases are refused; better-auth's email-bound routes are closed", async () => {
    const env = createTestEnv();
    const owner = await user(env, "owner@x.dev");
    const org = await createProject(env, owner, "proj");
    const stranger = await user(env, "stranger@x.dev");

    const expired = await invite(env, owner, org.id, "a@x.dev");
    env.sqlite.run("UPDATE invitation SET expiresAt = ? WHERE id = ?", ["2020-01-01T00:00:00.000Z", expired.body.id]);
    expect(await accept(env, stranger, expired.body.id)).toMatchObject({ status: 410, body: { error: "this invite link has expired" } });
    expect((await call(env, stranger, "GET", `/api/invitations/${expired.body.id}`)).body.usable).toBe(false);

    const revoked = await invite(env, owner, org.id, "b@x.dev");
    expect((await call(env, owner, "POST", "/api/auth/organization/cancel-invitation", { invitationId: revoked.body.id })).status).toBe(200);
    expect((await accept(env, stranger, revoked.body.id)).status).toBe(410);
    expect((await accept(env, stranger, "unknown-invitation-id")).status).toBe(404);

    const own = await invite(env, owner, org.id, "c@x.dev");
    expect((await accept(env, owner, own.body.id)).status).toBe(409);
    expect((await call(env, stranger, "GET", "/api/projects")).body.projects).toEqual([]);
    expect((await call(env, null, "POST", `/api/invitations/${own.body.id}/accept`)).status).toBe(401);

    for (const [method, path] of [
      ["POST", "/api/auth/organization/accept-invitation"],
      ["POST", "/api/auth/organization/reject-invitation"],
      ["GET", `/api/auth/organization/get-invitation?id=${own.body.id}`],
      ["GET", `/api/auth/organization/list-invitations?organizationId=${org.id}`],
      ["GET", "/api/auth/organization/list-user-invitations"],
      ["GET", `/api/auth/organization/get-full-organization?organizationId=${org.id}`],
    ] as const) {
      expect([path, (await call(env, owner, method, path, method === "POST" ? { invitationId: own.body.id } : undefined)).status]).toEqual([path, 404]);
    }
  });
});

describe("role matrix", () => {
  test("project data and keys routes", async () => {
    const { env, owner, admin, member, outsider } = await team();
    for (const path of ["/stats", "/memories", "/sources", "/keys"]) {
      const statuses = await Promise.all([owner, admin, member, outsider].map(async (c) => (await call(env, c, "GET", `/api/projects/team${path}`)).status));
      expect([path, ...statuses]).toEqual([path, 200, 200, 200, 404]);
    }
    expect((await call(env, null, "GET", "/api/projects/team/stats")).status).toBe(401);
    expect((await call(env, null, "GET", "/api/projects")).status).toBe(401);
    expect((await call(env, outsider, "POST", "/api/projects/team/keys", { label: "x" })).status).toBe(404);

    const ownerKey = await call(env, owner, "POST", "/api/projects/team/keys", { label: "owner laptop" });
    const memberKey = await call(env, member, "POST", "/api/projects/team/keys", { label: "member laptop" });
    const adminKey = await call(env, admin, "POST", "/api/projects/team/keys", { label: "admin laptop" });
    expect([ownerKey.status, memberKey.status, adminKey.status]).toEqual([201, 201, 201]);

    const labels = async (c: string) => (await call(env, c, "GET", "/api/projects/team/keys")).body.keys.map((k: any) => k.label).sort();
    expect(await labels(member)).toEqual(["member laptop"]);
    expect(await labels(admin)).toEqual(["admin laptop", "member laptop", "owner laptop"]);

    expect((await call(env, member, "DELETE", `/api/projects/team/keys/${ownerKey.body.id}`)).status).toBe(403);
    expect((await call(env, outsider, "DELETE", `/api/projects/team/keys/${ownerKey.body.id}`)).status).toBe(404);
    expect((await call(env, member, "DELETE", `/api/projects/team/keys/${memberKey.body.id}`)).status).toBe(200);
    expect((await call(env, admin, "DELETE", `/api/projects/team/keys/${ownerKey.body.id}`)).status).toBe(200);
    expect((await call(env, owner, "DELETE", `/api/projects/team/keys/${adminKey.body.id}`)).status).toBe(200);
  });

  test("mutations need a trusted Origin", async () => {
    const { env, member } = await team();
    expect((await call(env, member, "POST", "/api/projects/team/keys", { label: "x" }, { origin: "https://evil.example" })).status).toBe(403);
    expect((await call(env, member, "POST", "/api/auth/organization/leave", { organizationId: "x" }, { origin: "https://evil.example" })).status).toBe(403);
  });

  test("members, invitations and project settings follow owner > admin > member", async () => {
    const { env, org, owner, admin, member, memberId } = await team();
    const inviteAs = async (c: string, email: string, role = "member") => (await invite(env, c, org.id, email, role)).status;
    expect(await inviteAs(owner, "o1@x.dev")).toBe(200);
    expect(await inviteAs(admin, "a1@x.dev")).toBe(200);
    expect(await inviteAs(member, "m1@x.dev")).toBe(403);

    const list = (c: string) => call(env, c, "GET", "/api/projects/team/invitations");
    expect((await list(admin)).status).toBe(200);
    expect((await list(member)).status).toBe(403);
    const pending = (await list(owner)).body.pending;
    expect(pending).toHaveLength(2);
    const cancel = (c: string, id: string) => call(env, c, "POST", "/api/auth/organization/cancel-invitation", { invitationId: id });
    expect((await cancel(member, pending[0].id)).status).toBe(403);
    expect((await cancel(admin, pending[0].id)).status).toBe(200);

    const setRole = (c: string, email: string, role: string) =>
      memberId(email).then((id) => call(env, c, "POST", "/api/auth/organization/update-member-role", { memberId: id, role, organizationId: org.id }));
    expect((await setRole(member, "admin@team.dev", "member")).status).toBe(403);
    expect((await setRole(admin, "owner@team.dev", "member")).status).toBe(403);
    expect((await setRole(admin, "member@team.dev", "owner")).status).toBe(403);
    expect((await setRole(admin, "member@team.dev", "admin")).status).toBe(200);
    expect((await setRole(owner, "member@team.dev", "member")).status).toBe(200);

    const remove = (c: string, email: string) =>
      call(env, c, "POST", "/api/auth/organization/remove-member", { memberIdOrEmail: email, organizationId: org.id });
    // better-auth answers this denial with 401 rather than 403.
    expect(await remove(member, "admin@team.dev")).toMatchObject({ status: 401, body: { code: "YOU_ARE_NOT_ALLOWED_TO_DELETE_THIS_MEMBER" } });
    // Refused with this code even when the project has a second owner, so admins can never remove an owner.
    expect(await remove(admin, "owner@team.dev")).toMatchObject({ status: 400, body: { code: "YOU_CANNOT_LEAVE_THE_ORGANIZATION_AS_THE_ONLY_OWNER" } });
    expect(await inviteAs(admin, "new-owner@x.dev", "owner")).toBe(403);

    const del = (c: string) => call(env, c, "POST", "/api/auth/organization/delete", { organizationId: org.id });
    expect((await del(admin)).status).toBe(403);
    expect((await del(member)).status).toBe(403);
    expect((await setRole(owner, "admin@team.dev", "owner")).status).toBe(200);

    expect((await remove(admin, "member@team.dev")).status).toBe(200);
    expect((await call(env, member, "GET", "/api/projects/team/stats")).status).toBe(404);
  });

  test("usage is shared with the project, sessions only with the member who reported them", async () => {
    const { env, owner, member, outsider } = await team();
    const ownerKey = await mintKey(env, owner, "team");
    const memberKey = await mintKey(env, member, "team");
    const day = new Date().toISOString().slice(0, 10);
    const usage = (raw: number) => [{ day, output_raw: raw, output_sent: 100, sdk_read: 5000, sdk_printed: 50, calls: 3 }];
    const session = (id: string, now: string) => ({ id, agent: "claude-code", started_at: 1, ended_at: Date.now(), events: 4, digest: `session x\nnow: ${now}\n` });
    const report = (key: string, body: unknown) => sync(env, key, "POST", "/v1/sync/report", body);

    expect((await report(ownerKey, { machine_id: "laptop", usage: usage(10_000), sessions: [session("s-owner", "ship the release")] })).body).toEqual({ accepted: { usage: 1, sessions: 1 } });
    await report(ownerKey, { machine_id: "desktop", usage: usage(2_000) });
    await report(memberKey, { machine_id: "laptop", usage: usage(1_000), sessions: [session("s-member", "fix flaky test")] });
    // A re-sent day replaces the stored totals instead of adding to them.
    await report(memberKey, { machine_id: "laptop", usage: usage(1_500) });
    expect((await report(memberKey, { machine_id: "bad id!", usage: [] })).status).toBe(400);

    const stats = (await call(env, member, "GET", "/api/projects/team/usage?days=7")).body;
    expect(stats.days).toEqual([{ day, output_raw: 13_500, output_sent: 300, sdk_read: 15_000, sdk_printed: 150, calls: 9 }]);
    expect(stats.members.map((m: any) => [m.name, m.output_raw, m.machines])).toEqual([["owner", 12_000, 2], ["member", 1_500, 1]]);

    const mine = (await call(env, member, "GET", "/api/projects/team/sessions")).body.sessions;
    expect(mine.map((s: any) => [s.id, s.title])).toEqual([["s-member", "fix flaky test"]]);
    expect((await call(env, owner, "GET", "/api/projects/team/sessions/s-member")).status).toBe(404);
    expect((await call(env, member, "GET", "/api/projects/team/sessions/s-member")).body.digest).toContain("fix flaky test");
    expect((await call(env, outsider, "GET", "/api/projects/team/usage")).status).toBe(404);
  });

  test("activity lists pushes without payloads, search covers memories and sources", async () => {
    const { env, owner } = await team();
    const key = await mintKey(env, owner, "team");
    await sync(env, key, "POST", "/v1/sync/push", { events: [memoryEvent("deploy/rollback", "wrangler rollback to the previous version")] });
    const activity = (await call(env, owner, "GET", "/api/projects/team/activity")).body.events;
    expect(activity).toMatchObject([{ entity_type: "memory", label: "deploy/rollback", author: "owner" }]);
    expect(JSON.stringify(activity)).not.toContain("previous version");
    const found = (await call(env, owner, "GET", "/api/projects/team/search?q=rollback")).body;
    expect(found.memories.map((m: any) => m.key)).toEqual(["deploy/rollback"]);
    expect((await call(env, owner, "GET", "/api/projects/team/search")).status).toBe(400);
  });

  test("deleting a project removes its data and keys", async () => {
    const { env, org, owner } = await team();
    const key = await mintKey(env, owner, "team");
    await sync(env, key, "POST", "/v1/sync/push", { events: [memoryEvent("k", "v")] });
    expect((await call(env, owner, "POST", "/api/auth/organization/delete", { organizationId: org.id })).status).toBe(200);
    expect((await pull(env, key)).status).toBe(401);
    await sync(env, key, "POST", "/v1/sync/report", { machine_id: "m", usage: [{ day: "2026-12-01", output_raw: 1, output_sent: 1, sdk_read: 0, sdk_printed: 0, calls: 1 }] });
    for (const table of ["api_keys", "events", "memories", "usage_daily"]) {
      expect(env.sqlite.query(`SELECT count(*) AS n FROM ${table} WHERE project_id = ?`).get(org.id)).toEqual({ n: 0 });
    }
  });
});

describe("API keys", () => {
  test("plaintext shown once, only the hash stored, revocation and membership take effect at once", async () => {
    const { env, org, owner, member, admin } = await team();
    const created = await call(env, member, "POST", "/api/projects/team/keys", { label: "laptop" });
    const key: string = created.body.key;
    expect(key).toStartWith("sk_sieve_");
    const row = env.sqlite.query("SELECT * FROM api_keys WHERE id = ?").get(created.body.id) as any;
    expect(row.key_hash).toBe(await sha256Hex(key));
    expect(JSON.stringify(row)).not.toContain(key);
    expect(JSON.stringify((await call(env, member, "GET", "/api/projects/team/keys")).body)).not.toContain(key);

    expect((await pull(env, key)).status).toBe(200);
    expect(env.sqlite.query("SELECT last_used_at FROM api_keys WHERE id = ?").get(created.body.id)).not.toEqual({ last_used_at: null });

    await call(env, owner, "POST", "/api/auth/organization/remove-member", { memberIdOrEmail: "member@team.dev", organizationId: org.id });
    expect((await pull(env, key)).status).toBe(401);

    const adminKey = await mintKey(env, admin, "team");
    expect((await call(env, admin, "POST", "/api/auth/organization/leave", { organizationId: org.id })).status).toBe(200);
    expect((await pull(env, adminKey)).status).toBe(401);

    const ownerKey = await call(env, owner, "POST", "/api/projects/team/keys", { label: "x" });
    await call(env, owner, "DELETE", `/api/projects/team/keys/${ownerKey.body.id}`);
    expect((await pull(env, ownerKey.body.key)).status).toBe(401);
  });

  test("project_id may be the slug or the organization id; another project's slug is refused", async () => {
    const { env, org, owner } = await team();
    const key = await mintKey(env, owner, "team");
    expect((await sync(env, key, "GET", "/v1/sync/pull?project_id=team")).status).toBe(200);
    expect((await sync(env, key, "GET", `/v1/sync/pull?project_id=${org.id}`)).status).toBe(200);
    expect((await sync(env, key, "GET", "/v1/sync/pull?project_id=elsewhere")).status).toBe(403);
  });

  test("a full push stays within D1's 50-query budget with the membership check", async () => {
    const { env, owner } = await team();
    const key = await mintKey(env, owner, "team");
    let queries = 0;
    const prepare = env.DB.prepare;
    env.DB.prepare = (sql) => (queries++, prepare(sql));
    const events = Array.from({ length: 20 }, (_, i) => memoryEvent(`k${i}`, "v"));
    expect((await sync(env, key, "POST", "/v1/sync/push", { events })).status).toBe(200);
    expect(queries).toBeLessThanOrEqual(41);
  });
});

test("attribution: events and memories record the key's user; the console shows the name; the wire is unchanged", async () => {
  const { env, member } = await team();
  const key = await mintKey(env, member, "team");
  await sync(env, key, "POST", "/v1/sync/push", { events: [memoryEvent("deploy", "use vite build")] });
  const userId = (env.sqlite.query("SELECT id FROM \"user\" WHERE email = 'member@team.dev'").get() as any).id;
  expect(env.sqlite.query("SELECT author_id FROM events").get()).toEqual({ author_id: userId });
  expect(env.sqlite.query("SELECT updated_by FROM memories").get()).toEqual({ updated_by: userId });
  const memories = (await call(env, member, "GET", "/api/projects/team/memories")).body.memories;
  expect(memories[0]).toMatchObject({ key: "deploy", author: "member" });
  const pulled = (await pull(env, key)).body.events[0];
  expect(Object.keys(pulled).sort()).toEqual(["created_at", "entity_type", "id", "payload"]);
  expect(Object.keys(pulled.payload).sort()).toEqual(["content", "key", "tags", "updated_at"]);
});

describe("legacy data (migration 0004)", () => {
  function legacyDb() {
    const db = new Database(":memory:");
    const files = readdirSync(MIGRATIONS).sort();
    for (const f of files.filter((f) => f < "0004")) db.exec(readFileSync(join(MIGRATIONS, f), "utf8"));
    return { db, rest: files.filter((f) => f >= "0004") };
  }

  test("each legacy project id becomes an organization with no members; claim makes a user owner once", async () => {
    const { db, rest } = legacyDb();
    db.run("INSERT INTO api_keys (id, key_hash, project_id, label, created_at) VALUES ('key_000000000001', 'h', 'old-proj', '', 1)");
    db.run("INSERT INTO events (id, project_id, entity_type, payload, created_at, received_at) VALUES ('e', 'other', 'memory', '{}', 1, 1)");
    for (const f of rest) db.exec(readFileSync(join(MIGRATIONS, f), "utf8"));
    expect(db.query("SELECT id, slug, name FROM organization ORDER BY id").all()).toEqual([
      { id: "old-proj", slug: "old-proj", name: "old-proj" },
      { id: "other", slug: "other", name: "other" },
    ]);
    expect(db.query("SELECT count(*) AS n FROM member").get()).toEqual({ n: 0 });

    db.run(`INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt) VALUES ('u1', 'Ann', 'ann@x.dev', 0, 'x', 'x')`);
    expect(db.query(claimSql("old-proj", "ANN@x.dev", "member-0001", new Date())).all()).toEqual([{ organizationId: "old-proj", userId: "u1" }]);
    expect(db.query(claimSql("old-proj", "ann@x.dev", "member-0002", new Date())).all()).toEqual([]);
    expect(() => claimSql("old-proj", "x'; DROP TABLE member; --@x", "member-0003", new Date())).toThrow();
  });

  test("a legacy key keeps working until an admin revokes it in the console", async () => {
    const { env, org, owner, member } = await team();
    const legacy = "sk_sieve_legacy-key-for-test";
    env.sqlite.run("INSERT INTO api_keys (id, key_hash, project_id, label, created_at) VALUES ('key_0000000000aa', ?, ?, 'old laptop', 1)", [
      await sha256Hex(legacy),
      org.id,
    ]);
    expect((await pull(env, legacy)).status).toBe(200);
    expect((await call(env, member, "GET", "/api/projects/team/keys")).body.keys).toEqual([]);
    const listed = (await call(env, owner, "GET", "/api/projects/team/keys")).body.keys;
    expect(listed).toMatchObject([{ id: "key_0000000000aa", label: "old laptop", user_id: null, user_name: null }]);
    expect((await call(env, member, "DELETE", "/api/projects/team/keys/key_0000000000aa")).status).toBe(403);
    expect((await call(env, owner, "DELETE", "/api/projects/team/keys/key_0000000000aa")).status).toBe(200);
    expect((await pull(env, legacy)).status).toBe(401);
  });
});
