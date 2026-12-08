import type { Db } from "./db/d1";

/** Worker bindings: the D1 database plus the vars and secrets in wrangler.jsonc / .dev.vars. */
export interface Env {
  DB: Db;
  BETTER_AUTH_SECRET: string;
  /** Public origin of the Worker, e.g. https://sieve-cloud.example.workers.dev */
  BETTER_AUTH_URL: string;
  /** Extra comma-separated origins allowed to call the auth and console API. */
  TRUSTED_ORIGINS?: string;
  /** "false" makes sign-up invite-only; anyone can sign up otherwise. */
  ALLOW_SIGNUP?: string;
  /**
   * Tests only: serves Client ID Metadata Documents from a test double. Wrangler vars and secrets are strings, so a
   * deployment cannot set a function here and always uses the guarded transport in lib/fetch.ts.
   */
  CIMD_FETCH?: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
}
