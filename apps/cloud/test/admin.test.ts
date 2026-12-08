import { describe, expect, test } from "bun:test";
import type { SyncEvent } from "@agungkes/sieve-core";
import { superadminListSql, superadminSql } from "@scripts/keys";
import { sha256Hex } from "@worker/auth/api-key";
import app from "@worker/index";
import { createTestEnv, type TestEnv } from "./d1";
import { call, createProject, mintKey, user } from "./helpers";

const SECRET_MEMORY = "SECRET-memory-text-7f3a";
const SECRET_CHUNK = "SECRET-chunk-text-91bc";
const SECRET_LABEL = "SECRET-key-label-2d4e";

async function pull(env: TestEnv, key: string, query = "") {
  const res = await app.fetch(new Request(`https://sync.test/v1/sync/pull${query}`, { headers: { authorization: `Bearer ${key}` } }), env);
  return { status: res.status, body: (await res.json()) as any };
}
async function push(env: TestEnv, key: string, events: SyncEvent[], project_id?: string) {
  const res = await app.fetch(
    new Request("https://sync.test/v1/sync/push", {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify({ project_id, events }),
    }),
    env,
  );
  return res.status;
}
const grant = (env: TestEnv, email: string, action: "grant" | "revoke" = "grant") => {
  const [change, audit] = superadminSql(action, email, Date.now());
  const rows = env.sqlite.query(change).all();
  env.sqlite.query(audit).run();
  return rows;
};

/** A project "team" with content, an owner and a member with keys, and a super admin who is in no project. */
async function platform() {
  const env = createTestEnv();
  const owner = await user(env, "owner@team.dev");
  const org = await createProject(env, owner, "team");
  const invite = await call(env, owner, "POST", "/api/auth/organization/invite-member", { email: "member@team.dev", role: "member", organizationId: org.id });
  const member = await user(env, "member@team.dev");
  await call(env, member, "POST", `/api/invitations/${invite.body.id}/accept`);
  const memberKey = await mintKey(env, member, "team", SECRET_LABEL);
  const now = Date.now();
  await push(env, memberKey, [
    { id: "m1", entity_type: "memory", payload: { key: "plan", content: SECRET_MEMORY, tags: [], updated_at: now }, created_at: now },
    { id: "c1", entity_type: "chunks", payload: { source_id: "src_secret", label: "doc", chunks: [{ heading: "h", content: SECRET_CHUNK }] }, created_at: now },
  ]);
  const boss = await user(env, "boss@platform.dev");
  expect(grant(env, "BOSS@platform.dev")).toEqual([{ email: "boss@platform.dev" }]);
  const memberId = (env.sqlite.query("SELECT id FROM \"user\" WHERE email = 'member@team.dev'").get() as { id: string }).id;
  return { env, org, owner, member, memberKey, boss, memberId };
}

describe("super admin access", () => {
  test("the CLI grants, lists and revokes; the admin area is a 404 for everyone else", async () => {
    const { env, owner, boss } = await platform();
    expect(env.sqlite.query(superadminListSql()).all()).toEqual([{ email: "boss@platform.dev", name: "boss" }]);
    expect((await call(env, boss, "GET", "/api/projects")).body.user.superadmin).toBe(true);
    expect((await call(env, owner, "GET", "/api/projects")).body.user.superadmin).toBe(false);

    const unknown = await call(env, owner, "GET", "/nope");
    for (const [cookie, label] of [[owner, "owner"], [null, "signed out"]] as const) {
      for (const [method, path] of [["GET", "/admin"], ["GET", "/api/admin/users"], ["GET", "/api/admin/projects"], ["GET", "/api/admin/audit"], ["POST", "/api/admin/users/x/ban"], ["DELETE", "/api/admin/projects/x"]] as const) {
        expect([label, path, await call(env, cookie, method, path, method === "GET" ? undefined : {})]).toEqual([label, path, { ...unknown, cookie: undefined }]);
      }
    }
    const page = await app.fetch(new Request("https://sync.test/admin", { headers: { cookie: boss } }), env);
    expect(page.status).toBe(200);
    expect(page.headers.get("content-type")).toContain("text/html");

    grant(env, "boss@platform.dev", "revoke");
    expect((await call(env, boss, "GET", "/api/admin/users")).status).toBe(404);
    expect(env.sqlite.query(superadminListSql()).all()).toEqual([]);
    expect(() => superadminSql("grant", "x'; UPDATE user SET role='superadmin'; --@x", 1)).toThrow();
  });

  test("nobody can make themselves super admin over HTTP, and super admins cannot impersonate", async () => {
    const { env, owner, boss } = await platform();
    const ownerId = (env.sqlite.query("SELECT id FROM \"user\" WHERE email = 'owner@team.dev'").get() as { id: string }).id;
    const role = () => (env.sqlite.query("SELECT role FROM \"user\" WHERE id = ?").get(ownerId) as { role: string | null }).role;
    expect((await call(env, owner, "POST", "/api/auth/admin/set-role", { userId: ownerId, role: "superadmin" })).status).toBe(404);
    await call(env, owner, "POST", "/api/auth/update-user", { role: "superadmin" });
    expect(role()).not.toBe("superadmin");
    const signedUp = await call(env, null, "POST", "/api/auth/sign-up/email", { email: "sneaky@x.dev", password: "correct horse battery", name: "s", role: "superadmin" });
    expect(env.sqlite.query("SELECT role FROM \"user\" WHERE email = 'sneaky@x.dev'").get()).not.toEqual({ role: "superadmin" });
    expect(signedUp.status).toBeLessThan(500);
    for (const path of ["/api/auth/admin/impersonate-user", "/api/auth/admin/set-role", "/api/auth/admin/set-user-password", "/api/auth/admin/remove-user"]) {
      expect([path, (await call(env, boss, "POST", path, { userId: ownerId, role: "superadmin", newPassword: "x".repeat(12) })).status]).toEqual([path, 404]);
    }
    expect(role()).not.toBe("superadmin");
  });

  test("a super admin gets no project content: not through /api/projects, not through other keys", async () => {
    const { env, boss } = await platform();
    for (const path of ["/stats", "/memories", "/sources", "/keys", "/invitations"]) {
      expect([path, (await call(env, boss, "GET", `/api/projects/team${path}`)).status]).toEqual([path, 404]);
    }
    await createProject(env, boss, "boss-own");
    const bossKey = await mintKey(env, boss, "boss-own");
    expect((await pull(env, bossKey)).body.events).toEqual([]);
    expect((await pull(env, bossKey, "?project_id=team")).status).toBe(403);
    expect(await push(env, bossKey, [{ id: "x", entity_type: "memory", payload: { key: "k", content: "v", tags: [], updated_at: 1 }, created_at: 1 }], "team")).toBe(403);
  });
});

describe("super admin actions", () => {
  test("ban revokes sessions and keys at once; unban restores the keys; every action is audited", async () => {
    const { env, boss, member, memberKey, memberId } = await platform();
    expect((await pull(env, memberKey)).status).toBe(200);
    expect((await call(env, boss, "POST", `/api/admin/users/${memberId}/ban`, { reason: "spam" }, { origin: "https://evil.example" })).status).toBe(403);
    expect((await call(env, boss, "POST", `/api/admin/users/${memberId}/ban`, {})).status).toBe(400);
    expect((await call(env, boss, "POST", `/api/admin/users/${memberId}/ban`, { reason: "spam from this account" })).status).toBe(200);

    expect((await call(env, member, "GET", "/api/projects")).status).toBe(401);
    expect((await pull(env, memberKey)).status).toBe(401);
    const signIn = await call(env, null, "POST", "/api/auth/sign-in/email", { email: "member@team.dev", password: "correct horse battery" });
    expect(signIn.status).toBe(403);
    expect(signIn.body.message).toContain("This account is banned");
    const listed = (await call(env, boss, "GET", "/api/admin/users")).body.users.find((u: any) => u.id === memberId);
    expect(listed).toMatchObject({ banned: true, ban_reason: "spam from this account", joined: 1, owned: 0 });

    expect((await call(env, boss, "POST", `/api/admin/users/${memberId}/unban`)).status).toBe(200);
    expect((await pull(env, memberKey)).status).toBe(200);
    const again = await call(env, null, "POST", "/api/auth/sign-in/email", { email: "member@team.dev", password: "correct horse battery" });
    expect(again.status).toBe(200);
    expect((await call(env, boss, "POST", `/api/admin/users/${memberId}/revoke-sessions`)).status).toBe(200);
    expect((await call(env, again.cookie!, "GET", "/api/projects")).status).toBe(401);

    const entries = (await call(env, boss, "GET", "/api/admin/audit")).body.entries;
    expect(entries.map((e: any) => [e.action, e.target_label, e.actor_email, e.reason])).toEqual([
      ["user.revoke_sessions", "member@team.dev", "boss@platform.dev", null],
      ["user.unban", "member@team.dev", "boss@platform.dev", null],
      ["user.ban", "member@team.dev", "boss@platform.dev", "spam from this account"],
      ["superadmin.grant", "boss@platform.dev", "CLI (wrangler)", null],
    ]);
  });

  test("a super admin cannot ban themselves or another super admin", async () => {
    const { env, boss } = await platform();
    const other = await user(env, "other-boss@platform.dev");
    grant(env, "other-boss@platform.dev");
    const id = (email: string) => (env.sqlite.query("SELECT id FROM \"user\" WHERE email = ?").get(email) as { id: string }).id;
    expect((await call(env, boss, "POST", `/api/admin/users/${id("boss@platform.dev")}/ban`, { reason: "x" })).status).toBe(400);
    expect((await call(env, boss, "POST", `/api/admin/users/${id("other-boss@platform.dev")}/ban`, { reason: "x" })).status).toBe(400);
    expect((await call(env, other, "GET", "/api/admin/users")).status).toBe(200);
  });

  test("deleting a project needs the typed id and removes data, members, invitations and keys", async () => {
    const { env, org, boss, owner, memberKey } = await platform();
    expect((await call(env, boss, "DELETE", `/api/admin/projects/${org.id}`, { confirm: "Team" })).status).toBe(400);
    expect((await call(env, boss, "DELETE", `/api/admin/projects/${org.id}`, { confirm: "team" })).status).toBe(200);
    expect((await pull(env, memberKey)).status).toBe(401);
    expect((await call(env, owner, "GET", "/api/projects")).body.projects).toEqual([]);
    for (const table of ["events", "memories", "shared_chunks", "shared_sources", "api_keys"]) {
      expect([table, env.sqlite.query(`SELECT count(*) AS n FROM ${table} WHERE project_id = ?`).get(org.id)]).toEqual([table, { n: 0 }]);
    }
    expect(env.sqlite.query("SELECT count(*) AS n FROM member WHERE organizationId = ?").get(org.id)).toEqual({ n: 0 });
    expect((await call(env, boss, "GET", "/api/admin/audit")).body.entries[0]).toMatchObject({ action: "project.delete", target_label: "team" });
  });

  test("no admin response contains project content", async () => {
    const { env, boss, memberId, memberKey } = await platform();
    await call(env, boss, "POST", `/api/admin/users/${memberId}/ban`, { reason: "audit trail" });
    await call(env, boss, "POST", `/api/admin/users/${memberId}/unban`);
    const keyHash = await sha256Hex(memberKey);
    const payloads = (env.sqlite.query("SELECT payload FROM events").all() as { payload: string }[]).map((r) => r.payload);
    const forbidden = [SECRET_MEMORY, SECRET_CHUNK, SECRET_LABEL, memberKey, keyHash, ...payloads];

    const projects = (await call(env, boss, "GET", "/api/admin/projects")).body.projects;
    expect(projects.find((p: any) => p.slug === "team")).toMatchObject({ members: 2, memories: 1, sources: 1, chunks: 1, keys: 1, events: 2 });
    for (const path of ["/api/admin/users", "/api/admin/projects", "/api/admin/audit"]) {
      const text = JSON.stringify((await call(env, boss, "GET", path)).body);
      for (const secret of forbidden) expect([path, text.includes(secret)]).toEqual([path, false]);
    }
  });
});
