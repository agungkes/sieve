# @agungkes/sieve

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

