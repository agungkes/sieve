import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { projectDataDir, sieveHome } from "../paths";

export interface ProjectKey {
  api_key: string;
  key_id: string;
  name: string;
}

/**
 * What `sieve login` stores: an account key for one cloud (whoami, link) and the project keys `sieve link` minted,
 * by project slug. Every key is per machine and revocable in the console.
 */
export interface Credentials {
  cloud_url: string;
  account_key: string;
  account_key_id: string;
  user: { name: string; email: string };
  created_at: number;
  projects: Record<string, ProjectKey>;
}

/** Which cloud project a local project syncs with. Lives next to its index, so worktrees and clones share it. */
export interface Link {
  cloud_url: string;
  project_id: string;
}

export const credentialsPath = () => join(sieveHome(), "credentials.json");
const linkPath = (realRoot: string) => join(projectDataDir(realRoot), "cloud.json");

const readJsonFile = <T>(file: string): T | null => {
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, "utf8")) as T;
  } catch {
    return null;
  }
};

export function readCredentials(): Credentials | null {
  const c = readJsonFile<Partial<Credentials>>(credentialsPath());
  if (typeof c?.cloud_url !== "string" || typeof c.account_key !== "string" || !c.account_key.startsWith("sk_sieve_acct_")) return null;
  return { ...(c as Credentials), projects: c.projects ?? {} };
}

/** Owner-only file (0600 in a 0700 directory), like gh and wrangler keep their tokens. */
export function writeCredentials(c: Credentials): void {
  mkdirSync(sieveHome(), { recursive: true, mode: 0o700 });
  const file = credentialsPath();
  writeFileSync(file, `${JSON.stringify(c, null, 2)}\n`, { mode: 0o600 });
  chmodSync(file, 0o600);
}

export const removeCredentials = () => rmSync(credentialsPath(), { force: true });

export const readLink = (realRoot: string): Link | null => {
  const link = readJsonFile<Partial<Link>>(linkPath(realRoot));
  return typeof link?.cloud_url === "string" && typeof link.project_id === "string" ? (link as Link) : null;
};

export function writeLink(realRoot: string, link: Link): void {
  mkdirSync(projectDataDir(realRoot), { recursive: true, mode: 0o700 });
  writeFileSync(linkPath(realRoot), `${JSON.stringify(link, null, 2)}\n`);
}

export const removeLink = (realRoot: string) => rmSync(linkPath(realRoot), { force: true });

export const sameOrigin = (a: string, b: string) => {
  try {
    return new URL(a).origin === new URL(b).origin;
  } catch {
    return false;
  }
};

/**
 * Cloud URL, key and project for a session in `realRoot`. Explicit env wins; otherwise a `sieve link` for this
 * project supplies them from the login. A stored key is only ever sent to the cloud it was minted for, and an
 * unexpanded `${SIEVE_API_KEY}` reference counts as unset.
 */
export function cloudAuth(env: Record<string, string | undefined>, realRoot?: string): { url?: string; key?: string; projectId?: string } {
  const set = (v: string | undefined) => (v?.trim() && !v.trim().startsWith("${") ? v.trim() : undefined);
  const link = realRoot ? readLink(realRoot) : null;
  const creds = link ? readCredentials() : null;
  const linked = link && creds && sameOrigin(link.cloud_url, creds.cloud_url) ? creds.projects[link.project_id] : undefined;
  const url = set(env.SIEVE_CLOUD_URL) ?? (linked ? link!.cloud_url : undefined);
  const key = set(env.SIEVE_API_KEY) ?? (linked && url && sameOrigin(url, link!.cloud_url) ? linked.api_key : undefined);
  const projectId = set(env.SIEVE_PROJECT_ID) ?? (linked && key === linked.api_key ? link!.project_id : undefined);
  return { url, key, projectId };
}
