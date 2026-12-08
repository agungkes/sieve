# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

Bun workspace (`apps/*`, `packages/*`). Run from the repo root unless noted.

```sh
bun install
bun run check                              # every workspace: tsc, tests, builds
bun run --filter @agungkes/sieve check           # one workspace (also: @agungkes/sieve-core, @sieve/cloud)
cd packages/mcp && bun test test/hooks.test.ts -t "blocks large"   # one file / one test by name
```

- `packages/mcp`: `bun run src/index.ts` is the CLI (`setup`, `doctor`, `daemon`, `daemon status|stop`, `setup-hooks`; no argument = stdio MCP server). `SIEVE_NO_DAEMON=1` runs the server in-process, useful for debugging.
- `apps/cloud`: `bun run dev` (Vite + workerd + local D1), `bun run db:migrate:local`, `bun run keys <list|revoke|claim|superadmin grant|revoke|list> [--local]` (keys themselves are created in the console), `bun run deploy`. Local secrets live in `.dev.vars` (see `.dev.vars.example`).
- Git repo `agungkes/sieve` (private). npm packages `@agungkes/sieve` (packages/mcp, CLI `sieve`) and `@agungkes/sieve-core` (packages/core) ship TypeScript sources and are released by tag through `.github/workflows/release.yml`; see `RELEASING.md`. CI (`.github/workflows/ci.yml`) runs `bun run check` on Ubuntu, macOS and Windows; keep tests portable (path separators, no `sh`-only syntax in assertions, use `test/util.ts` `testSocket()` for daemon addresses, seed SQLite files that get moved or renamed from a separate process because Windows locks open files).

## Commits and changelog

- Commit messages follow Conventional Commits: `type(scope): summary` in the imperative, lower case after the colon, no trailing period. Types: `feat`, `fix`, `perf`, `refactor`, `test`, `docs`, `build`, `ci`, `chore`. Scopes: `core`, `mcp`, `cloud`, or none for repo-wide changes. A breaking change gets `!` after the scope and a `BREAKING CHANGE:` footer. The body explains why, wrapped at about 72 columns.
- A change that users of `@agungkes/sieve` or `@agungkes/sieve-core` will notice also adds a changeset in the same commit (`bunx changeset`, or write `.changeset/<name>.md` by hand: front matter naming the package and `patch`/`minor`/`major`, then one or two sentences for users). Tests, CI, refactors and `apps/cloud` changes need none. Releases are cut with `bun run version`; see `RELEASING.md`.

## Architecture

Three workspaces:

- `packages/core` (`@agungkes/sieve-core`): code shared by the local server and the Worker. `protocol.ts` is the sync wire contract (zod/mini schemas, limits such as `MAX_PUSH_EVENTS`, `MAX_EVENT_PAYLOAD_BYTES`); `text.ts` (4 KB Markdown/code-aware chunker, async `htmlToMarkdown` built on HTMLRewriter so it runs on Workers), `search.ts` (FTS query builders, RRF fusion, snippets, `formatHits`), `net.ts` (`isBlockedIp`), `memory.ts` (2 KB recall formatter).
- `packages/mcp` (`@agungkes/sieve`): local MCP server over stdio with 10 `sieve_*` tools; CLI command `sieve`.
- `apps/cloud` (`@sieve/cloud`): Cloudflare Worker (Hono + D1) with the sync API, a stateless remote MCP endpoint (5 tools), and a React console.

### Local server (`packages/mcp`)

- `src/index.ts` (no args) is a thin stdio proxy (`daemon/proxy.ts`) to one shared daemon per machine on `~/.sieve/daemon.sock`, or a per-user named pipe on Windows (`SIEVE_DAEMON_SOCKET` overrides). The proxy spawns the daemon if needed, sends a handshake with the project root and a filtered env, and on daemon restart replays the client's `initialize` and fails only in-flight requests.
- `daemon/daemon.ts` runs one `McpServer` per connection via `createSieveServer(project)` (`server.ts`, all tool definitions). Sessions hold no state; `project.ts` caches one SQLite handle per root and one sync worker per cloud config. The daemon restarts itself when the handshake's build hash (hash of `packages/mcp/src` + `packages/core/src`) differs, so source edits take effect on the next session.
- Per-project index at `~/.sieve/projects/<id>/index.db` (`paths.ts`; `<id>` is `<main repo name>-<first commit>` so worktrees and clones share it; non-git folders and commit-less repos get provisional ids that `project.ts` renames to the commit id later (`identity.json`, `roots.txt` in each index dir); `SIEVE_HOME` overrides the base; `project.ts` moves old `<root>/.sieve/index.db` files there and caches the SQLite handle and sync worker per index file, not per root). Schema in `db/client.ts`: `sources` + `chunks` with two external-content FTS5 tables (`porter unicode61`, `trigram`) kept in sync by insert/delete triggers. Memories (`db/memory.ts`) are mirrored into `sources/chunks` with kind `memory` and id `mem_<hash(key)>`, so `sieve_search` covers them. Output over 4 KB from `sieve_execute`/`sieve_batch` is indexed and summarized instead of returned; `sieve_execute` output from 1 KB up is first folded by `fold.ts` (deterministic, the full output is indexed whenever a fold is used).
- `sandbox/runner.ts`: child processes get an env allowlist (`SIEVE_ENV_ALLOW` extends it), their own process group (timeouts kill grandchildren) and a 16 MB output cap. TS/JS scripts get `sdk` (`src/sdk/`) pre-imported (sdk reads are counted in `sdk/metrics.ts` and written to the file in `SIEVE_METRICS_FILE`, which `sieve_stats` reports as code-mode savings) (Python scripts run with the user's `python3 -I -X utf8` and have no sdk); its signatures are documented for `sieve_discover` in `registry/capabilities.ts`, and a test fails if the two drift apart.
- `sandbox/net-guard.ts`: SSRF guard that checks DNS answers inside the socket's `lookup`, so the checked IP is the connected IP (DNS-rebinding safe).
- `sync/`: outbox in SQLite, background push, pull on `sieve_recall`, and `sync/report.ts` (daily usage from `metrics_daily` plus session digests to `/v1/sync/report` every minute when something changed, kept out of the pulled event log; `SIEVE_CLOUD_SESSIONS=off` sends usage only); schemas come from `@agungkes/sieve-core`.
- `session/` + `hooks/session.ts`: automatic session journal (`session_events` table). The hook writes SQLite directly and must never create a new index next to one the daemon has not moved yet, so it resolves the file with `currentIndexPath()` (no renames) and registers roots with `registerRoot()`. sieve's own tool calls are journaled in `server.ts` under `ctx.mcpReq._meta["claudecode/sessionId"]`, falling back to one session per connection. Bodies are redacted (`session/redact.ts`) and capped at 4 KB. `hooks/pre-tool-use.ts` reads the journal too (`session/steer.ts`): a Bash command whose last run printed 16 KB or more is declined once per session (recorded as a `steer` event) with a pointer to `sieve_execute`.
- `setup/upgrade.ts`: `sieve_upgrade` / `sieve upgrade` re-applies setup's writers to every existing install (reusing doctor's discovery), adds new default components, reports the git status of the sieve checkout and pulls only on request; uninstall removes every sieve entry. Tests pass `checkCode: false` so they never fetch from GitHub.
- `setup/login.ts` + `auth/credentials.ts`: `sieve login` runs better-auth's device flow, trades the short-lived session for a per-machine account key (then signs out) and stores it in `~/.sieve/credentials.json`; `sieve link` sends the index id as `repo_id` and joins the user's project for that repo or creates one they own (cloud `project_repos`; slugs get a random suffix because better-auth slugs are global), stores its project key there too and writes the link to `~/.sieve/projects/<id>/cloud.json`. `cloudAuth(env, root)` (sync adapter, doctor) prefers env vars, syncs only linked roots, and only sends stored keys to their own cloud.
- `setup/`: `setup` (interactive via @clack/prompts, or `--yes`) writes MCP config, agent rules (`templates/AGENT_RULES.md`) and the Claude Code hook (`hooks/pre-tool-use.ts`) for Claude Code, Cursor and Gemini CLI; `doctor` verifies the result. Use the `home()` and `which()` helpers in `setup/targets.ts` instead of `os.homedir()` / `Bun.which()`: Bun keeps their startup values, which breaks tests that point `HOME`/`PATH` at temp dirs (and can leak into the real home directory).

### Cloud (`apps/cloud`)

- `src/worker/`: `index.tsx` mounts the Hono routes (`routes/`: sync, mcp, auth, api/projects, api/admin, console pages); `auth/` (better-auth created per request from the D1 binding, PBKDF2-SHA256 at 50k iterations to stay under the free plan's 10 ms CPU, `deviceAuthorization` + `bearer` plugins for `sieve login` (so `sameOrigin` lets cookie-less bearer requests through), API-key `authenticate()` in one query that also checks membership and bans); `db/` (D1 types and queries); `lib/` (SSRF-guarded fetch, MCP server factory, HTTP helpers).
- `src/client/`: React console with a dependency-free History API router. `routes.ts` is the route table and every route has its own directory under `pages/`. The layout is the shadcn `sidebar-07` app shell in `components/app-shell/`. Styling and import rules are in `apps/cloud/CLAUDE.md`: Tailwind v4 + shadcn/ui; aliases only (`@/` = `src/client`, `@worker/` = `src/worker`), no `../` imports, the client never imports `@worker/` and the Worker never imports `@/`, enforced by `test/imports.test.ts`.
- Projects are better-auth organizations (`slug` is the `project_id` clients send). API keys are per user per project, stored as SHA-256. Invite links are the credential (the email is only a label). Super admin is granted only through the `keys superadmin` CLI and sees metadata, never content.
- `/mcp` uses the MCP SDK's `createMcpHandler` (stateless, JSON responses) behind a Host/Origin guard (`routes/mcp.ts`) built from `BETTER_AUTH_URL` and `TRUSTED_ORIGINS`.
- `/mcp` accepts project API keys (`Bearer sk_sieve_...`, `requireKey`) or OAuth access tokens from better-auth's `mcp()` + `cimd()` plugins (CIMD clients only, no DCR). The token's `sieve_project` claim is the organization picked on `/oauth/project`; membership and bans are re-checked per request. Tests inject CIMD documents through the test-only `CIMD_FETCH` env field; production uses `fetchClientMetadataResource` in `lib/fetch.ts`.
- D1 limit: 50 queries per request on the free plan. A full push (20 events) must stay at or under 41 statements; tests assert this.
- Migrations are committed SQL in `migrations/` (0003 is generated by the better-auth CLI from `scripts/auth-schema.ts`). Tests run the Hono app against `test/d1.ts`, a bun:sqlite stand-in for D1 that applies the real migrations. `test/contract.test.ts` syncs two real `@agungkes/sieve` instances through the Worker, so it imports `@agungkes/sieve` internals (`db/client`, `db/memory`, `sync/*`).

## Constraints that are easy to break

- MCP SDK is v2 (`@modelcontextprotocol/server`, `@modelcontextprotocol/client`), not `@modelcontextprotocol/sdk` (stuck at 1.x). `registerTool` needs `inputSchema` as a classic-zod `z.object(...)`: v2 requires `~standard.jsonSchema`, which `zod/mini` omits. Everything else (core protocol, request parsing) uses `zod/mini`.
- The sync protocol in `packages/core/src/protocol.ts` is used by deployed Workers and installed local servers that do not update together: add optional fields, never rename or remove; use a new path for breaking changes.
- `htmlToMarkdown` must keep passing a `Response` to `HTMLRewriter.transform` (Workers reject strings).
- Local MCP configs written by `setup` use absolute paths to the Bun binary and this checkout (GUI-launched clients often lack `~/.bun/bin` on `PATH`); secrets in configs are always env references (`${SIEVE_API_KEY}`, Cursor `${env:SIEVE_API_KEY}`), never values.
