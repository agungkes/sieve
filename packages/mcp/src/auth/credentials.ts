import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sieveHome } from "../paths";

/** What `sieve login` stores: one cloud, one project, one API key (minted for this machine, revocable in the console). */
export interface Credentials {
  cloud_url: string;
  project_id: string;
  project_name: string;
  api_key: string;
  key_id: string;
  created_at: number;
}

export const credentialsPath = () => join(sieveHome(), "credentials.json");

export function readCredentials(): Credentials | null {
  const file = credentialsPath();
  if (!existsSync(file)) return null;
  try {
    const c = JSON.parse(readFileSync(file, "utf8")) as Partial<Credentials>;
    if (typeof c.cloud_url !== "string" || typeof c.api_key !== "string" || !c.api_key.startsWith("sk_sieve_")) return null;
    return c as Credentials;
  } catch {
    return null;
  }
}

/** Owner-only file (0600 in a 0700 directory), like gh and wrangler keep their tokens. */
export function writeCredentials(c: Credentials): void {
  mkdirSync(sieveHome(), { recursive: true, mode: 0o700 });
  const file = credentialsPath();
  writeFileSync(file, `${JSON.stringify(c, null, 2)}\n`, { mode: 0o600 });
  chmodSync(file, 0o600);
}

export const removeCredentials = () => rmSync(credentialsPath(), { force: true });

const origin = (url: string) => {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
};

/**
 * Cloud URL and key for a session: explicit env wins, else the stored login. The stored key is only ever sent to the
 * cloud it was minted for. An unexpanded `${SIEVE_API_KEY}` reference counts as unset.
 */
export function cloudAuth(env: Record<string, string | undefined>): { url?: string; key?: string } {
  const set = (v: string | undefined) => (v?.trim() && !v.trim().startsWith("${") ? v.trim() : undefined);
  const creds = readCredentials();
  const url = set(env.SIEVE_CLOUD_URL) ?? creds?.cloud_url;
  const key = set(env.SIEVE_API_KEY) ?? (creds && url && origin(url) === origin(creds.cloud_url) ? creds.api_key : undefined);
  return { url, key };
}
