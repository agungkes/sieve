# Releasing

Two packages are published to npm, always with the same version:

| Package | Folder | Contents |
|---|---|---|
| `@agungkes/sieve-core` | `packages/core` | shared protocol, chunker, ranking (TypeScript sources) |
| `@agungkes/sieve` | `packages/mcp` | the MCP server and the `sieve` CLI (TypeScript sources, runs on Bun) |

`@agungkes/sieve` depends on the exact `@agungkes/sieve-core` version; `bun publish` turns the `workspace:*` range into that version, so core must be published first. `apps/cloud` is deployed to Cloudflare, not published.

## Steps

Changes users will notice land with a changeset: `bunx changeset`, pick patch, minor or major, and write one or two sentences for users. The files collect in `.changeset/` until the next release. Internal changes (tests, CI, refactors, the cloud app) need none.

1. `bun run version`: turns the pending changesets into `CHANGELOG.md` entries, bumps both packages to the same version (they are a `fixed` group in `.changeset/config.json`) and refreshes the lockfile. Review the result.
2. `bun run check`.
3. Optional local dry run: `bun pm pack` in each package folder and inspect the tarballs (no tests, `workspace:*` replaced).
4. Commit (`chore(release): v0.1.1`), then tag and push: `git tag v0.1.1 && git push origin main v0.1.1`.
5. The `release` workflow runs the checks, verifies both versions equal the tag, packs both packages with `bun pm pack` and publishes core, then sieve, with `npm publish` through npm trusted publishing (OIDC). No token is stored: on npmjs.com each package's settings list GitHub Actions, repository `agungkes/sieve`, workflow `release.yml` as its trusted publisher. A package must exist before it can get a trusted publisher, so a brand new package is published once by hand.

Manual publish, if needed: `bun publish --access public` in `packages/core`, then in `packages/mcp`, while logged in with `npm login` (npm asks for the 2FA code).

## After publishing

Users update with `bun add -g @agungkes/sieve@latest` and then `sieve upgrade`, which rewrites agent configs, rules and hooks for the new version.
