import { createGitHubClient, createRestClient, fetchJson, fetchText } from "./http";
import { ROOT, gitDiff, gitLog, gitStatus, grep, listFiles, read } from "./workspace";

/**
 * Injected into every sieve_execute script. Signatures are documented in
 * src/registry/capabilities.ts; keep both in sync (test/sieve.test.ts checks it).
 */
export const sdk = {
  root: ROOT,
  http: { fetchJson, fetchText, createRestClient },
  fs: { read, list: listFiles, grep },
  git: { log: gitLog, status: gitStatus, diff: gitDiff },
  apis: { github: createGitHubClient() },
};

export type Sdk = typeof sdk;
