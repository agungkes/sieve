import { hostname } from "node:os";
import { type Credentials, readCredentials, removeCredentials, writeCredentials } from "../auth/credentials";

export const CLI_CLIENT_ID = "sieve-cli";
const DEVICE_GRANT = "urn:ietf:params:oauth:grant-type:device_code";
const REQUEST_TIMEOUT_MS = 10_000;

export interface Project {
  slug: string;
  name: string;
  role: string;
}

export interface LoginIo {
  /** Shows the code and URL; the default prints them and tries to open a browser. */
  show(code: string, url: string): void;
  /** Picks one project when the account has several. */
  choose(projects: Project[]): Promise<Project>;
  sleep?: (ms: number) => Promise<void>;
}

async function call(base: string, path: string, init: { method?: string; body?: unknown; token?: string } = {}): Promise<{ status: number; body: any }> {
  const res = await fetch(new URL(path, base), {
    method: init.method ?? (init.body === undefined ? "GET" : "POST"),
    headers: {
      accept: "application/json",
      "user-agent": "sieve-cli",
      ...(init.body === undefined ? {} : { "content-type": "application/json" }),
      ...(init.token ? { authorization: `Bearer ${init.token}` } : {}),
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  const text = await res.text();
  let body: any = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = { error: text.slice(0, 200) };
  }
  return { status: res.status, body };
}

const message = (r: { status: number; body: any }) => r.body?.error_description ?? r.body?.message ?? r.body?.error ?? `HTTP ${r.status}`;

/** Opens `url` in the default browser; failure is fine, the URL is printed too. */
export function openBrowser(url: string): void {
  const cmd =
    process.platform === "darwin" ? ["open", url] : process.platform === "win32" ? ["cmd", "/c", "start", "", url] : ["xdg-open", url];
  try {
    Bun.spawn(cmd, { stdout: "ignore", stderr: "ignore", stdin: "ignore" }).unref();
  } catch {}
}

/**
 * `sieve login`: RFC 8628 device flow against the cloud's better-auth. The session token it yields is used only to
 * list projects and mint one API key for this machine, then signed out; the key is what gets stored.
 */
export async function login(cloudUrl: string, io: LoginIo): Promise<Credentials> {
  const sleep = io.sleep ?? Bun.sleep;
  const start = await call(cloudUrl, "/api/auth/device/code", { body: { client_id: CLI_CLIENT_ID } });
  if (start.status !== 200) throw new Error(`could not start a login: ${message(start)}`);
  const { device_code, user_code } = start.body as { device_code: string; user_code: string; verification_uri: string };
  const verify = new URL(start.body.verification_uri_complete ?? start.body.verification_uri, cloudUrl);
  verify.searchParams.set("user_code", user_code);
  io.show(user_code, verify.href);

  let interval = (Number(start.body.interval) || 5) * 1000;
  const deadline = Date.now() + (Number(start.body.expires_in) || 600) * 1000;
  let token: string | undefined;
  while (!token) {
    if (Date.now() > deadline) throw new Error("the login code expired; run sieve login again");
    await sleep(interval);
    const r = await call(cloudUrl, "/api/auth/device/token", { body: { grant_type: DEVICE_GRANT, device_code, client_id: CLI_CLIENT_ID } });
    if (r.status === 200 && r.body?.access_token) token = r.body.access_token;
    else if (r.body?.error === "authorization_pending") continue;
    else if (r.body?.error === "slow_down") interval += 5000;
    else if (r.body?.error === "access_denied") throw new Error("the login was denied in the browser");
    else if (r.body?.error === "expired_token") throw new Error("the login code expired; run sieve login again");
    else throw new Error(`login failed: ${message(r)}`);
  }

  try {
    const listed = await call(cloudUrl, "/api/projects", { token });
    if (listed.status !== 200) throw new Error(`could not list your projects: ${message(listed)}`);
    const projects = listed.body.projects as Project[];
    if (!projects.length) throw new Error(`your account has no project yet; create one at ${new URL("/projects", cloudUrl).href} and run sieve login again`);
    const project = projects.length === 1 ? projects[0]! : await io.choose(projects);
    const slug = encodeURIComponent(project.slug);
    const minted = await call(cloudUrl, `/api/projects/${slug}/keys`, { body: { label: `sieve CLI on ${hostname()}` }, token });
    if (minted.status !== 201) throw new Error(`could not create an API key: ${message(minted)}`);
    // A repeat login on this machine replaces its old key instead of leaving it active.
    const previous = readCredentials();
    if (previous?.key_id && new URL(previous.cloud_url).origin === new URL(cloudUrl).origin) {
      await call(cloudUrl, `/api/projects/${encodeURIComponent(previous.project_id)}/keys/${encodeURIComponent(previous.key_id)}`, { method: "DELETE", token }).catch(() => {});
    }
    const creds: Credentials = {
      cloud_url: cloudUrl,
      project_id: project.slug,
      project_name: project.name,
      api_key: minted.body.key,
      key_id: minted.body.id,
      created_at: Date.now(),
    };
    writeCredentials(creds);
    return creds;
  } finally {
    await call(cloudUrl, "/api/auth/sign-out", { body: {}, token }).catch(() => {});
  }
}

/** `sieve logout`: revokes the stored key on the server (best effort) and deletes it locally. */
export async function logout(): Promise<string> {
  const creds = readCredentials();
  if (!creds) return "Not logged in.";
  let note = "";
  try {
    const r = await call(creds.cloud_url, "/v1/key", { method: "DELETE", token: creds.api_key });
    if (r.status !== 200 && r.status !== 401) note = ` The server did not revoke the key (${message(r)}); revoke it in the console under Settings.`;
  } catch {
    note = ` The server could not be reached, so the key is still active; revoke it in the console under Settings.`;
  }
  removeCredentials();
  return `Logged out of ${new URL(creds.cloud_url).host} (project ${creds.project_id}).${note}`;
}
