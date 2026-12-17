# sieve

sieve is a local MCP server that keeps large tool output out of your coding agent's context. It also stores memories across sessions and keeps a journal of each session so the next one can pick up where the last stopped. It works with Claude Code, Cursor and Gemini CLI.

- Code mode: the agent reads TypeScript signatures with `sieve_discover`, then runs one script with `sieve_execute`. The script gets a typed `sdk` (HTTP, REST clients, GitHub, project files, git) and prints only the result.
- Output over 4 KB is indexed in a local SQLite full-text index and replaced by a short digest. The agent pulls back what it needs with `sieve_search`.
- Memories are saved by key and found again with `sieve_recall`. They can sync between machines through a sieve cloud project.
- A session journal records prompts, commands, errors and edited files, and `sieve_resume` returns a 2 KB digest of the previous session.

## Requirements

- [Node.js](https://nodejs.org) 24.2 or newer, or [Bun](https://bun.sh) 1.2 or newer.
- Python 3 is optional. It is used only when `sieve_execute` runs Python.

## Quick start

### Claude Code

The plugin is the recommended way. It is listed in the [agungkes/sieve-plugins](https://github.com/agungkes/sieve-plugins) marketplace:

```
/plugin marketplace add agungkes/sieve-plugins
/plugin install sieve@sieve-plugins
```

Start a new session afterwards. The plugin runs `node`, so Node 24.2 or newer must be on `PATH`. It brings the MCP server, the hooks and the agent rules, so you do not run `sieve setup` for Claude Code.

Claude Code does not auto-update plugins from third-party marketplaces unless you turn it on. To get new versions at startup, open `/plugin`, go to Marketplaces, select `sieve-plugins` and enable auto-update.

### Cursor, Gemini CLI, or Claude Code without the plugin

```sh
npm install -g @agungkes/sieve     # or: bun add -g @agungkes/sieve
cd /path/to/your/project
sieve setup
sieve doctor
```

`sieve setup` skips Claude Code when your settings enable the sieve plugin, and still configures Cursor and Gemini CLI.

Do not run `sieve setup` through `npx` or `bunx`: the configs would point into a temporary cache. Install globally first.

### Using the CLI next to the plugin

The plugin does not put `sieve` on `PATH`. Run `npx @agungkes/sieve <command>` for what the plugin does not cover:

- `login` and `link` for cloud sync.
- `doctor` to check the install (it counts the plugin as configured).
- `upgrade --uninstall`, once, if you are moving from `sieve setup` to the plugin, so setup's Claude Code entries do not run next to the plugin's.

## Tools

| Tool | What it does |
|---|---|
| `sieve_discover` | Returns signatures and examples for the `sdk` helpers that match a keyword. |
| `sieve_execute` | Runs TypeScript or JavaScript with `sdk`, Python, or a shell command, and indexes output over 4 KB. |
| `sieve_batch` | Runs several shell commands, indexes each output and returns the snippets that match your queries. |
| `sieve_index` | Indexes a URL, a project file or raw text, and returns only its id and size. |
| `sieve_search` | Searches everything indexed in this project, memories included. |
| `sieve_forget` | Removes indexed sources from this project's index by id, for content indexed by mistake. |
| `sieve_remember` | Saves or replaces a note under a key. |
| `sieve_recall` | Pulls cloud updates, then returns the notes that match a query, or the newest ones. |
| `sieve_resume` | Returns a 2 KB digest of a recorded session, the previous one by default. |
| `sieve_stats` | Reports how many bytes and estimated tokens sieve kept out of the context, plus the cloud sync status. |
| `sieve_upgrade` | Updates every sieve config, rule and hook on the machine to the running version, or removes them. |

## Commands

| Command | What it does |
|---|---|
| `sieve setup` | Connects Claude Code, Cursor and Gemini CLI (interactive; `--yes` for scripts). |
| `sieve doctor` | Checks the install and prints a fix for each problem (`--json` for scripts). |
| `sieve upgrade` | Updates every integration to this version. `--uninstall` removes them. |
| `sieve login` | Signs in to a sieve cloud through the browser (`--cloud-url URL`). |
| `sieve whoami` | Shows who you are logged in as, your projects and this folder's link. |
| `sieve link` | Syncs this repository with a cloud project, creating one if needed (`--workspace NAME` picks the workspace for a new one). |
| `sieve unlink` | Stops syncing this repository. |
| `sieve logout` | Revokes the stored keys and forgets them. |
| `sieve auth status` | Shows the login without a network call. |
| `sieve daemon status`, `sieve daemon stop` | Shows or stops the shared background daemon. |
| `sieve setup-hooks [dir]` | Installs only the Claude Code hook and the `CLAUDE.md` rules, without prompts. |

## Cloud sync

Cloud sync is optional and off by default. It needs a sieve cloud deployment, which is a separate service. Run `sieve login` once per machine, then `sieve link` in each repository you want to sync. Repositories you never link stay local.

A linked repository syncs notes saved with cloud scope, content you index with `share_to_cloud`, daily usage totals and the 2 KB digest of each session. Command output, the full journal and the rest of the index stay on your machine. Set `SIEVE_CLOUD_SESSIONS=off` to send usage only.

Without a network, every tool keeps working on local data and pending events wait in an outbox.

## Configuration

| Variable | Effect |
|---|---|
| `SIEVE_ROOT` | Project root. Defaults to the folder the client starts the server in. |
| `SIEVE_HOME` | Moves indexes and the daemon socket away from `~/.sieve`. |
| `SIEVE_ENV_ALLOW` | Extra environment variables passed to scripts and commands, for example `GITHUB_TOKEN`. |
| `SIEVE_HOOKS=off` | Turns off the Claude Code hooks. |
| `SIEVE_ALLOW_HOSTS` | Hosts the hook lets `curl` and `wget` reach, comma-separated, subdomains included, for example `coda.io,atlassian.net`. |
| `SIEVE_SESSION=off` | Turns off the session journal. |
| `SIEVE_SESSION_DAYS` | Days to keep journal events (default 365). |
| `SIEVE_CLOUD_URL`, `SIEVE_API_KEY`, `SIEVE_PROJECT_ID` | Cloud settings. They take precedence over `sieve login`. |
| `SIEVE_CLOUD_SESSIONS=off` | Sends usage to the cloud but no session digests. |
| `SIEVE_NO_DAEMON=1` | Runs the server inside the stdio process instead of the shared daemon. |
| `SIEVE_DAEMON_SOCKET` | Moves the daemon socket. |
| `SIEVE_DAEMON_IDLE_MS` | Idle time before the daemon exits (default 15 minutes). |

In Claude Code, the hook declines a `curl` or `wget` to a public host, and declines once per session a shell command whose last run printed 16 KB or more. Add `# sieve-allow` to a command, or list the host in `SIEVE_ALLOW_HOSTS`, to let it through.

<details><summary>Manual MCP config</summary>

This is what `sieve setup` writes for Claude Code in `.mcp.json`. Use absolute paths: `which node` for the runtime and `npm root -g` for the folder that contains `@agungkes`.

```json
{
  "mcpServers": {
    "sieve": {
      "command": "/ABS/PATH/node",
      "args": ["/ABS/PATH/@agungkes/sieve/dist/cli.mjs"]
    }
  }
}
```

Cursor and Gemini CLI take the same command and arguments. Cursor also needs `"env": { "SIEVE_ROOT": "${workspaceFolder}" }`.

</details>

## Privacy and safety

- Everything stays in `~/.sieve` on your machine unless you link a repository to a cloud project or set `SIEVE_CLOUD_URL`.
- Scripts and commands run as your user with an allowlisted environment (`PATH`, `HOME`, `USER`, `LANG`, `TERM`, `TMPDIR`, `TZ` plus `SIEVE_ENV_ALLOW`). This is not a filesystem or network sandbox.
- `sdk.fs` and `sieve_index` refuse paths outside the project root.
- `.env` files are never listed, searched or indexed.
- Journal entries are capped at 4 KB, and credentials and email addresses are masked before anything is stored.
- `sieve_index` refuses URLs that resolve to loopback or private addresses, on every redirect too.
- sieve makes no LLM calls.

## Updating and uninstalling

Plugin: update or remove it with `/plugin` (or `claude plugin update sieve@sieve-plugins`), or enable auto-update for the `sieve-plugins` marketplace in `/plugin` so Claude Code updates it at startup. Start a new session after an update; the background daemon restarts on its own when the version changes.

CLI install:

```sh
npm install -g @agungkes/sieve@latest     # or: bun add -g @agungkes/sieve@latest
sieve upgrade                             # rewrite configs, rules and hooks for the new version
sieve upgrade --uninstall                 # remove sieve from every agent
sieve upgrade --uninstall --purge-data    # also delete ~/.sieve (indexes, memories, journal)
```

Restart your agents afterwards.

MIT license.
