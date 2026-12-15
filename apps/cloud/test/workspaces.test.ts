import { describe, expect, test } from "bun:test";
import app from "@worker/index";
import { createTestEnv, type TestEnv } from "./d1";
import { accept, call, createProject, invite, mintKey, user } from "./helpers";

/**
 * Workspace "Acme" with projects "api" and "web": an owner, a workspace admin, a workspace member, and a guest who
 * was invited to "api" only. The outsider is in neither.
 */
async function acme() {
  const env = createTestEnv();
  const owner = await user(env, "owner@acme.dev");
  const ws = (await call(env, owner, "POST", "/api/workspaces", { name: "Acme" })).body as { id: string; slug: string };
  await createProject(env, owner, "api", ws.id);
  await createProject(env, owner, "web", ws.id);
  const join = async (email: string, to: string | { workspace: string }, role = "member") => {
    const cookie = await user(env, email);
    const link = await invite(env, owner, to, email, role);
    expect([link.status, (await accept(env, cookie, link.body.id)).status]).toEqual([201, 200]);
    return cookie;
  };
  const admin = await join("admin@acme.dev", { workspace: ws.id }, "admin");
  const member = await join("member@acme.dev", { workspace: ws.id });
  const guest = await join("guest@acme.dev", "api");
  const outsider = await user(env, "outsider@else.dev");
  const userId = (email: string) => (env.sqlite.query('SELECT id FROM "user" WHERE email = ?').get(email) as { id: string }).id;
  return { env, ws, owner, admin, member, guest, outsider, userId };
}

const open = async (env: TestEnv, cookie: string) =>
  (await call(env, cookie, "GET", "/api/projects")).body.projects.map((p: any) => `${p.slug}:${p.role}`).sort();
const statusOf = async (env: TestEnv, cookie: string, slug: string) => (await call(env, cookie, "GET", `/api/projects/${slug}/stats`)).status;

async function withKey(env: TestEnv, key: string, method: string, path: string, body?: unknown) {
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
const pull = async (env: TestEnv, key: string) => (await withKey(env, key, "GET", "/v1/sync/pull")).status;
const leave = (env: TestEnv, cookie: string, organizationId: string) => call(env, cookie, "POST", "/api/auth/organization/leave", { organizationId });

describe("who can open what", () => {
  test("workspace people open every project in it, a project guest only theirs, an outsider none", async () => {
    const { env, ws, owner, admin, member, guest, outsider } = await acme();
    expect(await open(env, owner)).toEqual(["api:owner", "web:owner"]);
    expect(await open(env, admin)).toEqual(["api:admin", "web:admin"]);
    expect(await open(env, member)).toEqual(["api:member", "web:member"]);
    expect(await open(env, guest)).toEqual(["api:member"]);
    expect(await open(env, outsider)).toEqual([]);

    // The guest cannot reach the sibling project by any route, nor the workspace itself.
    expect(await statusOf(env, guest, "web")).toBe(404);
    expect((await call(env, guest, "POST", "/api/projects/web/keys", { label: "x" })).status).toBe(404);
    expect((await call(env, guest, "GET", "/api/projects")).body.workspaces).toEqual([]);
    expect((await call(env, guest, "GET", `/api/workspaces/${ws.id}/invitations`)).status).toBe(404);
    expect((await call(env, guest, "GET", `/api/auth/organization/list-members?organizationId=${ws.id}`)).status).toBe(403);
    expect((await call(env, guest, "POST", "/api/projects", { name: "x", slug: "x", workspace_id: ws.id })).status).toBe(404);
    expect((await call(env, guest, "POST", "/api/oauth/project", { project_id: (await createProject(env, owner, "late", ws.id)).id })).status).toBe(404);

    // A project made later is open to the workspace at once, and still closed to the guest.
    expect(await statusOf(env, member, "late")).toBe(200);
    expect(await statusOf(env, guest, "late")).toBe(404);
  });

  test("the higher of the workspace and project role wins, and the member list says where access comes from", async () => {
    const { env, owner, member } = await acme();
    const link = await invite(env, owner, "api", "member@acme.dev", "admin");
    expect((await accept(env, member, link.body.id)).body).toMatchObject({ slug: "api", role: "admin" });
    expect(await open(env, member)).toEqual(["api:admin", "web:member"]);
    const { members } = (await call(env, member, "GET", "/api/projects/api/members")).body;
    expect(members.map((m: any) => [m.name, m.role, m.project_role, m.workspace_role])).toEqual([
      ["guest", "member", "member", null],
      ["member", "admin", "admin", "member"],
      ["owner", "owner", "owner", "owner"],
      ["admin", "admin", null, "admin"],
    ]);
  });

  test("roles in one workspace mean nothing in another", async () => {
    const { env, ws, outsider } = await acme();
    const other = (await call(env, outsider, "POST", "/api/workspaces", { name: "Other" })).body;
    expect((await invite(env, outsider, { workspace: ws.id }, "x@x.dev")).status).toBe(404);
    expect((await invite(env, outsider, { workspace: other.id }, "x@x.dev")).status).toBe(201);
    expect((await call(env, outsider, "POST", "/api/projects", { name: "x", slug: "api" })).status).toBe(409);
  });
});

describe("losing access", () => {
  test("leaving the workspace stops keys for every project in it, including projects that person created", async () => {
    const { env, ws, member } = await acme();
    await createProject(env, member, "mine", ws.id);
    const keys = await Promise.all(["api", "web", "mine"].map((slug) => mintKey(env, member, slug)));
    expect(await Promise.all(keys.map((k) => pull(env, k)))).toEqual([200, 200, 200]);
    expect((await leave(env, member, ws.id)).status).toBe(200);
    expect(await Promise.all(keys.map((k) => pull(env, k)))).toEqual([401, 401, 401]);
    expect(await open(env, member)).toEqual([]);
  });

  test("someone who was also invited to a project directly keeps that one", async () => {
    const { env, ws, owner, guest } = await acme();
    const link = await invite(env, owner, { workspace: ws.id }, "guest@acme.dev");
    expect((await accept(env, guest, link.body.id)).status).toBe(200);
    const [api, web] = [await mintKey(env, guest, "api"), await mintKey(env, guest, "web")];
    expect((await call(env, owner, "POST", "/api/auth/organization/remove-member", { memberIdOrEmail: "guest@acme.dev", organizationId: ws.id })).status).toBe(200);
    expect([await pull(env, api), await pull(env, web)]).toEqual([200, 401]);
  });

  test("a guest removed from the project loses it; workspace people cannot be removed from one project", async () => {
    const { env, owner, guest, userId } = await acme();
    const key = await mintKey(env, guest, "api");
    expect((await call(env, owner, "DELETE", `/api/projects/api/members/${userId("guest@acme.dev")}`)).status).toBe(200);
    expect(await pull(env, key)).toBe(401);
    expect((await call(env, owner, "DELETE", `/api/projects/api/members/${userId("member@acme.dev")}`)).status).toBe(404);
  });
});

describe("workspace invitations", () => {
  test("follow owner > admin > member, and open the whole workspace once", async () => {
    const { env, ws, owner, admin, member, outsider } = await acme();
    const to = { workspace: ws.id };
    expect((await invite(env, member, to, "a@x.dev")).status).toBe(403);
    expect((await invite(env, admin, to, "a@x.dev", "owner")).status).toBe(403);
    const link = await invite(env, admin, to, "a@x.dev");
    expect((await call(env, outsider, "GET", `/api/invitations/${link.body.id}`)).body).toMatchObject({ workspace_name: "Acme", project_name: null, usable: true });
    expect((await accept(env, outsider, link.body.id)).body).toEqual({ workspace_id: ws.id, slug: null, role: "member" });
    expect((await accept(env, member, link.body.id)).status).toBe(409);
    expect(await open(env, outsider)).toEqual(["api:member", "web:member"]);

    // Project links are listed on the project, workspace links on the workspace.
    const joined = async (path: string) => (await call(env, owner, "GET", `${path}/invitations`)).body.joined.map((i: any) => i.joined_email).sort();
    expect(await joined("/api/projects/api")).toEqual(["guest@acme.dev"]);
    expect(await joined(`/api/workspaces/${ws.id}`)).toEqual(["admin@acme.dev", "member@acme.dev", "outsider@else.dev"]);
  });

  test("a project admin who is not in the workspace cannot revoke its links", async () => {
    const { env, ws, owner, guest, userId } = await acme();
    await call(env, owner, "PATCH", `/api/projects/api/members/${userId("guest@acme.dev")}`, { role: "admin" });
    const workspaceLink = await invite(env, owner, { workspace: ws.id }, "a@x.dev");
    const projectLink = await invite(env, guest, "api", "b@x.dev");
    expect((await call(env, guest, "DELETE", `/api/invitations/${workspaceLink.body.id}`)).status).toBe(404);
    expect((await call(env, guest, "DELETE", `/api/invitations/${projectLink.body.id}`)).status).toBe(200);
  });
});

describe("moving and deleting", () => {
  test("moving a project hands it to the new workspace and keeps direct members, keys and data", async () => {
    const { env, ws, owner, member, guest, outsider } = await acme();
    const pending = await invite(env, owner, "api", "late@x.dev");
    const [ownerKey, memberKey, guestKey] = [await mintKey(env, owner, "api"), await mintKey(env, member, "api"), await mintKey(env, guest, "api")];
    const other = (await call(env, outsider, "POST", "/api/workspaces", { name: "Other" })).body;
    const move = (cookie: string, workspace_id: string) => call(env, cookie, "POST", "/api/projects/api/move", { workspace_id });
    expect((await move(owner, other.id)).status).toBe(404);
    const second = (await call(env, owner, "POST", "/api/workspaces", { name: "Second" })).body;
    expect((await move(member, second.id)).status).toBe(403);
    expect((await move(guest, second.id)).status).toBe(403);
    expect((await move(owner, second.id)).status).toBe(200);
    expect([await pull(env, ownerKey), await pull(env, memberKey), await pull(env, guestKey)]).toEqual([200, 401, 200]);
    expect((await accept(env, outsider, pending.body.id)).body).toMatchObject({ slug: "api", workspace_id: second.id });
    expect(await open(env, member)).toEqual(["web:member"]);
    expect((await call(env, owner, "GET", "/api/projects")).body.projects.find((p: any) => p.slug === "web").workspace_id).toBe(ws.id);
  });

  test("a member cannot take a project they created out of the workspace", async () => {
    const { env, ws, member } = await acme();
    await createProject(env, member, "mine", ws.id);
    const own = (await call(env, member, "POST", "/api/workspaces", { name: "Mine" })).body;
    expect((await call(env, member, "POST", "/api/projects/mine/move", { workspace_id: own.id })).status).toBe(403);
  });

  test("a workspace with projects cannot be deleted", async () => {
    const { env, ws, owner } = await acme();
    const del = (id: string) => call(env, owner, "POST", "/api/auth/organization/delete", { organizationId: id });
    expect(await del(ws.id)).toMatchObject({ status: 409, body: { message: "This workspace still has projects. Move or delete them first." } });
    expect(await open(env, owner)).toEqual(["api:owner", "web:owner"]);
    const empty = (await call(env, owner, "POST", "/api/workspaces", { name: "Empty" })).body;
    expect((await del(empty.id)).status).toBe(200);
  });
});

describe("sieve link", () => {
  async function linker(env: TestEnv, cookie: string) {
    const { key } = (await call(env, cookie, "POST", "/api/account-keys", { label: "laptop" })).body;
    return (body: object) => withKey(env, key, "POST", "/v1/account/projects", { repo_id: "app-1a2b3c4d", name: "app", label: "laptop", ...body });
  }

  test("an older CLI creates in the personal workspace, never in the team's", async () => {
    const { env, member, owner } = await acme();
    const link = await linker(env, member);
    expect((await link({})).body).toMatchObject({ created: true, project: { name: "app", workspace: "member's workspace" } });
    expect((await call(env, owner, "GET", "/api/projects")).body.projects.some((p: any) => p.name === "app")).toBe(false);
  });

  test("a newer CLI gets the choices, then creates in the chosen workspace, where teammates find it", async () => {
    const { env, ws, member, admin, guest } = await acme();
    const link = await linker(env, member);
    const asked = await link({ ask_workspace: true });
    expect(asked).toMatchObject({ status: 409, body: { workspaces: [{ slug: "personal" }, { slug: ws.slug, name: "Acme" }] } });
    expect(env.sqlite.query("SELECT count(*) AS n FROM project_repos").get()).toEqual({ n: 0 });
    const made = await link({ workspace: "acme", ask_workspace: true });
    expect(made).toMatchObject({ status: 201, body: { created: true, project: { workspace: "Acme", role: "owner" } } });
    const teammate = await (await linker(env, admin))({ ask_workspace: true });
    expect(teammate).toMatchObject({ status: 200, body: { created: false, project: { slug: made.body.project.slug } } });
    expect((await link({ workspace: "personal" })).body).toMatchObject({ created: true, project: { workspace: "member's workspace" } });
    expect((await link({ workspace: "nope" })).status).toBe(404);

    // The guest is in no workspace: nothing to ask, and the team's project for this repo stays out of reach.
    const own = await (await linker(env, guest))({ ask_workspace: true });
    expect(own.body).toMatchObject({ created: true, project: { workspace: "guest's workspace" } });
    expect((await (await linker(env, guest))({ workspace: "Acme" })).status).toBe(404);
  });
});
