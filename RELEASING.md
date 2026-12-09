# Releasing

Two packages are published to npm, always with the same version:

| Package | Folder | Contents |
|---|---|---|
| `@agungkes/sieve-core` | `packages/core` | shared protocol, chunker, ranking (TypeScript sources) |
| `@agungkes/sieve` | `packages/mcp` | the MCP server, the `sieve` CLI and the Claude Code plugin (`dist/*.mjs` bundles, runs on Node 24.2+ or Bun) |

`@agungkes/sieve` has no runtime dependencies: `bun scripts/build.ts` (the `build` script, part of `check`) inlines `@agungkes/sieve-core` and every other dependency into `dist/`, and the tarball ships `dist`, `templates`, `hooks/hooks.json`, `.claude-plugin`, `README.md`, `CHANGELOG.md` and `LICENSE`. `apps/cloud` is deployed to Cloudflare, not published.

## Steps

Changes users will notice land with a changeset: `bunx changeset`, pick patch, minor or major, and write one or two sentences for users. The files collect in `.changeset/` until the next release. Internal changes (tests, CI, refactors, the cloud app) need none.

1. `bun run version`: turns the pending changesets into `CHANGELOG.md` entries, bumps both packages to the same version (they are a `fixed` group in `.changeset/config.json`), copies the new version into `packages/mcp/.claude-plugin/plugin.json` (`scripts/sync-plugin-version.ts`; a test fails if they differ) and refreshes the lockfile. Review the result.
2. `bun run check`. In `packages/mcp` this builds `dist/` and runs `scripts/smoke.mjs` against it; `node packages/mcp/scripts/smoke.mjs` repeats the smoke test on Node.
3. Optional local dry run: `bun pm pack` in each package folder and inspect the tarballs (no tests or sources in the sieve tarball, `dist/` present).
4. Commit (`chore(release): v0.1.1`), then tag and push: `git tag v0.1.1 && git push origin main v0.1.1`.
5. The `release` workflow runs the checks, verifies both versions equal the tag, smoke-tests the built `dist/` on Node, packs both packages with `bun pm pack` and publishes core, then sieve, with `npm publish` through npm trusted publishing (OIDC). No token is stored: on npmjs.com each package's settings list GitHub Actions, repository `agungkes/sieve`, workflow `release.yml` as its trusted publisher. A package must exist before it can get a trusted publisher, so a brand new package is published once by hand.

Manual publish, if needed: `bun publish --access public` in `packages/core`, then in `packages/mcp` after `bun run build` there (the tarball takes `dist/` as it is on disk), while logged in with `npm login` (npm asks for the 2FA code).

## After publishing

Users update with `npm install -g @agungkes/sieve@latest` (or `bun add -g @agungkes/sieve@latest`) and then `sieve upgrade`, which rewrites agent configs, rules and hooks for the new version. Claude Code plugin users get the new version through the marketplace, which installs the plugin from npm.
