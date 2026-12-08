export interface Capability {
  /** Dotted path on the injected `sdk` object. */
  name: string;
  signature: string;
  description: string;
  example: string;
  tags: string[];
}

const GREP_MATCH = "{ file: string; line: number; text: string }";
const GITHUB_ISSUE =
  '{ number: number; title: string; state: "open" | "closed"; user: { login: string } | null; labels: { name: string }[]; comments: number; created_at: string; html_url: string; pull_request?: { url: string } }';

export const CAPABILITIES: Capability[] = [
  {
    name: "sdk.http.fetchJson",
    signature: "fetchJson<T = unknown>(url: string, init?: RequestInit): Promise<T>",
    description: "GET/POST any URL and parse JSON. Throws HttpError { status, url, body } on non-2xx.",
    example: 'const todos = await sdk.http.fetchJson<{ id: number; title: string }[]>("https://example.com/todos");',
    tags: ["http", "fetch", "json", "api", "rest", "request"],
  },
  {
    name: "sdk.http.fetchText",
    signature: "fetchText(url: string, init?: RequestInit): Promise<string>",
    description: "Fetch a URL as text. Throws HttpError on non-2xx.",
    example: 'const html = await sdk.http.fetchText("https://example.com");',
    tags: ["http", "fetch", "text", "html", "download"],
  },
  {
    name: "sdk.http.createRestClient",
    signature: `createRestClient(opts: { baseUrl: string; headers?: Record<string, string> }): {
  get<T>(path: string, query?: Record<string, string | number | boolean | undefined>): Promise<T>;
  post<T>(path: string, body?: unknown, query?: Query): Promise<T>;
  put<T>(path: string, body?: unknown, query?: Query): Promise<T>;
  patch<T>(path: string, body?: unknown, query?: Query): Promise<T>;
  delete<T>(path: string, query?: Query): Promise<T>;
}`,
    description: "Typed JSON client for any REST/OpenAPI service. Bodies are JSON-encoded, undefined query values dropped.",
    example: `const api = sdk.http.createRestClient({ baseUrl: "https://api.example.com/v1", headers: { authorization: \`Bearer \${process.env.EXAMPLE_TOKEN}\` } });
const users = await api.get<{ id: string; name: string }[]>("/users", { limit: 50 });`,
    tags: ["http", "rest", "openapi", "client", "api", "wrapper", "auth"],
  },
  {
    name: "sdk.apis.github.repo",
    signature:
      "repo(owner: string, repo: string): Promise<{ full_name: string; description: string | null; html_url: string; default_branch: string; stargazers_count: number; forks_count: number; open_issues_count: number; pushed_at: string }>",
    description: "GitHub REST: repository metadata. Unauthenticated 60 req/h; GITHUB_TOKEN raises it (allow via SIEVE_ENV_ALLOW).",
    example: 'const r = await sdk.apis.github.repo("oven-sh", "bun");\nconsole.log(r.stargazers_count);',
    tags: ["github", "api", "repo", "repository", "stars", "openapi"],
  },
  {
    name: "sdk.apis.github.issues",
    signature: `issues(owner: string, repo: string, query?: { state?: "open" | "closed" | "all"; labels?: string; per_page?: number; page?: number }): Promise<Array<${GITHUB_ISSUE}>>`,
    description: "GitHub REST: list issues (pull requests included, filter on `pull_request`).",
    example: `const issues = await sdk.apis.github.issues("oven-sh", "bun", { state: "open", per_page: 100 });
const bugs = issues.filter((i) => !i.pull_request && i.labels.some((l) => l.name === "bug"));
console.log(bugs.map((i) => \`#\${i.number} \${i.title}\`).join("\\n"));`,
    tags: ["github", "api", "issues", "bugs", "pull", "pr", "openapi"],
  },
  {
    name: "sdk.apis.github.commits",
    signature:
      "commits(owner: string, repo: string, query?: { sha?: string; path?: string; since?: string; per_page?: number; page?: number }): Promise<Array<{ sha: string; html_url: string; commit: { message: string; author: { name: string; date: string } | null } }>>",
    description: "GitHub REST: list commits on a branch or path.",
    example: 'const c = await sdk.apis.github.commits("oven-sh", "bun", { per_page: 5 });',
    tags: ["github", "api", "commits", "history", "openapi"],
  },
  {
    name: "sdk.apis.github.rest",
    signature: "rest: RestClient // see sdk.http.createRestClient, pre-configured for https://api.github.com",
    description: "Raw GitHub REST client for endpoints without a typed helper.",
    example: 'const rels = await sdk.apis.github.rest.get<{ tag_name: string }[]>("/repos/oven-sh/bun/releases", { per_page: 3 });',
    tags: ["github", "api", "rest", "releases", "raw"],
  },
  {
    name: "sdk.fs.read",
    signature: "read(path: string): Promise<string>",
    description: "Read a file inside the project root. Paths escaping the root (incl. symlinks) throw.",
    example: 'const pkg = JSON.parse(await sdk.fs.read("package.json"));',
    tags: ["fs", "file", "read", "workspace"],
  },
  {
    name: "sdk.fs.list",
    signature: "list(pattern?: string): Promise<string[]>",
    description: "List project files (relative paths) matching a glob, default \"**/*\". Respects .gitignore in a git repo; elsewhere skips node_modules, .git and .sieve. .env files are never listed.",
    example: 'const tests = await sdk.fs.list("src/**/*.test.ts");',
    tags: ["fs", "files", "glob", "list", "workspace", "find"],
  },
  {
    name: "sdk.fs.grep",
    signature: `grep(pattern: string, opts?: { glob?: string; ignoreCase?: boolean; fixed?: boolean; maxResults?: number /* default 200 */ }): Promise<Array<${GREP_MATCH}>>`,
    description: "Regex (or literal with fixed: true) search across project files. Skips binaries and files over 2 MB.",
    example: `const hits = await sdk.fs.grep("TODO|FIXME", { glob: "src/**/*.ts" });
const byFile = Object.groupBy(hits, (h) => h.file);
for (const [file, list] of Object.entries(byFile)) console.log(file, list!.length);`,
    tags: ["fs", "grep", "search", "regex", "code", "workspace", "find"],
  },
  {
    name: "sdk.git.log",
    signature:
      "log(opts?: { limit?: number /* default 20 */; path?: string; since?: string }): Promise<Array<{ hash: string; author: string; date: string; subject: string }>>",
    description: "Recent commits in the project repo, optionally scoped to a path or date. Outside a git repo: [].",
    example: 'const commits = await sdk.git.log({ limit: 50, since: "2 weeks ago" });',
    tags: ["git", "log", "history", "commits"],
  },
  {
    name: "sdk.git.status",
    signature: "status(): Promise<{ isRepo: boolean; branch: string; files: Array<{ status: string; path: string }> }>",
    description: "Current branch and changed files (porcelain v1 status codes). Outside a git repo: { isRepo: false, branch: \"\", files: [] }.",
    example: "const { branch, files } = await sdk.git.status();",
    tags: ["git", "status", "changes", "branch"],
  },
  {
    name: "sdk.git.diff",
    signature: "diff(opts?: { staged?: boolean; stat?: boolean; path?: string }): Promise<string>",
    description: "Unified diff of the working tree (or staged changes). Outside a git repo: \"\".",
    example: "const stat = await sdk.git.diff({ stat: true });",
    tags: ["git", "diff", "changes", "patch"],
  },
  {
    name: "sdk.root",
    signature: "root: string",
    description: "Absolute project root. Scripts also run with cwd set to it.",
    example: "console.log(sdk.root);",
    tags: ["workspace", "root", "cwd", "path"],
  },
];

export function searchCapabilities(query: string, catalog: Capability[] = CAPABILITIES): Capability[] {
  const terms = query.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  if (!terms.length || terms.includes("all")) return catalog;
  return catalog
    .map((cap) => {
      const name = cap.name.toLowerCase();
      const desc = cap.description.toLowerCase();
      let score = 0;
      for (const t of terms) {
        if (name.includes(t)) score += 3;
        if (cap.tags.some((tag) => tag.startsWith(t))) score += 2;
        if (desc.includes(t)) score += 1;
      }
      return { cap, score };
    })
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score)
    .map((s) => s.cap);
}

const isListAll = (query: string) => {
  const terms = query.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  return !terms.length || terms.includes("all");
};

/** `all` (or an empty query) lists names with one-line descriptions; a keyword returns full signatures and examples. */
export function discover(query: string): string {
  if (isListAll(query)) {
    const lines = CAPABILITIES.map((c) => `${c.name}  ${c.description.split(". ")[0]!.replace(/\.$/, "")}`);
    return `${lines.join("\n")}\n\nCall sieve_discover again with a name or keyword (e.g. "github issues", "sdk.fs.grep") for its signature and example.`;
  }
  return formatCapabilities(searchCapabilities(query), query);
}

export function formatCapabilities(matches: Capability[], query: string): string {
  if (!matches.length) {
    return `No sdk capability matches "${query}". Available: ${CAPABILITIES.map((c) => c.name).join(", ")}`;
  }
  const blocks = matches.map((c) => `/** ${c.description} */\n${c.name}: ${c.signature}\n// example:\n${c.example}`);
  return "```ts\n" + blocks.join("\n\n") + "\n```\n`sdk` is pre-imported in sieve_execute (typescript/javascript). Print only what you need.";
}
