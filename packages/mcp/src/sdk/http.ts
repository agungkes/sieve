import { countProcessed } from "./metrics";

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly url: string,
    readonly body: string,
  ) {
    super(`HTTP ${status} ${url}: ${body.slice(0, 200)}`);
  }
}

export async function fetchText(url: string, init: RequestInit = {}): Promise<string> {
  const res = await fetch(url, init);
  const text = await res.text();
  countProcessed(text);
  if (!res.ok) throw new HttpError(res.status, url, text);
  return text;
}

export async function fetchJson<T = unknown>(url: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (!headers.has("accept")) headers.set("accept", "application/json");
  const text = await fetchText(url, { ...init, headers });
  return (text ? JSON.parse(text) : null) as T;
}

export type Query = Record<string, string | number | boolean | undefined>;

export interface RestClient {
  get<T = unknown>(path: string, query?: Query): Promise<T>;
  post<T = unknown>(path: string, body?: unknown, query?: Query): Promise<T>;
  put<T = unknown>(path: string, body?: unknown, query?: Query): Promise<T>;
  patch<T = unknown>(path: string, body?: unknown, query?: Query): Promise<T>;
  delete<T = unknown>(path: string, query?: Query): Promise<T>;
}

/** JSON REST client bound to a base URL. Undefined query values are dropped. */
export function createRestClient(opts: { baseUrl: string; headers?: Record<string, string> }): RestClient {
  const base = opts.baseUrl.endsWith("/") ? opts.baseUrl : `${opts.baseUrl}/`;
  const call = <T>(method: string, path: string, body?: unknown, query?: Query): Promise<T> => {
    const url = new URL(path.replace(/^\//, ""), base);
    for (const [k, v] of Object.entries(query ?? {})) if (v !== undefined) url.searchParams.set(k, String(v));
    const headers: Record<string, string> = { ...opts.headers };
    if (body !== undefined) headers["content-type"] = "application/json";
    return fetchJson<T>(url.href, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  };
  return {
    get: <T>(path: string, query?: Query) => call<T>("GET", path, undefined, query),
    post: <T>(path: string, body?: unknown, query?: Query) => call<T>("POST", path, body, query),
    put: <T>(path: string, body?: unknown, query?: Query) => call<T>("PUT", path, body, query),
    patch: <T>(path: string, body?: unknown, query?: Query) => call<T>("PATCH", path, body, query),
    delete: <T>(path: string, query?: Query) => call<T>("DELETE", path, undefined, query),
  };
}

export interface GitHubRepo {
  full_name: string;
  description: string | null;
  html_url: string;
  default_branch: string;
  stargazers_count: number;
  forks_count: number;
  open_issues_count: number;
  pushed_at: string;
}

export interface GitHubIssue {
  number: number;
  title: string;
  state: "open" | "closed";
  user: { login: string } | null;
  labels: Array<{ name: string }>;
  comments: number;
  created_at: string;
  html_url: string;
  /** Present when the "issue" is a pull request. */
  pull_request?: { url: string };
}

export interface GitHubCommit {
  sha: string;
  html_url: string;
  commit: { message: string; author: { name: string; date: string } | null };
}

/**
 * Typed wrapper over a slice of the GitHub REST API (OpenAPI: github/rest-api-description).
 * Works unauthenticated at 60 req/h; set GITHUB_TOKEN and allow it via SIEVE_ENV_ALLOW for more.
 */
export function createGitHubClient(token = process.env.GITHUB_TOKEN) {
  const headers: Record<string, string> = {
    accept: "application/vnd.github+json",
    "x-github-api-version": "2022-11-28",
    "user-agent": "sieve-mcp",
  };
  if (token) headers.authorization = `Bearer ${token}`;
  const rest = createRestClient({ baseUrl: "https://api.github.com", headers });
  const repoPath = (owner: string, repo: string) => `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
  return {
    repo: (owner: string, repo: string) => rest.get<GitHubRepo>(repoPath(owner, repo)),
    issues: (
      owner: string,
      repo: string,
      query: { state?: "open" | "closed" | "all"; labels?: string; per_page?: number; page?: number } = {},
    ) => rest.get<GitHubIssue[]>(`${repoPath(owner, repo)}/issues`, query),
    commits: (
      owner: string,
      repo: string,
      query: { sha?: string; path?: string; since?: string; per_page?: number; page?: number } = {},
    ) => rest.get<GitHubCommit[]>(`${repoPath(owner, repo)}/commits`, query),
    /** Escape hatch for any other GitHub endpoint. */
    rest,
  };
}
