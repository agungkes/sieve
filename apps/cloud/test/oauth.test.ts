import { describe, expect, test } from "bun:test";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import app from "@worker/index";
import { createTestEnv, type TestEnv } from "./d1";
import { addKey, call, createProject, ORIGIN, user } from "./helpers";

// A CIMD client: its client_id is the URL of its metadata document, served here by a test double.
const CLIENT_ID = "https://client.test/oauth/metadata.json";
const REDIRECT_URI = "http://127.0.0.1:33418/callback";
const RESOURCE = `${ORIGIN}/mcp`;
const METADATA = {
  client_id: CLIENT_ID,
  client_name: "Test MCP Client",
  client_uri: "https://client.test",
  redirect_uris: [REDIRECT_URI],
  token_endpoint_auth_method: "none",
  grant_types: ["authorization_code", "refresh_token"],
  response_types: ["code"],
};

function oauthEnv(): TestEnv {
  return createTestEnv({
    CIMD_FETCH: async (input) => (new Request(input).url === CLIENT_ID ? Response.json(METADATA) : new Response("not found", { status: 404 })),
  });
}

/** The signed query on a page URL, as the console forwards it (src/client/lib/oauth.ts). */
function signedQuery(url: string): string {
  const params = new URL(url, ORIGIN).searchParams;
  const signed = new Set(params.getAll("ba_param"));
  return new URLSearchParams([...params].filter(([key]) => key === "sig" || key === "ba_param" || signed.has(key))).toString();
}

const raw = (env: TestEnv, path: string, init: RequestInit = {}) => app.fetch(new Request(ORIGIN + path, init), env);

async function pkce() {
  const verifier = crypto.randomUUID() + crypto.randomUUID();
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return { verifier, challenge: Buffer.from(digest).toString("base64url") };
}

/** GET /oauth2/authorize as the browser the MCP client opened; returns where better-auth sends it. */
async function authorize(env: TestEnv, cookie: string | null, challenge: string): Promise<string> {
  const query = new URLSearchParams({
    response_type: "code",
    client_id: CLIENT_ID,
    redirect_uri: REDIRECT_URI,
    scope: "openid offline_access sieve",
    state: "state-1",
    code_challenge: challenge,
    code_challenge_method: "S256",
    resource: RESOURCE,
  });
  const res = await raw(env, `/api/auth/oauth2/authorize?${query}`, { headers: cookie ? { cookie } : {} });
  expect(res.status).toBe(302);
  return res.headers.get("location")!;
}

/** The project page: activate the project, then continue the authorization. */
async function pickProject(env: TestEnv, cookie: string, pageUrl: string, projectId: string): Promise<string> {
  expect((await call(env, cookie, "POST", "/api/auth/organization/set-active", { organizationId: projectId })).status).toBe(200);
  const next = await call(env, cookie, "POST", "/api/auth/oauth2/continue", { postLogin: true, oauth_query: signedQuery(pageUrl) });
  expect(next.status).toBe(200);
  return next.body.url;
}

async function approve(env: TestEnv, cookie: string, consentUrl: string): Promise<string> {
  const res = await call(env, cookie, "POST", "/api/auth/oauth2/consent", { accept: true, oauth_query: signedQuery(consentUrl) });
  expect(res.status).toBe(200);
  const back = new URL(res.body.url);
  expect(back.origin + back.pathname).toBe(REDIRECT_URI);
  expect(back.searchParams.get("state")).toBe("state-1");
  return back.searchParams.get("code")!;
}

async function token(env: TestEnv, params: Record<string, string>) {
  const res = await raw(env, "/api/auth/oauth2/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: CLIENT_ID, resource: RESOURCE, ...params }),
  });
  return { status: res.status, body: (await res.json()) as { access_token: string; refresh_token?: string; scope: string } };
}

const claims = (jwt: string) => JSON.parse(Buffer.from(jwt.split(".")[1]!, "base64url").toString()) as Record<string, unknown>;

const projectId = (env: TestEnv, slug: string) => (env.sqlite.query("SELECT id FROM organization WHERE slug = ?").get(slug) as { id: string }).id;

async function mcpClient(env: TestEnv, accessToken: string) {
  const transport = new StreamableHTTPClientTransport(new URL(RESOURCE), {
    fetch: async (url, init) => app.fetch(new Request(url, init), env),
    requestInit: { headers: { authorization: `Bearer ${accessToken}` } },
  });
  const client = new Client({ name: "oauth-test", version: "0" });
  await client.connect(transport);
  return client;
}

/** Runs the whole browser leg for a signed-in user and returns an access token for `slug`. */
async function grant(env: TestEnv, cookie: string, slug: string) {
  const { verifier, challenge } = await pkce();
  const projectPage = await authorize(env, cookie, challenge);
  const consentPage = await pickProject(env, cookie, projectPage, projectId(env, slug));
  const code = await approve(env, cookie, consentPage);
  return token(env, { grant_type: "authorization_code", code, redirect_uri: REDIRECT_URI, code_verifier: verifier });
}

describe("OAuth on /mcp (CIMD client, authorization code + PKCE)", () => {
  test("sign-in resumes the authorization, then project pick, consent, token and tools/list", async () => {
    const env = oauthEnv();
    await user(env, "dev@oauth.test");
    const owner = (await call(env, null, "POST", "/api/auth/sign-in/email", { email: "dev@oauth.test", password: "correct horse battery" })).cookie!;
    await createProject(env, owner, "alpha");
    await createProject(env, owner, "beta");

    const { verifier, challenge } = await pkce();
    const signInPage = await authorize(env, null, challenge);
    expect(signInPage).toStartWith("/sign-in?");
    expect(new URL(signInPage, ORIGIN).searchParams.get("sig")).toBeTruthy();

    // The console's sign-in form forwards the signed query; better-auth answers with the next step.
    const signIn = await call(env, null, "POST", "/api/auth/sign-in/email", {
      email: "dev@oauth.test",
      password: "correct horse battery",
      oauth_query: signedQuery(signInPage),
    });
    expect(signIn.status).toBe(200);
    expect(signIn.body.redirect).toBe(true);
    expect(signIn.body.url).toStartWith("/oauth/project?");
    const cookie = signIn.cookie!;

    const consentPage = await pickProject(env, cookie, signIn.body.url, projectId(env, "alpha"));
    expect(consentPage).toStartWith("/oauth/consent?");
    const client = await call(env, cookie, "GET", `/api/auth/oauth2/public-client?client_id=${encodeURIComponent(CLIENT_ID)}`);
    expect(client.body).toMatchObject({ client_id: CLIENT_ID, client_name: "Test MCP Client", client_uri: "https://client.test" });

    const code = await approve(env, cookie, consentPage);
    const issued = await token(env, { grant_type: "authorization_code", code, redirect_uri: REDIRECT_URI, code_verifier: verifier });
    expect(issued.status).toBe(200);
    expect(issued.body.refresh_token).toBeTruthy();
    expect(claims(issued.body.access_token)).toMatchObject({ aud: expect.arrayContaining([RESOURCE]), sieve_project: projectId(env, "alpha"), azp: CLIENT_ID });

    const mcp = await mcpClient(env, issued.body.access_token);
    expect((await mcp.listTools()).tools).toHaveLength(5);
    const stats = (await mcp.callTool({ name: "sieve_stats", arguments: {} })) as { content: Array<{ text: string }> };
    expect(stats.content[0]!.text).toContain("project alpha");

    // A refreshed token keeps the project.
    const refreshed = await token(env, { grant_type: "refresh_token", refresh_token: issued.body.refresh_token! });
    expect(refreshed.status).toBe(200);
    expect(claims(refreshed.body.access_token).sieve_project).toBe(projectId(env, "alpha"));
  });

  test("consent is stored per project; Choose another on the consent page switches project", async () => {
    const env = oauthEnv();
    const cookie = await user(env, "two@oauth.test");
    await createProject(env, cookie, "alpha");
    await createProject(env, cookie, "beta");
    expect(claims((await grant(env, cookie, "alpha")).body.access_token).sieve_project).toBe(projectId(env, "alpha"));

    // With several projects the picker shows again; alpha already has consent, so the code comes back directly.
    const { challenge } = await pkce();
    const projectPage = await authorize(env, cookie, challenge);
    expect(projectPage).toStartWith("/oauth/project?");
    const again = await pickProject(env, cookie, projectPage, projectId(env, "alpha"));
    expect(again).toStartWith(`${REDIRECT_URI}?code=`);

    // beta has no consent yet, so its consent page shows; "Choose another" reuses that page's signed query on the
    // picker, and switching back to alpha (already approved) returns the code.
    const consentPage = await pickProject(env, cookie, await authorize(env, cookie, challenge), projectId(env, "beta"));
    expect(consentPage).toStartWith("/oauth/consent?");
    const switched = await pickProject(env, cookie, consentPage, projectId(env, "alpha"));
    expect(switched).toStartWith(`${REDIRECT_URI}?code=`);
  });

  test("a user with no project is sent to the picker, and continuing without a membership stays there", async () => {
    const env = oauthEnv();
    const cookie = await user(env, "none@oauth.test");
    const { challenge } = await pkce();
    const page = await authorize(env, cookie, challenge);
    expect(page).toStartWith("/oauth/project?");
    const next = await call(env, cookie, "POST", "/api/auth/oauth2/continue", { postLogin: true, oauth_query: signedQuery(page) });
    expect(next.body.url).toStartWith("/oauth/project?");
  });

  test("removal from the project or a ban cuts the token off on the next request", async () => {
    const env = oauthEnv();
    const owner = await user(env, "owner@oauth.test");
    const org = await createProject(env, owner, "shared");
    const mate = await user(env, "mate@oauth.test");
    const inv = await call(env, owner, "POST", "/api/auth/organization/invite-member", { email: "mate@oauth.test", role: "member", organizationId: org.id });
    expect((await call(env, mate, "POST", `/api/invitations/${inv.body.id}/accept`)).status).toBe(200);

    const { access_token } = (await grant(env, mate, "shared")).body;
    const rpc = (accessToken: string) =>
      raw(env, "/mcp", {
        method: "POST",
        headers: { authorization: `Bearer ${accessToken}`, "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
      });
    expect((await rpc(access_token)).status).toBe(200);

    const mateId = (env.sqlite.query(`SELECT id FROM "user" WHERE email = ?`).get("mate@oauth.test") as { id: string }).id;
    env.sqlite.query(`UPDATE "user" SET banned = 1 WHERE id = ?`).run(mateId);
    expect((await rpc(access_token)).status).toBe(403);
    env.sqlite.query(`UPDATE "user" SET banned = 0 WHERE id = ?`).run(mateId);
    expect((await rpc(access_token)).status).toBe(200);

    env.sqlite.query("DELETE FROM member WHERE userId = ?").run(mateId);
    const removed = await rpc(access_token);
    expect(removed.status).toBe(403);
    expect(((await removed.json()) as { error: { message: string } }).error.message).toContain("no longer has access");
  });

  test("no token: 401 with the RFC 9728 challenge, and discovery documents point at this server", async () => {
    const env = oauthEnv();
    const res = await raw(env, "/mcp", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    expect(res.status).toBe(401);
    const challenge = res.headers.get("www-authenticate")!;
    expect(challenge).toStartWith("Bearer ");
    const metadataUrl = /resource_metadata="([^"]+)"/.exec(challenge)![1]!;
    expect(metadataUrl).toBe(`${ORIGIN}/.well-known/oauth-protected-resource/mcp`);

    const prm = (await (await app.fetch(new Request(metadataUrl), env)).json()) as { resource: string; authorization_servers: string[] };
    expect(prm).toMatchObject({ resource: RESOURCE, authorization_servers: [`${ORIGIN}/api/auth`] });
    const as = (await (await raw(env, "/.well-known/oauth-authorization-server/api/auth")).json()) as Record<string, unknown>;
    expect(as).toMatchObject({ issuer: `${ORIGIN}/api/auth`, client_id_metadata_document_supported: true, code_challenge_methods_supported: ["S256"] });
    expect(as.registration_endpoint).toBeUndefined();
    expect((await raw(env, "/.well-known/oauth-protected-resource")).status).toBe(200);
  });

  test("a garbage bearer gets the challenge; project API keys keep their own path", async () => {
    const env = oauthEnv();
    const junk = await raw(env, "/mcp", { method: "POST", headers: { authorization: "Bearer not-a-jwt", "content-type": "application/json" }, body: "{}" });
    expect(junk.status).toBe(401);
    expect(junk.headers.get("www-authenticate")).toContain("invalid_token");

    const unknownKey = await raw(env, "/mcp", { method: "POST", headers: { authorization: "Bearer sk_sieve_nope", "content-type": "application/json" }, body: "{}" });
    expect(unknownKey.status).toBe(401);
    expect(await unknownKey.json()).toEqual({ error: "missing, unknown or revoked API key" });

    const key = await addKey(env, "keyed");
    expect((await (await mcpClient(env, key)).listTools()).tools).toHaveLength(5);
  });

  test("clients cannot be registered or managed over HTTP; only CIMD documents create them", async () => {
    const env = oauthEnv();
    const cookie = await user(env, "admin@oauth.test");
    const created = await call(env, cookie, "POST", "/api/auth/oauth2/create-client", { redirect_uris: ["https://evil.test/cb"], client_name: "x" });
    expect(created.status).toBe(401);
    expect((await call(env, null, "POST", "/api/auth/oauth2/register", { redirect_uris: ["https://evil.test/cb"] })).status).not.toBe(200);
  });
});
