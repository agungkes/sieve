import { expect, test } from "bun:test";
import app from "@worker/index";
import { createTestEnv, type TestEnv } from "./d1";
import { call, createProject, user } from "./helpers";

/** A request as the sieve CLI sends it: no cookies, no Origin. */
async function cli(env: TestEnv, method: string, path: string, body?: unknown, token?: string) {
  const res = await app.fetch(
    new Request(`https://sync.test${path}`, {
      method,
      headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    env,
  );
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

test("sieve login: device code, browser approval, an account key, then whoami and link", async () => {
  const env = createTestEnv();
  const owner = await user(env, "owner@cli.dev");
  await createProject(env, owner, "alpha");
  await createProject(env, owner, "beta");

  expect((await cli(env, "POST", "/api/auth/device/code", { client_id: "someone-else" })).status).toBe(400);
  const start = await cli(env, "POST", "/api/auth/device/code", { client_id: "sieve-cli" });
  expect(start.status).toBe(200);
  const { device_code, user_code, verification_uri } = start.body;
  expect(verification_uri).toContain("/device");

  const poll = () => cli(env, "POST", "/api/auth/device/token", { grant_type: "urn:ietf:params:oauth:grant-type:device_code", device_code, client_id: "sieve-cli" });
  expect((await poll()).body.error).toBe("authorization_pending");

  expect((await call(env, owner, "GET", `/api/auth/device?user_code=${user_code}`)).status).toBe(200);
  expect((await call(env, owner, "POST", "/api/auth/device/approve", { userCode: user_code })).status).toBe(200);

  // The plugin enforces the polling interval, so wait it out before the next poll.
  await Bun.sleep(3100);
  const granted = await poll();
  expect(granted.status).toBe(200);
  const token: string = granted.body.access_token;

  const minted = await cli(env, "POST", "/api/account-keys", { label: "laptop" }, token);
  expect(minted.status).toBe(201);
  const accountKey: string = minted.body.key;
  expect(accountKey).toStartWith("sk_sieve_acct_");
  expect((await cli(env, "POST", "/api/auth/sign-out", {}, token)).status).toBe(200);
  expect((await cli(env, "GET", "/api/projects", undefined, token)).status).toBe(401);

  // An account key is not a project key, and a project key is not an account key.
  expect((await cli(env, "GET", "/v1/sync/pull", undefined, accountKey)).status).toBe(401);
  const who = await cli(env, "GET", "/v1/account", undefined, accountKey);
  expect(who.body.user.email).toBe("owner@cli.dev");
  expect(who.body.projects.map((p: { slug: string }) => p.slug)).toEqual(["alpha", "beta"]);
  // ...nor a console session: account keys cannot reach better-auth or console routes.
  expect((await cli(env, "GET", "/api/projects", undefined, accountKey)).status).toBe(401);

  const joined = await cli(env, "POST", "/v1/account/projects", { slug: "beta", label: "sieve CLI on laptop" }, accountKey);
  expect(joined.status).toBe(200);
  expect(joined.body).toMatchObject({ created: false, project: { slug: "beta", role: "owner" } });
  expect((await cli(env, "GET", "/v1/sync/pull", undefined, joined.body.key)).status).toBe(200);

  const created = await cli(env, "POST", "/v1/account/projects", { slug: "my-repo-1a2b3c4d", name: "my-repo", label: "sieve CLI on laptop" }, accountKey);
  expect(created.status).toBe(201);
  expect(created.body).toMatchObject({ created: true, project: { slug: "my-repo-1a2b3c4d", name: "my-repo", role: "owner" } });
  expect((await cli(env, "GET", "/v1/sync/pull", undefined, created.body.key)).status).toBe(200);

  const stranger = await user(env, "stranger@cli.dev");
  await createProject(env, stranger, "theirs");
  const refused = await cli(env, "POST", "/v1/account/projects", { slug: "theirs", label: "x" }, accountKey);
  expect(refused.status).toBe(403);
  expect(refused.body.error).toContain("ask one of its owners");
  expect((await cli(env, "POST", "/v1/account/projects", { slug: "bad slug!", label: "x" }, accountKey)).status).toBe(400);

  const keys = (await call(env, owner, "GET", "/api/account-keys")).body.keys;
  expect(keys.map((k: { label: string }) => k.label)).toEqual(["laptop"]);
  expect((await cli(env, "DELETE", "/v1/account/key", undefined, accountKey)).status).toBe(200);
  expect((await cli(env, "GET", "/v1/account", undefined, accountKey)).status).toBe(401);
  // Project keys minted through it keep working until revoked themselves.
  expect((await cli(env, "GET", "/v1/sync/pull", undefined, created.body.key)).status).toBe(200);
}, 15_000);

test("a cookie request with a bearer header but no trusted Origin mints nothing", async () => {
  const env = createTestEnv();
  const owner = await user(env, "owner2@cli.dev");
  await createProject(env, owner, "gamma");
  const res = await call(env, owner, "POST", "/api/projects/gamma/keys", { label: "x" }, { origin: "https://evil.test", authorization: "Bearer junk" });
  expect([401, 403]).toContain(res.status);
  expect(env.sqlite.query("SELECT count(*) AS n FROM api_keys").get()).toEqual({ n: 0 });
});

test("link by repo is scoped to the user: invited teammates join the owner's project, others get their own", async () => {
  const env = createTestEnv();
  const accountKey = async (cookie: string) => (await call(env, cookie, "POST", "/api/account-keys", { label: "laptop" })).body.key as string;
  const linkRepo = (key: string) => cli(env, "POST", "/v1/account/projects", { repo_id: "api-1a2b3c4d", name: "api", label: "laptop" }, key);

  const owner = await user(env, "owner3@cli.dev");
  const ownerKey = await accountKey(owner);
  const first = await linkRepo(ownerKey);
  expect(first.status).toBe(201);
  expect(first.body.project).toMatchObject({ name: "api", role: "owner" });
  expect(first.body.project.slug).toMatch(/^api-[a-z0-9]{6}$/);
  expect((await linkRepo(ownerKey)).body).toMatchObject({ created: false, project: { slug: first.body.project.slug } });

  const stranger = await user(env, "stranger3@cli.dev");
  const theirs = await linkRepo(await accountKey(stranger));
  expect(theirs.status).toBe(201);
  expect(theirs.body.project.slug).not.toBe(first.body.project.slug);

  const teammate = await user(env, "mate3@cli.dev");
  const org = env.sqlite.query("SELECT id FROM organization WHERE slug = ?").get(first.body.project.slug) as { id: string };
  const inv = await call(env, owner, "POST", "/api/auth/organization/invite-member", { email: "mate3@cli.dev", role: "member", organizationId: org.id });
  expect((await call(env, teammate, "POST", `/api/invitations/${inv.body.id}/accept`)).status).toBe(200);
  const shared = await linkRepo(await accountKey(teammate));
  expect(shared.body).toMatchObject({ created: false, project: { slug: first.body.project.slug, role: "member" } });

  expect((await cli(env, "POST", "/v1/account/projects", { label: "x" }, ownerKey)).status).toBe(400);
});
