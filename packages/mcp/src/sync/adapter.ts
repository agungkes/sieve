import {
  PATHS,
  type PullResponse,
  type ReportRequest,
  pullResponseSchema,
  type SearchResult,
  searchResponseSchema,
  type SyncEvent,
} from "@agungkes/sieve-core";

import { cloudAuth } from "../auth/credentials";

export const SYNC_TIMEOUT_MS = 5000;

export class CloudError extends Error {
  constructor(
    readonly status: number,
    body: string,
  ) {
    super(`cloud responded ${status}: ${body.slice(0, 200)}`);
  }
}

export interface CloudAdapter {
  /** Host only, never the full URL, so it is safe to print. */
  host: string;
  /** Only set when SIEVE_PROJECT_ID is given; otherwise the API key decides the project. */
  projectId?: string;
  push(events: SyncEvent[]): Promise<void>;
  pull(since?: string): Promise<PullResponse>;
  search(query: string, limit: number): Promise<SearchResult[]>;
  report(body: ReportRequest): Promise<void>;
}

/** Returns null when neither SIEVE_CLOUD_URL nor a `sieve login` is set: the server then runs local-only. */
export function createCloudAdapter(env: NodeJS.ProcessEnv = process.env): CloudAdapter | null {
  const { url: raw, key } = cloudAuth(env);
  if (!raw) return null;
  const base = new URL(raw);
  const projectId = env.SIEVE_PROJECT_ID?.trim() || undefined;
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json",
    "user-agent": "sieve-mcp",
  };
  if (key) headers.authorization = `Bearer ${key}`;

  const request = async (path: string, init: RequestInit = {}): Promise<unknown> => {
    const url = new URL(path, base);
    const res = await fetch(url, { ...init, headers, signal: AbortSignal.timeout(SYNC_TIMEOUT_MS) });
    const body = await res.text();
    if (!res.ok) throw new CloudError(res.status, body);
    return body ? JSON.parse(body) : null;
  };

  return {
    host: base.host,
    projectId,
    async push(events) {
      await request(PATHS.push, { method: "POST", body: JSON.stringify({ project_id: projectId, events }) });
    },
    async pull(since) {
      const query = new URLSearchParams();
      if (projectId) query.set("project_id", projectId);
      if (since) query.set("since", since);
      return pullResponseSchema.parse(await request(`${PATHS.pull}?${query}`));
    },
    async search(query, limit) {
      const body = JSON.stringify({ project_id: projectId, query, limit });
      return searchResponseSchema.parse(await request(PATHS.search, { method: "POST", body })).results;
    },
    async report(body) {
      await request(PATHS.report, { method: "POST", body: JSON.stringify({ project_id: projectId, ...body }) });
    },
  };
}
