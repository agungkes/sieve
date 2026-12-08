# Releasing

Two packages are published to npm, always with the same version:

| Package | Folder | Contents |
|---|---|---|
| `@agungkes/sieve-core` | `packages/core` | shared protocol, chunker, ranking (TypeScript sources) |
| `@agungkes/sieve` | `packages/mcp` | the MCP server and the `sieve` CLI (TypeScript sources, runs on Bun) |

`@agungkes/sieve` depends on the exact `@agungkes/sieve-core` version; `bun publish` turns the `workspace:*` range into that version, so core must be published first. `apps/cloud` is deployed to Cloudflare, not published.

## Steps

1. Bump `version` in `packages/core/package.json` and `packages/mcp/package.json` to the same value.
2. `bun install` (refreshes the lockfile) and `bun run check`.
3. Optional local dry run: `bun pm pack` in each package folder and inspect the tarballs (no tests, `workspace:*` replaced).
4. Commit, then tag and push: `git tag v0.1.1 && git push origin main v0.1.1`.
5. The `release` workflow runs the checks, verifies both versions equal the tag, and publishes core, then sieve. It needs a repository secret `NPM_TOKEN` (an npm automation token that can publish under the `@agungkes` scope).

Manual publish, if needed: `bun publish --access public` in `packages/core`, then in `packages/mcp`, while logged in with `bunx npm login`.

## After publishing

Users update with `bun add -g @agungkes/sieve@latest` and then `sieve upgrade`, which rewrites agent configs, rules and hooks for the new version.
