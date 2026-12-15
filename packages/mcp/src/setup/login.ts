import { spawn } from "node:child_process";
import { hostname } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import {
  type Credentials,
  type Link,
  readCredentials,
  readLink,
  removeCredentials,
  removeLink,
  sameOrigin,
  writeCredentials,
  writeLink,
} from "../auth/credentials";
import { projectIdentity } from "../paths";

export const CLI_CLIENT_ID = "sieve-cli";
const DEVICE_GRANT = "urn:ietf:params:oauth:grant-type:device_code";
const REQUEST_TIMEOUT_MS = 10_000;
const machineLabel = () => `sieve CLI on ${hostname()}`;

export interface CloudProject {
  slug: string;
  name: string;
  role: string;
  /** Workspace name; absent from clouds deployed before workspaces. */
  workspace?: string;
}

/** The new project could go to several workspaces; nothing was created. Call `link` again with one `slug` as `workspace`. */
export class WorkspaceNeeded extends Error {
  constructor(readonly choices: Array<{ slug: string; name: string }>) {
    super(`choose where the new project goes: pass --workspace with one of ${choices.map((w) => w.slug).join(", ")}`);
  }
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
    const child = spawn(cmd[0]!, cmd.slice(1), { stdio: "ignore", detached: true, windowsHide: true });
    child.on("error", () => {});
    child.unref();
  } catch {}
}

/**
 * `sieve login`: RFC 8628 device flow against the cloud's better-auth. The session token it yields only mints an
 * account key for this machine and is then signed out; the account key is what gets stored.
 */
export async function login(cloudUrl: string, io: { show(code: string, url: string): void; sleep?: (ms: number) => Promise<void> }): Promise<Credentials> {
  const sleep = io.sleep ?? ((ms: number) => delay(ms));
  const start = await call(cloudUrl, "/api/auth/device/code", { body: { client_id: CLI_CLIENT_ID } });
  if (start.status !== 200) throw new Error(`could not start a login: ${message(start)}`);
  const { device_code, user_code } = start.body as { device_code: string; user_code: string };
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

  let minted: { status: number; body: any };
  try {
    minted = await call(cloudUrl, "/api/account-keys", { body: { label: machineLabel() }, token });
    if (minted.status !== 201) throw new Error(`could not create an account key: ${message(minted)}`);
  } finally {
    await call(cloudUrl, "/api/auth/sign-out", { body: {}, token }).catch(() => {});
  }
  const who = await call(cloudUrl, "/v1/account", { token: minted.body.key });
  if (who.status !== 200) throw new Error(`login worked but the account could not be read: ${message(who)}`);

  // A repeat login keeps the project keys for the same cloud and replaces the old account key.
  const previous = readCredentials();
  const same = previous !== null && sameOrigin(previous.cloud_url, cloudUrl);
  if (same) await call(cloudUrl, "/v1/account/key", { method: "DELETE", token: previous.account_key }).catch(() => {});
  const creds: Credentials = {
    cloud_url: cloudUrl,
    account_key: minted.body.key,
    account_key_id: minted.body.id,
    user: { name: who.body.user.name, email: who.body.user.email },
    created_at: Date.now(),
    projects: same ? previous.projects : {},
  };
  writeCredentials(creds);
  return creds;
}

const requireLogin = (): Credentials => {
  const creds = readCredentials();
  if (!creds) throw new Error("not logged in; run sieve login");
  return creds;
};

/** `sieve whoami`: asks the cloud, so a revoked key shows up as such. */
export async function whoami(realRoot: string): Promise<string> {
  const creds = readCredentials();
  if (!creds) return "Not logged in. Run sieve login.";
  const host = new URL(creds.cloud_url).host;
  const r = await call(creds.cloud_url, "/v1/account", { token: creds.account_key });
  if (r.status === 401) return `The stored login for ${host} was revoked. Run sieve login.`;
  if (r.status !== 200) throw new Error(`could not reach ${host}: ${message(r)}`);
  const projects = r.body.projects as CloudProject[];
  const current = readLink(realRoot);
  const here = current
    ? `This folder syncs with project ${current.project_id}${sameOrigin(current.cloud_url, creds.cloud_url) ? "" : ` on ${new URL(current.cloud_url).host}`}.`
    : "This folder is not linked; run sieve link to sync it.";
  return [
    `Logged in to ${host} as ${r.body.user.name} <${r.body.user.email}>.`,
    projects.length ? `Projects: ${projects.map((p) => `${p.slug} (${p.role})`).join(", ")}` : "No projects yet.",
    here,
  ].join("\n");
}

/** The repo a folder belongs to: its index id, the same for every worktree and clone of one repo. */
export function repoOf(realRoot: string): { repo_id: string; name: string } {
  const identity = projectIdentity(realRoot);
  if (identity.kind !== "commit") {
    throw new Error("this folder has no git commit yet, so it has no stable repo id; commit once, or pass --project <slug>");
  }
  return { repo_id: identity.id, name: identity.id.replace(/-[0-9a-f]{8}$/, "") };
}

/**
 * `sieve link`: by default finds the user's project for this repo (an invited teammate gets the shared one) or
 * creates one they own; `project` picks a project by slug instead. `workspace` (id, name or "personal") says where a new
 * project goes; without it, WorkspaceNeeded is thrown when the user is in more than their personal workspace. Stores a project key for this machine.
 */
export async function link(realRoot: string, opts: { project?: string; name?: string; workspace?: string } = {}): Promise<{ created: boolean; project: CloudProject }> {
  const creds = requireLogin();
  const target = opts.project ? { slug: opts.project, name: opts.name } : { ...repoOf(realRoot), ...(opts.name ? { name: opts.name } : {}) };
  const r = await call(creds.cloud_url, "/v1/account/projects", {
    body: { ...target, label: machineLabel(), ...(opts.workspace ? { workspace: opts.workspace } : { ask_workspace: true }) },
    token: creds.account_key,
  });
  if (r.status === 401) throw new Error("the stored login was revoked; run sieve login");
  if (r.status === 409 && Array.isArray(r.body?.workspaces)) throw new WorkspaceNeeded(r.body.workspaces);
  if (r.status !== 200 && r.status !== 201) throw new Error(message(r));
  const project = r.body.project as CloudProject;
  const old = creds.projects[project.slug];
  if (old) await call(creds.cloud_url, "/v1/key", { method: "DELETE", token: old.api_key }).catch(() => {});
  creds.projects[project.slug] = { api_key: r.body.key, key_id: r.body.key_id, name: project.name };
  writeCredentials(creds);
  writeLink(realRoot, { cloud_url: creds.cloud_url, project_id: project.slug } satisfies Link);
  return { created: r.body.created, project };
}

/** `sieve unlink`: this project stops syncing; the project key stays stored for a later `sieve link`. */
export function unlink(realRoot: string): string {
  const current = readLink(realRoot);
  if (!current) return "This folder is not linked.";
  removeLink(realRoot);
  return `Unlinked from project ${current.project_id}. Local data stays; the cloud project is unchanged.`;
}

/** `sieve logout`: revokes the account key and every stored project key (best effort), then forgets them. */
export async function logout(): Promise<string> {
  const creds = readCredentials();
  if (!creds) return "Not logged in.";
  const results = await Promise.allSettled([
    call(creds.cloud_url, "/v1/account/key", { method: "DELETE", token: creds.account_key }),
    ...Object.values(creds.projects).map((p) => call(creds.cloud_url, "/v1/key", { method: "DELETE", token: p.api_key })),
  ]);
  const failed = results.filter((r) => r.status === "rejected" || (r.value.status !== 200 && r.value.status !== 401)).length;
  removeCredentials();
  const note = failed ? ` ${failed} key(s) could not be revoked on the server; revoke them in the console (Profile and Settings).` : "";
  return `Logged out of ${new URL(creds.cloud_url).host}.${note}`;
}
