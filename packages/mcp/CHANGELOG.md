# @agungkes/sieve

## 0.3.0

### Minor Changes

- 17a71c2: Digests of large output now end with the test runner's summary lines (such as `5 failed`), merge error lines that differ only in paths or numbers, and fold Playwright attachment blocks to one line. `sieve_search` with several queries no longer repeats a chunk an earlier query returned. The new `sieve_forget` tool removes indexed sources by id, and `SIEVE_ALLOW_HOSTS` lets the hook pass `curl`/`wget` to listed hosts.
- 2de0701: `sieve link` knows cloud workspaces. When it creates a project and you are in a team's workspace, it asks whether the project goes there or in your personal workspace; `--workspace NAME` answers in advance and is needed in scripts. Older versions keep working and always create in the personal workspace.

### Patch Changes

- 90c5a8a: The minute-by-minute cloud usage report and `sieve_resume` with a session id prefix no longer scan the whole session journal, so a long journal no longer stalls the background server for a fraction of a second each minute.
- 2381b52: The session hook no longer runs into Claude Code's 5 second hook limit on very large command output: output over 1 MB is indexed by a background process after the hook returns, and the journal event is saved first, so a killed hook no longer drops it. Looking up a command's last run (for the large-output check) and the previous session no longer scan the whole journal.
- b7e894c: Search snippets stay centered on the match when the text or the query contains characters whose lower case has a different length (such as Turkish `İ`), and never start in the middle of an emoji or other character outside the Basic Multilingual Plane.

## 0.2.2

### Patch Changes

- A shorter README: requirements, quick start (plugin first), tools, commands, cloud sync, configuration and privacy. Internals moved out of the published docs.

## 0.2.1

### Patch Changes

- The README starts with the Claude Code plugin and lists what still needs the `sieve` CLI next to it (cloud login and link, doctor, moving off `sieve setup`).

## 0.2.0

### Minor Changes

- 5815622: sieve now runs on Node 24.2 or newer as well as Bun, so users no longer need Bun. The package ships self-contained bundles with no dependencies, works with `npx @agungkes/sieve` and `bunx @agungkes/sieve`, and runs TypeScript in `sieve_execute` on Bun when it is on PATH, otherwise on Node. It is also a Claude Code plugin: the MCP server, the hooks and the agent rules in one install, and `sieve setup` and `sieve doctor` recognize it. Run `sieve upgrade` after updating so existing configs point at the new entry files.

## 0.1.1

Not published to npm; these changes first shipped in 0.2.0.

### Patch Changes

- aa5dcd3: `sieve setup` no longer asks for local or remote: it installs the local server, which can still sync to sieve cloud. Remote stays available as `--mode remote --cloud-url URL` for machines that cannot run Bun.
- @agungkes/sieve-core@0.1.1

## 0.1.0

First release: the local MCP server with ten `sieve_*` tools (sandboxed execution with output folding and indexing, full-text search, URL indexing, memories, session resume and stats), the `sieve` CLI (`setup`, `doctor`, `upgrade`, `login`, `link`, `whoami`) and the Claude Code hooks for large reads, WebFetch, curl and session journaling.

