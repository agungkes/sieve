# sieve internals

This file is for people working on sieve itself; the user guide is `README.md`.

## Overview

sieve is a local MCP server for Node.js and Bun. It keeps the model's tool list at ten entries, keeps large outputs out of the context window, and remembers notes across sessions with optional cloud sync.

- Code mode. Instead of one MCP tool per API endpoint, the model calls `sieve_discover` to read the TypeScript signatures it needs, then writes one script for `sieve_execute`. The script gets a typed `sdk` object (HTTP, REST/OpenAPI clients, GitHub, project files, git), so it can call several APIs, loop and filter in a single turn and print only the result.
- Memory. `sieve_remember` stores notes by key in the same SQLite file; `sieve_recall` finds them again. With cloud sync configured, notes sync between machines through a background outbox, and the server keeps working offline.
- Output sieve. Any output over 4 KB is chunked, stored in a SQLite FTS5 index under `~/.sieve/projects/`, and replaced by a short digest. The model pulls back what it needs with `sieve_search`.
- Output folding. Before the digest, output from 1 KB up is folded without an LLM: passing tests, install and build progress, library stack frames and repeated lines become one counted line each, Playwright attachment blocks become one line with their path, `file:line:` matches are grouped by file, and JSON over 8 KB keeps every key but only the first 3 and last item of arrays over 20 items. Failing tests, errors and summary lines stay as printed. A fold is used only when it removes at least 768 bytes and 10%; it ends with a label naming what was folded and the source id of the full output.

Everything runs locally and deterministically: chunking, HTML to Markdown, summaries and ranking involve no LLM calls.

The npm package ships bundles in `dist/` (`cli.mjs`, both hooks and the script `sdk`) with every dependency inlined, so it installs no runtime dependencies.

## stdio or HTTP

- stdio (this package, the plugin and `sieve setup`). Each MCP client session starts `sieve`, which is a thin proxy to one shared daemon per machine. All eleven tools, local files and shell.
- HTTP (remote). Point the client at the `/mcp` endpoint of the deployed `apps/cloud` Worker (`sieve setup --mode remote --cloud-url URL` writes that config). Memory, search and indexing straight from D1, nothing to install; no shell or file tools. See `apps/cloud/README.md`.

## Tool reference

| Tool | Input | What it does |
|---|---|---|
| `sieve_discover` | `{ query }` | Signatures and examples for the `sdk.*` helpers matching a keyword. `"all"` returns only names with one-line descriptions. |
| `sieve_execute` | `{ language, code, intent?, timeout_ms? }` | Runs TypeScript/JavaScript with `sdk` pre-imported, Python (standard library only, no `sdk`), or a shell command. Default timeout 30 s. Output over 4 KB is indexed; `intent` picks the chunks to return, otherwise you get head, tail and error-like lines. |
| `sieve_batch` | `{ commands, queries? }` | Runs shell commands in order, indexes each output, searches all of them with `queries`, and returns one status line per command plus the matching snippets. |
| `sieve_index` | `{ url? \| path? \| text?, label?, share_to_cloud? }` | Indexes a URL, a project file or raw text. Returns `source_id`, chunk count and byte size only. `share_to_cloud` also queues the chunks for sync. |
| `sieve_search` | `{ queries, source_id?, limit? }` | Dual FTS5 search with Reciprocal Rank Fusion. 5 hits per query by default, snippets capped at 800 bytes. With several queries, a chunk already returned for an earlier query is replaced by the next best hit. |
| `sieve_forget` | `{ source_ids }` | Removes indexed sources (output, files, pages, text) from the local index. Memories are kept, and copies shared to the cloud stay there. |
| `sieve_stats` | `{}` | What sieve kept out of the context, in bytes and estimated tokens (bytes / 4): large tool output it indexed instead of returning (intercepted vs sent), and code mode (bytes `sieve_execute` scripts read through `sdk` vs bytes they printed). The total is measured against what would have reached the context without sieve. It cannot see data a script reads without the sdk (`node:fs`, `Bun.file`, Python, shell), nor savings from the smaller tool list. Tokens measure context size, not money: with prompt caching, repeated input costs a fraction of the normal price. Plus one cloud sync status line. |
| `sieve_remember` | `{ key, content, tags?, scope? }` | Saves or replaces the note under `key`. `scope` is `"cloud"` by default when `SIEVE_CLOUD_URL` is set, otherwise `"local"`. Cloud notes go to the sync outbox. |
| `sieve_upgrade` | `{ mode?, pull?, purge_data? }` | Brings every sieve integration on the machine up to date with the running version and reports whether a newer sieve is available; `mode: "uninstall"` removes them. See "Upgrade and uninstall". |
| `sieve_resume` | `{ session?, seq? }` | Summary of a recorded session in this project (2 KB max): last request, open errors, changed files, decisions, memories, earlier requests, sieve calls. Defaults to the previous session; `seq` shows one event in full. See "Session journal". |
| `sieve_recall` | `{ query?, limit? }` | Pulls cloud updates (waits at most 1 s), then returns FTS matches for `query`, or the newest notes when it is empty. 10 notes by default, output capped at 2 KB. |

In `sieve_search` and `sieve_batch`, `queries` takes a string or a list. Tool schemas are listed without the `$schema` key to keep `tools/list` small. Indexed `sieve_execute` output is labelled with its `intent`, else the script's first comment, else its first non-import line. TypeScript/JavaScript runs on Bun when sieve runs on Bun or a `bun` is on `PATH` (faster startup), otherwise on the same Node that runs sieve, which strips the types itself.

## Project root and index location

The project root is `SIEVE_ROOT` if set, otherwise the directory the client launches the server from. Shell commands, scripts and file tools work relative to it.

Each project's index (memories, indexed output, stats, sync outbox) lives outside the repo, in `~/.sieve/projects/<id>/index.db`, so there is nothing to gitignore:

- In a git repo `<id>` is `<main repo name>-<first 8 chars of the first commit>`, for example `sieve-3f9a1c2b`. Every worktree, subfolder and clone of the same repo shares one index, and it survives moving or renaming the folder. `roots.txt` next to the index lists the checkouts that used it.
- A folder that is not a git repo yet uses `<folder name>-<hash of the path>`, and a repo without commits uses its git dir. These ids are provisional: after `git init` and after the first commit, the next session renames the existing index to the new id, so memories from the greenfield phase carry over. Only provisional indexes that list this folder in `roots.txt` are taken over; an index keyed by a commit is never inherited by a different repo that later appears at the same path. Moving a folder while it is still provisional starts a new index.
- `SIEVE_HOME` moves everything (indexes and the daemon socket) away from `~/.sieve`.
- Older versions kept the index at `<project>/.sieve/index.db`. The first session moves it: the copy is made with `VACUUM INTO`, checked with `integrity_check` and row counts, and only then is the old file deleted. If anything fails, sieve keeps using the old file. When two worktrees each had an old index, only the first one moves; `doctor` points out the leftover.

## The shared daemon

`sieve` does not run the tools itself. It connects to `~/.sieve/daemon.sock` (starting the daemon if nothing is listening) and pipes MCP messages through. Every session tells the daemon its project root and its environment (only the allowlisted variables, `SIEVE_ENV_ALLOW` extras and the `SIEVE_*` sync settings), so one daemon serves any number of sessions across projects, and two sessions never see each other's root or tokens.

- The daemon keeps no per-session state: it caches one SQLite handle and sync worker per project and nothing else. If it restarts, each proxy reconnects, replays the session's `initialize`, and fails only the requests that were in flight (JSON-RPC error, "retry it").
- It is spawned as `<runtime> <entry> daemon` and restarts itself when the code on disk changes (the handshake carries a hash of `dist/*.mjs`, or of the sieve and sieve-core sources when Bun runs them), and exits after 15 idle minutes (`SIEVE_DAEMON_IDLE_MS`).
- It runs from `~/.sieve` with only `PATH` and `HOME`, so a project's `.env` never leaks into it. Its log is `~/.sieve/daemon.log`; the socket is mode 0600 in a 0700 directory.
- `sieve daemon status` shows pid, sessions and open projects; `daemon stop` stops it; `daemon` runs it in the foreground.
- `SIEVE_NO_DAEMON=1` runs everything inside the stdio process like before (handy for debugging). `SIEVE_DAEMON_SOCKET` moves the socket.
- Windows: the daemon listens on a named pipe (`\\.\pipe\sieve-<hash of SIEVE_HOME>`, one per user) instead of a socket file. Sandbox timeouts kill the whole process tree with `taskkill /T /F`. `language: "shell"` and `sieve_batch` use `sh -c` when an `sh` is on `PATH` (Git for Windows provides one) and fall back to `cmd.exe /d /s /c`. CI runs the full test suite on Windows, macOS and Linux (`.github/workflows/ci.yml`).

## Working from a checkout

```sh
cd sieve          # repo root (Bun workspace)
bun install
bun run check     # every workspace: typecheck, tests, builds
```

Working from a checkout needs Bun: tests use `bun test`, and `bun run src/index.ts` runs the TypeScript sources directly.

With an npm or bun global install, `sieve` is already on your `PATH`. In a checkout, `bun run build` and then `bun link` inside `packages/mcp` put a `sieve` command (the `dist/cli.mjs` bundle, run by node) on your `PATH` (in `~/.bun/bin`), so `sieve setup`, `sieve doctor` and `sieve upgrade` work from any folder. Without it, run the entry file with Bun:

```sh
bun /ABS/PATH/sieve/packages/mcp/src/index.ts setup
```

Either way the MCP configs that `setup` writes call the runtime that ran setup (node or bun) by absolute path with the entry file's absolute path, not the `sieve` command: `src/index.ts` when Bun runs a checkout's sources, `dist/cli.mjs` otherwise.

## Setup and doctor

`setup` asks which agents to connect (Claude Code, Cursor and Gemini CLI are detected), optional cloud sync with a connection test, user or project scope, and which parts to install (MCP server config, agent rules, the Claude Code hook). It always installs the local (stdio) server; `--mode remote --cloud-url URL` connects agents to sieve cloud's `/mcp` instead, for machines that cannot run Node or Bun (no shell, file tools or hooks). It shows every file it will create or change and writes nothing until you confirm. Existing files keep a `<file>.sieve.bak` copy; other servers, hooks and settings are preserved; reruns replace sieve's own entries.

- Secrets are never written: configs reference `$SIEVE_API_KEY` in each client's syntax (`${SIEVE_API_KEY}` for Claude Code and Gemini CLI, `${env:SIEVE_API_KEY}` for Cursor), and setup prints the `export` line for your shell profile.
- The local entry uses the absolute path of the node or bun binary that ran setup (`process.execPath`), because GUI-launched clients often lack version-manager folders or `~/.bun/bin` on `PATH`. Claude Code hooks use the same form: `"<runtime path>" "<hook file>"`. That makes project-scope local configs machine-specific, so setup defaults to user scope for local and project scope for remote.
- Claude Code user scope goes through `claude mcp add-json --scope user` instead of editing `~/.claude.json`. Cursor user rules live in its settings UI, so setup tells you to paste them there.
- `sieve setup` skips Claude Code (MCP server, rules and hooks) when the settings enable a plugin whose key starts with `sieve@` (the most specific of `.claude/settings.local.json`, `.claude/settings.json` and `~/.claude/settings.json` wins), and still configures Cursor and Gemini CLI.
- Configs written from an `npx` or `bunx` run would point into a temporary cache; setup warns when it detects one.
- Non-interactive: `setup --yes --agents claude,cursor --scope user --mode local [--cloud-url URL] [--skip hook,rules] [--dir PATH]`.

`doctor` checks, and prints a fix for anything wrong (exit code 1 on a failure, `--json` for scripts, `--skip-e2e` to skip the live session):

| Area | What it verifies |
|---|---|
| Runtime | Node (24.2 or newer) or Bun (1.2 or newer) version, SQLite FTS5 with the trigram tokenizer |
| Daemon | running or startable, socket directory permissions, stale build |
| Local session | starts a real session through the daemon, lists the 11 tools, calls `sieve_stats`, reports the cloud sync line |
| Project | where the index lives and what is in it, old in-repo indexes waiting to move or left over, sync events rejected or waiting in the outbox |
| Each agent, project and user scope | config parses (or the Claude Code plugin is enabled), the runtime binary and sieve entry exist and belong to this checkout, referenced env vars are set, Cursor has `SIEVE_ROOT`, remote `/mcp` answers with your key, cloud sync accepts your key, rules are present and current |
| Claude Code hook | runs the configured hook command on a large and a small file and checks it denies only the large one; warns if `SIEVE_HOOKS=off` or the hook exists without a sieve server |
| Session journal | runs the configured session hook against a throwaway `SIEVE_HOME`: records a prompt, starts a new session and checks the prompt comes back in the injected summary; warns when one of the four events is missing |

## Per-agent configs

These are what `setup` writes; use them if you prefer to edit files yourself. Replace `/ABS/PATH/node` with the output of `which node` (or `which bun`) and `/ABS/PATH/@agungkes/sieve` with the installed package folder (`npm root -g` prints the folder that contains `@agungkes`). For a checkout run by Bun, use the Bun binary and `/ABS/PATH/sieve/packages/mcp/src/index.ts` instead.

### Claude Code (`.mcp.json` in the project root)

```json
{
  "mcpServers": {
    "sieve": {
      "command": "/ABS/PATH/node",
      "args": ["/ABS/PATH/@agungkes/sieve/dist/cli.mjs"],
      "env": {
        "SIEVE_ENV_ALLOW": "GITHUB_TOKEN",
        "GITHUB_TOKEN": "${GITHUB_TOKEN}"
      }
    }
  }
}
```

Or from the CLI: `claude mcp add sieve --scope project -- /ABS/PATH/node /ABS/PATH/@agungkes/sieve/dist/cli.mjs`.

### Cursor (`.cursor/mcp.json`)

```json
{
  "mcpServers": {
    "sieve": {
      "command": "/ABS/PATH/node",
      "args": ["/ABS/PATH/@agungkes/sieve/dist/cli.mjs"],
      "env": {
        "SIEVE_ROOT": "${workspaceFolder}",
        "SIEVE_ENV_ALLOW": "GITHUB_TOKEN",
        "GITHUB_TOKEN": "${env:GITHUB_TOKEN}"
      }
    }
  }
}
```

### Gemini CLI (`.gemini/settings.json`)

```json
{
  "mcpServers": {
    "sieve": {
      "command": "/ABS/PATH/node",
      "args": ["/ABS/PATH/@agungkes/sieve/dist/cli.mjs"],
      "env": {
        "SIEVE_ROOT": "/ABS/PATH/your-project",
        "SIEVE_ENV_ALLOW": "GITHUB_TOKEN",
        "GITHUB_TOKEN": "$GITHUB_TOKEN"
      },
      "timeout": 60000
    }
  }
}
```

The `GITHUB_TOKEN` lines are optional. Without them `sdk.apis.github` works unauthenticated at 60 requests per hour.

## Agent rules and hooks

`templates/AGENT_RULES.md` is the snippet that tells an agent how to use sieve: recall at session start, code mode for multi-step work, index instead of pasting large output, remember decisions. Paste it into `CLAUDE.md`, `AGENTS.md`, `GEMINI.md` or Cursor rules.

For Claude Code, one command installs both the rules and an enforcement hook into a project:

```sh
bun run setup:hooks /path/to/your-project      # from packages/mcp
sieve setup-hooks                              # from inside the project
```

It merges a `PreToolUse` hook into `.claude/settings.local.json` (other settings and hooks are kept) and adds the rules to `CLAUDE.md` between `<!-- sieve:start -->` and `<!-- sieve:end -->`. Running it again replaces sieve's entries instead of adding new ones. If `settings.local.json` is not valid JSON it stops without changing anything.

The hook (`hooks/pre-tool-use.ts`, shipped as `dist/hooks/pre-tool-use.mjs`, about 50 ms per call) denies, with a message pointing to the right sieve tool:

| Call | Denied when | Let through |
|---|---|---|
| `Read` | the file is over 16 KB and neither `offset` nor `limit` is set | images, PDFs, notebooks, small files, ranged reads |
| `WebFetch` | always | |
| `Bash` | `curl`/`wget` to a public host | localhost and private IPs, hosts in `SIEVE_ALLOW_HOSTS` (comma-separated, subdomains included), `-o`/`-O`/`> file` downloads, `-I`, commands containing `# sieve-allow` |
| `Bash` | the session journal shows the same command printed 16 KB or more the last time it ran in this project | the second attempt in the same session, commands whose last run was smaller, `# sieve-allow`, `SIEVE_SESSION=off` |

The journal check declines once per session and suggests `sieve_execute` with an `intent`; the decline is recorded, so sending the command again runs it. It never creates an index for a folder sieve has not seen.

It fails open: bad input, any error, or `SIEVE_HOOKS=off` lets the call through. Install the hook only where the sieve MCP server is configured, otherwise the agent is pointed at tools it does not have.

## Upgrade and uninstall

`sieve_upgrade` (tool) and `sieve upgrade` (CLI) work like context-mode's `ctx_upgrade`: they do not download anything by themselves, they bring the integrations in line with the sieve that is running.

- Finds every place sieve is configured (Claude Code, Cursor, Gemini CLI; project and user scope) and rewrites what is out of date: MCP entries pointing at an old checkout or runtime path, agent rules from an older template, Claude Code hooks pointing at another checkout, still in the old `bun run .../hooks/*.ts` form, or missing events. Components added in newer versions are installed too, for example the session journal for local Claude Code installs (skipped when `SIEVE_SESSION=off`). Other servers, hooks and file contents are left alone, and files keep a `.sieve.bak` copy.
- Reports where sieve runs from. In a git checkout it fetches and says how many commits it is behind; `pull: true` / `--pull` fast-forwards a clean checkout and runs `bun install` (the daemon restarts itself on the next session because the code hash changes). Installed as a package, it points at `bun add -g @agungkes/sieve@latest`.
- `mode: "uninstall"` / `--uninstall` removes the MCP entries, the sieve rules block (or the Cursor rule file), and sieve's hooks from every settings file, and stops the daemon. `~/.sieve` (every project's index, memories and journal) is deleted only with `purge_data: true` / `--purge-data`.
- Output is a before/after table. Restart the agents afterwards.
- Moving from `sieve setup` to the plugin: run `sieve upgrade --uninstall` once so setup's own Claude Code entries do not run next to the plugin's (the plugin stays; `sieve doctor` warns while both exist). Run `sieve setup` again afterwards if you also use Cursor or Gemini CLI.

## Session journal

sieve keeps a journal of each session in the project's index, so a new session (or the same session after Claude Code compacts its context) can pick up where the last one stopped. The design follows context-mode's, with a few deliberate differences.

- What is recorded: prompts, shell commands with their output, edited file paths (never contents), failed tool calls with their error, `AskUserQuestion` decisions, and sieve's own tool calls (memories get their own kind). Successful reads, searches, web fetches and other MCP calls are recorded only when their output is over 4 KB, and then the output is indexed so `sieve_search` can find it.
- Size and secrets: every body is capped at 4 KB; anything longer is indexed in full and the event keeps a `source_id`. The event is written before the output is indexed, so a hook killed while indexing keeps it. Output over 1 MB is indexed after the hook has exited, by a detached `session.mjs --index-pending` process: the hook writes a job file to `~/.sieve/pending/`, and the indexer commits 64 chunks at a time with a short pause so other hooks still get the write lock (the source has kind `pending` until the last piece). A job whose indexer died is picked up again by the next indexer or on `SessionStart` after 10 minutes. Before anything is stored, credentials are masked (provider tokens such as `sk-...`, `ghp_...`, `AKIA...`, `xox...`, JWTs, `Bearer` values, `KEY=value` / `password: value` pairs, URL credentials, private keys) and email addresses become `[email]`. `.env` contents are never stored.
- Where: the `session_events` table in `~/.sieve/projects/<id>/index.db`, keyed by Claude Code's session id and the checkout folder. Events older than 365 days are pruned (`SIEVE_SESSION_DAYS`); memories are not affected.
- Claude Code: `setup` installs `hooks/session.ts` (`dist/hooks/session.mjs` in the npm package) on `PostToolUse`, `PostToolUseFailure`, `UserPromptSubmit` and `SessionStart` (the "Session journal" component, on by default for local mode). On `SessionStart` it injects a digest of the previous session in this folder; after a compaction or resume it injects the state of the current session. sieve's own tool calls carry Claude's session id (Claude Code sends it in the request `_meta`), so they land in the same session. The hook writes SQLite directly, waits at most 250 ms for the lock, never blocks the agent, and logs failures to `~/.sieve/hook-errors.log`. `SIEVE_SESSION=off` turns it off.
- Other clients (Cursor, Gemini CLI): sieve records its own tool calls, one session per connection, and `sieve_resume` returns the digest. The agent rules tell agents to call it at the start of a session.
- The digest is deterministic, never an LLM summary, and at most 2 KB: `now:` (the last request), then open errors (a failure stays open until the same command or file later succeeds), changed files, decisions, memories saved, earlier requests, sieve calls and indexed output, in that order until the budget runs out, with a count of what did not fit.
- Differences from context-mode: a new session gets the previous session's digest instead of a pointer to it; bodies are capped and redacted instead of stored whole; events are pruned after a year instead of living as long as the project.

## Example: discover, then execute

`sieve_discover({ query: "github issues" })` returns:

```ts
sdk.apis.github.issues: issues(owner: string, repo: string, query?: { state?: "open" | "closed" | "all"; ... }): Promise<Array<{ number: number; title: string; labels: { name: string }[]; pull_request?: { url: string }; ... }>>
```

Then one `sieve_execute` call does the work:

```ts
const issues = await sdk.apis.github.issues("oven-sh", "bun", { state: "open", per_page: 100 });
const byLabel = Object.groupBy(issues.filter((i) => !i.pull_request).flatMap((i) => i.labels), (l) => l.name);
console.log(Object.entries(byLabel).map(([k, v]) => `${k}: ${v!.length}`).sort().join("\n"));
```

## Adding your own API

1. Write a client in `src/sdk/` with `createRestClient` from `src/sdk/http.ts` (see `createGitHubClient` for the pattern: typed response interfaces, one method per endpoint, `rest` as an escape hatch).
2. Add it under `apis` in `src/sdk/index.ts`.
3. Add one `Capability` entry per method in `src/registry/capabilities.ts`. `bun test` fails if an entry points at a method that does not exist on `sdk`.
4. If it needs a secret, pass it in the client config `env` and list it in `SIEVE_ENV_ALLOW`.

## How indexing works

- Chunker (`packages/core/src/text.ts`): splits on Markdown headings and blank lines into chunks of at most 4,096 bytes. A fenced code block stays in one chunk; a single fence larger than 4 KB is cut by lines and every piece is re-wrapped in the same fence. Each chunk keeps its heading path (`Install > macOS`).
- HTML goes through `htmlparser2` (plain JavaScript, so Node, Bun and the cloud Worker run the same code): `script`, `style`, `nav`, `head`, `svg`, `iframe`, `noscript`, `template` and `button` are dropped; headings, lists, links, tables and `<pre>` become Markdown.
- Two FTS5 tables share one content table: `chunks_porter` (`porter unicode61`) for natural language and `chunks_trigram` for substrings such as `src/db/fts.ts` or `parseConf`. Both rank with BM25 (headings weighted 2x), then merge with `score = Σ 1 / (60 + rank)`. User input is always quoted, so FTS5 operators cannot break a query; if both tables return nothing, a `LIKE` substring scan runs instead.
- Dedup: `source_id` is a hash of the content, so indexing identical output twice reuses the first copy.
- Folding (`src/fold.ts`): see "Output folding" in the overview.

## Memory and cloud sync

Notes live in the `memories` table. Each note is also indexed as a source with kind `memory` (its id is a hash of the key), so the dual-FTS search covers it and `sieve_search` finds notes next to indexed output. Saving the same key again replaces the text and its index entries.

Cloud sync is off until you link a repo (`sieve login` once, then `sieve link` per repo) or set `SIEVE_CLOUD_URL` (see `.env.example`).

- `sieve login [--cloud-url URL]` opens the console in the browser, you approve the code shown in the terminal, and the CLI stores an account key for this machine in `~/.sieve/credentials.json` (mode 0600). An account key can read your profile, list and create projects, and mint project keys; nothing else. `sieve whoami` asks the cloud who you are, lists your projects and says whether the current folder is linked.
- `sieve link [--project SLUG] [--name NAME] [--workspace NAME]` connects the current repo to a cloud project. The repo is recognised by its index id (`<repo>-<first commit>`, the same for every worktree and clone), scoped to you: if one of your projects (yours first, then ones you were invited to) was linked from this repo, it is joined; otherwise a new project you own is created, named after the repo. If you are in a team's workspace, the CLI asks where a new project goes, because everyone in that workspace can open it; `--workspace` (a name, an id or `personal`) answers in advance and is required when there is no terminal to ask in. An invited teammate therefore lands in the shared project, and anyone else with the same repo gets a project of their own. `--project` picks a project by slug instead. A project key for this machine is stored next to the account key, and the link itself lives in `~/.sieve/projects/<id>/cloud.json`, so nothing is written to the repo. Folders without a commit need `--project`. `sieve unlink` stops syncing the repo. Repos you never link stay local.
- The daemon uses a link when the session has no `SIEVE_CLOUD_URL`/`SIEVE_API_KEY`, so configs need no env vars, and stored keys are only sent to the cloud they were minted for. `sieve logout` revokes the account key and every stored project key. `sieve auth status` shows the login without a network call. `sieve setup` offers the login and the link; remote Claude Code configs then use `headersHelper` (`sieve auth header`, the current folder's project key) instead of `$SIEVE_API_KEY`. Cursor and Gemini CLI still read `$SIEVE_API_KEY` in remote mode (`export SIEVE_API_KEY="$(sieve auth token)"`).
- Env vars still work and win over the login. Put them in the MCP client's `env` block or your shell. When sieve runs on Bun, Bun also loads `.env` from the directory it starts in, so the project's `.env` works too; Node does not load it.
- Login and link both write to `~/.sieve`, which the Claude Code plugin's server reads, so plugin users run them through `npx @agungkes/sieve`.

Sync protocol:

- Push. `sieve_remember` with scope `cloud` and `sieve_index` with `share_to_cloud` write an event to `sync_outbox` and start a flush in the background, so the tool replies at once. The worker also retries every 60 s. Sent events are deleted. Network errors, 5xx, 401, 403, 408 and 429 leave events pending; any other 4xx marks the batch `failed` so it cannot block newer events.
- Report. Every 60 s, if anything changed, the server sends `/v1/sync/report`: daily totals per machine (bytes intercepted and sent, bytes read through the sdk and printed, tool calls) and the 2 KB digest of each session with new events. Digests are built from the redacted journal. The console shows usage to the whole project and sessions only to the member who recorded them. `SIEVE_CLOUD_SESSIONS=off` sends usage only. Reports are not part of the event log, so other machines never pull them.
- Pull. `sieve_recall` fetches remote events (up to 10 pages while the server reports `has_more`). Notes merge by key, last `updated_at` wins. Shared chunks are imported with kind `shared` and never overwrite local data. Every pulled event is validated; invalid ones are skipped.
- Size limit. One event may carry at most 1.5 MB (`MAX_EVENT_PAYLOAD_BYTES`), because D1 caps rows at 2 MB. `sieve_index` still indexes a larger source locally and says it was not shared.
- Offline. With no URL, or an unreachable one, every tool keeps working on local data and the outbox keeps growing until a push succeeds. `sieve_stats` shows `Offline / Local-Only` or `Connected`, plus the pending count.
- Not synced: deletes (there is no forget tool yet), and switching a note from `cloud` back to `local` does not remove it remotely.

The cloud side is `apps/cloud` in this repo (Cloudflare Worker + D1). The wire format, limits and validation live in `packages/core` and are imported by both sides, so the two cannot drift apart. Each API key belongs to one project: leave `SIEVE_PROJECT_ID` empty and the key decides, or set it and the server rejects a mismatch with 403. `adapter.search()` calls the cloud's FTS search but no tool uses it yet; `sieve_recall` searches the local copy.

## Security model

- `sieve_execute` and `sieve_batch` run code as your user, in a child process with cwd set to the project root. The child gets an allowlisted environment (`PATH`, `HOME`, `USER`, `LANG`, `TERM`, `TMPDIR`, `TZ` plus anything in `SIEVE_ENV_ALLOW`), its own process group (a timeout kills grandchildren too) and a 16 MB output cap. It is not a filesystem or network sandbox. Wrap the server in a container or `sandbox-exec` if you need that.
- `sdk.fs.*` and `sieve_index({ path })` resolve symlinks and refuse paths outside the project root. Shell commands can still read anything your user can.
- `.env` files (`.env`, `.env.local`, ...) are never returned by `sdk.fs.list` or searched by `sdk.fs.grep`, in a git repo or not, and `sieve_index` refuses to index them, so secrets do not end up in the search index. `sdk.fs.read(".env")` still works when a script asks for it by name. Outside git, listing also skips `node_modules`, `.git` and `.sieve`.
- `sdk.git.status()` returns `{ isRepo: false, branch: "", files: [] }` outside a git repo, and `sdk.git.log()` / `sdk.git.diff()` return `[]` / `""`, instead of throwing.
- `sieve_index({ url })` refuses loopback, RFC 1918, link-local, CGNAT, multicast, `::1`, `fc00::/7`, `fe80::/10` and IPv4-mapped forms of those, on the first request and on every redirect (max 5). The check runs inside the socket's DNS lookup, so the address that was checked is the address the connection uses: a DNS-rebinding server cannot answer "public" to the check and "127.0.0.1" to the connection. Bodies are capped at 10 MB with a 15 s timeout.
- `sdk.http.*` inside scripts is not SSRF-guarded on purpose, so scripts can reach local dev APIs.
- `language: "python"` uses the first of `python3`, `python` or the Windows `py -3` launcher found on `PATH` (the Microsoft Store stub is skipped) and runs it with `-I -X utf8`: `PYTHON*` variables and user site-packages are ignored, the temp script's folder is not on `sys.path`, and output is UTF-8 on every OS. It gets the same env allowlist, cwd, timeout, output cap and indexing as the other languages, but no `sdk`; use TypeScript when a script needs the sdk. `doctor` shows which Python it found.
- Cloud sync sends note text, shared chunks, usage totals and session digests (unless `SIEVE_CLOUD_SESSIONS=off`) to `SIEVE_CLOUD_URL` and nothing else; exec output stays local unless you index it with `share_to_cloud`. Use an `https://` URL outside local development. `SIEVE_API_KEY` is not in the script env allowlist.

## Claude Code plugin

The plugin is listed in the `agungkes/sieve-plugins` marketplace, which installs this package from npm. It brings everything `sieve setup` would write for Claude Code:

- the MCP server (`node ${CLAUDE_PLUGIN_ROOT}/dist/cli.mjs`, with `SIEVE_ROOT=${CLAUDE_PROJECT_DIR}`), declared in `.claude-plugin/plugin.json`;
- the `PreToolUse` hook for `Read`, `WebFetch` and `Bash`, and the session journal hook on `PostToolUse`, `PostToolUseFailure`, `UserPromptSubmit` and `SessionStart` (`hooks/hooks.json`);
- the agent rules: a plugin cannot edit `CLAUDE.md`, so the session hook injects `templates/AGENT_RULES.md` on `SessionStart` (the `SessionStart` entry passes `--rules`).

Claude Code reads an npm-sourced plugin's version only from `plugin.json`, so it must follow the package version. `bun run version` copies it there (`scripts/sync-plugin-version.ts` at the repo root), and a test in `test/setup.test.ts` fails if the manifest version, the hook events or the hook matcher drift from `package.json` and setup's own values. Users update the plugin with `/plugin` or `claude plugin update sieve@sieve-plugins`.

`sieve doctor` counts the plugin as configured, and `sieve setup` skips Claude Code while it is enabled.

## Building and smoke testing

In `packages/mcp`, `bun run build` (`scripts/build.ts`) writes the `dist/` bundles (`dist/cli.mjs`, `dist/hooks/*.mjs`, `dist/sdk.mjs`) with every dependency inlined. `bun run check` also smoke-tests them with `scripts/smoke.mjs`, which runs `dist` with the current runtime: daemon session, execute, index/search, memory, hooks.

## Source layout

```text
src/
  index.ts               CLI: stdio proxy (default), `setup`, `doctor`, `daemon`, `daemon status|stop`, `setup-hooks`
  runtime.ts             package root, entry files (sources under Bun, dist/*.mjs bundles otherwise), which, sha256, stdin, Windows .cmd shims
  setup/setup.ts         interactive and --yes installer: plan, confirm, apply with backups
  setup/doctor.ts        integration checks with fixes, --json
  setup/targets.ts       per-agent config paths, entries and env-reference syntax
  setup/probe.ts         live checks: local session, remote /mcp, sync API key
  setup/files.ts         JSON merge that refuses invalid files, marked-block upsert and removal
  setup/upgrade.ts       sieve_upgrade / `upgrade`: refresh or uninstall integrations, code status and pull
  server.ts              createSieveServer(project): the eleven tools, journaling of sieve's own calls
  session/events.ts      hook payload -> journal event, 4 KB bodies, pruning
  session/deferred.ts    indexing of session output over 1 MB in a detached process, job files in ~/.sieve/pending
  session/redact.ts      credential and email masking before anything is stored
  session/summary.ts     deterministic 2 KB session digest, sieve_resume, previous-session lookup
  session/steer.ts       one-time decline of shell commands whose journaled output was large
  fold.ts                deterministic output folding (tests, progress, stack frames, repeats, grep, JSON)
  project.ts             per-root context (SQLite handle, sync worker), cached by the daemon
  daemon/daemon.ts       unix-socket daemon, one MCP session per connection, idle exit, build check
  daemon/proxy.ts        stdio bridge with auto-spawn and initialize replay
  daemon/common.ts       socket path, handshake, build hash, socket transport
  sdk/index.ts           the `sdk` object injected into scripts
  sdk/http.ts            fetchJson, createRestClient, GitHub REST wrapper
  sdk/workspace.ts       root-confined fs.read/list/grep, git log/status/diff
  registry/capabilities.ts  signatures + keyword search for sieve_discover
  db/sqlite.ts           small bun:sqlite-style wrapper over node:sqlite (works on Node and Bun)
  db/client.ts           SQLite setup (WAL, busy_timeout 5000), schema, savings metrics
  db/fts.ts              dual FTS5 index + RRF search
  db/memory.ts           memory upsert (last write wins), recall
  sync/adapter.ts        HTTP client for the @agungkes/sieve-core endpoints (5 s timeout)
  sync/worker.ts         outbox flush, pull/apply, status line
  sandbox/runner.ts      node:child_process spawn with env allowlist, timeout, output cap
  sandbox/net-guard.ts   SSRF guard: connect-time DNS check (rebinding-safe), redirect re-checks
hooks/pre-tool-use.ts    Claude Code PreToolUse hook (large reads, WebFetch, curl/wget, commands known to print a lot)
hooks/session.ts         Claude Code session journal hook (PostToolUse, PostToolUseFailure, UserPromptSubmit, SessionStart)
hooks/hooks.json         hooks of the Claude Code plugin
.claude-plugin/plugin.json  Claude Code plugin manifest (MCP server; version follows package.json)
scripts/install-hooks.ts `setup:hooks`: dev wrapper around installHooks in setup/setup.ts
scripts/build.ts         `build`: bundles dist/cli.mjs, dist/hooks/*.mjs and dist/sdk.mjs
scripts/smoke.mjs        runs dist with the current runtime: daemon session, execute, index/search, memory, hooks
templates/AGENT_RULES.md agent rules snippet for CLAUDE.md / AGENTS.md / GEMINI.md / Cursor
test/sieve.test.ts       unit tests, in-process stdio test, shared-daemon test
test/hooks.test.ts       hook decisions, hook process, installer merge
test/setup.test.ts       setup plans per agent/scope/mode, idempotency, doctor pass/fail cases
test/upgrade.test.ts     refresh of stale installs, uninstall, code status and fast-forward
test/review-fixes.test.ts  non-git sdk behavior, .env exclusion, query aliases, labels, discover "all"
```

Chunking, HTML to Markdown, RRF, snippets, the private-IP check and the memory formatter live in `packages/core` because the cloud Worker uses them too.
