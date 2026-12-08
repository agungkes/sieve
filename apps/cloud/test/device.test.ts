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

test("sieve login: device code, browser approval, then a project API key minted with the session token", async () => {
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

  const listed = await cli(env, "GET", "/api/projects", undefined, token);
  expect(listed.body.projects.map((p: { slug: string }) => p.slug)).toEqual(["alpha", "beta"]);
  const minted = await cli(env, "POST", "/api/projects/beta/keys", { label: "sieve CLI on laptop" }, token);
  expect(minted.status).toBe(201);
  expect(minted.body.key).toStartWith("sk_sieve_");
  expect((await cli(env, "GET", "/v1/sync/pull", undefined, minted.body.key)).status).toBe(200);

  expect((await cli(env, "POST", "/api/auth/sign-out", {}, token)).status).toBe(200);
  expect((await cli(env, "GET", "/api/projects", undefined, token)).status).toBe(401);
  // The key outlives the login session.
  expect((await cli(env, "GET", "/v1/sync/pull", undefined, minted.body.key)).status).toBe(200);
}, 15_000);

test("a cookie request with a bearer header but no trusted Origin mints nothing", async () => {
  const env = createTestEnv();
  const owner = await user(env, "owner2@cli.dev");
  await createProject(env, owner, "gamma");
  const res = await call(env, owner, "POST", "/api/projects/gamma/keys", { label: "x" }, { origin: "https://evil.test", authorization: "Bearer junk" });
  expect([401, 403]).toContain(res.status);
  expect(env.sqlite.query("SELECT count(*) AS n FROM api_keys").get()).toEqual({ n: 0 });
});
