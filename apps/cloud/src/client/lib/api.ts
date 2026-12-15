import { useCallback, useEffect, useState } from "react";

export type Role = "owner" | "admin" | "member";
export type User = { id: string; name: string; email: string; role?: string | null; superadmin?: boolean };
/** `role` is the higher of the roles the user has in the project and in its workspace. */
export type Project = { id: string; slug: string; name: string; role: string; workspace_id: string; workspace_name: string };
export type Workspace = { id: string; slug: string; name: string; role: string };
/** GET /api/projects */
export type Console = { user: User; projects: Project[]; workspaces: Workspace[] };
export type Stats = { project_id: string; name: string; role: string; memories: number; sources: number; chunks: number; events: number };
export type Memory = { key: string; content: string; tags: string[]; updated_at: number; author: string | null };
export type Source = { source_id: string; label: string; kind: string | null; chunk_count: number; bytes: number; created_at: number; author: string | null };
export type Chunk = { ord: number; heading: string; content: string };
export type Key = { id: string; label: string; created_at: number; last_used_at: number | null; user_id: string | null; user_name: string | null; user_email: string | null };
export type ProjectMember = { user_id: string; name: string; email: string; role: string; project_role: string | null; workspace_role: string | null };
export type WorkspaceMember = { id: string; role: string; userId: string; user: { name: string; email: string } };
export type Invitation = { id: string; email: string; role: string; status: string; expiresAt: string };
export type ActivityEvent = { seq: number; entity_type: "memory" | "chunks"; received_at: number; author: string | null; label: string | null; source_id: string | null };
export type SessionSummary = { id: string; agent: string; machine_id: string; started_at: number; ended_at: number; events: number; title: string };
export type SessionDetail = Omit<SessionSummary, "title"> & { digest: string };
/** Hit from @agungkes/sieve-core search.ts; memory hits carry sourceId "memory". */
export type SearchHit = { sourceId: string; label: string; heading: string; snippet: string; score: number };
export type JoinedInvitation = Invitation & { accepted_at: number; joined_name: string | null; joined_email: string | null; joined_id: string; active: boolean };

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** JSON call to our API or better-auth's; both answer errors as `{ error }` or `{ message }`. */
export async function request<T>(path: string, init: { method?: string; body?: unknown; headers?: Record<string, string> } = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      method: init.method ?? "GET",
      headers: { ...(init.body === undefined ? {} : { "content-type": "application/json" }), ...init.headers },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
  } catch {
    throw new ApiError(0, "The server could not be reached. Check your connection and try again.");
  }
  const body = (await res.json().catch(() => null)) as { error?: string; message?: string } | null;
  if (!res.ok) throw new ApiError(res.status, body?.error ?? body?.message ?? `The server answered HTTP ${res.status}.`);
  return body as T;
}

export type Policy = "open" | "invite-only";

export const auth = (path: string, body?: unknown, headers?: Record<string, string>) =>
  request<any>(`/api/auth${path}`, body === undefined ? {} : { method: "POST", body, headers });

export type Load<T> = { status: "loading" } | { status: "error"; error: ApiError } | { status: "ok"; data: T };

/** Fetches `path` whenever it or `version` changes. A 401 means the session ended, so control goes back to sign-in. */
export function useApi<T>(path: string, onSignedOut: () => void, version: unknown = 0): [Load<T>, () => void] {
  const [state, setState] = useState<Load<T>>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    setState({ status: "loading" });
    request<T>(path).then(
      (data) => live && setState({ status: "ok", data }),
      (error: ApiError) => {
        if (!live) return;
        if (error.status === 401) onSignedOut();
        else setState({ status: "error", error });
      },
    );
    return () => {
      live = false;
    };
  }, [path, attempt, version, onSignedOut]);
  return [state, useCallback(() => setAttempt((n) => n + 1), [])];
}
