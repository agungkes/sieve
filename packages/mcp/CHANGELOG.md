# @agungkes/sieve

## 0.1.1

### Patch Changes

- aa5dcd3: `sieve setup` no longer asks for local or remote: it installs the local server, which can still sync to sieve cloud. Remote stays available as `--mode remote --cloud-url URL` for machines that cannot run Bun.
- @agungkes/sieve-core@0.1.1

## 0.1.0

First release: the local MCP server with ten `sieve_*` tools (sandboxed execution with output folding and indexing, full-text search, URL indexing, memories, session resume and stats), the `sieve` CLI (`setup`, `doctor`, `upgrade`, `login`, `link`, `whoami`) and the Claude Code hooks for large reads, WebFetch, curl and session journaling.

