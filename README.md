# sieve

A Bun workspace with the sieve MCP server and its cloud sync API.

```text
apps/
  cloud/       @sieve/cloud          Cloudflare Worker + D1: sync API, remote MCP over HTTP, web console
packages/
  mcp/         @agungkes/sieve       local MCP server over stdio (Node 24.2+ or Bun), backed by one shared daemon per machine
  core/        @agungkes/sieve-core  sync protocol, chunker, HTML to Markdown, ranking: shared by both
```

`apps/` holds things you deploy, `packages/` holds things you install or import. Development needs Bun; users of the published `@agungkes/sieve` package need only Node or Bun.

Connect an MCP client either way:

- **stdio** runs `packages/mcp` on your machine: all tools including shell and files, works offline, syncs memories to the cloud when configured.
- **HTTP** talks to the `/mcp` endpoint of `apps/cloud`: memory, search and indexing only, nothing to install.

## Commands (from the repo root)

```sh
bun install
bun run check    # typecheck + tests + build for every workspace (packages/mcp also smoke-tests its dist bundles)
bun run test     # tests only
```

Per workspace: `bun run --filter @agungkes/sieve check`, `bun run --filter @sieve/cloud dev`, and so on.

## Docs

- MCP server install, tools, commands: [`packages/mcp/README.md`](packages/mcp/README.md)
- MCP server internals, client configs, security model: [`packages/mcp/ARCHITECTURE.md`](packages/mcp/ARCHITECTURE.md)
- Cloud API, deploy, API keys: [`apps/cloud/README.md`](apps/cloud/README.md)

## Changing the protocol

Edit `packages/core/src/protocol.ts`, then run `bun run check` at the root. The cloud app's contract test (`apps/cloud/test/contract.test.ts`) runs two real `@agungkes/sieve` sync workers against the real Worker handler, so a change that breaks either side fails there. Existing deployed Workers and installed MCP servers do not update together; keep changes backward compatible (add optional fields, never rename) or add a `/v2` path.
