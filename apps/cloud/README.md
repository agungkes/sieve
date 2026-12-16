# @sieve/cloud

Cloud side of sieve, running on Cloudflare Workers with D1. One Worker serves:

- the sync API that local `sieve` daemons push to and pull from (`/v1/sync/*`),
- a remote MCP endpoint (`/mcp`) so an agent can use a project's memories and shared sources without a local daemon,
- a web console (`/`) where people sign up, create projects, invite teammates and manage their API keys,
- a platform admin page (`/admin`) for super admins: users and projects as metadata, bans, project deletion, an audit log,
- the JSON API behind it: better-auth under `/api/auth/*`, project data under `/api/projects/*`, invitations under `/api/invitations/*` and the super admin API under `/api/admin/*`.

Work is split into workspaces, and each workspace holds projects. Anyone can sign up with email and password and create both. People join through invite links: a workspace link opens every project in it, a project link opens that project only. Each person creates their own API keys per project.

## Layout

The app follows Hono's [Cloudflare Workers + Vite](https://hono.dev/docs/getting-started/cloudflare-workers-vite) setup: `@cloudflare/vite-plugin` runs the Worker in workerd during `vite` dev and builds it with `vite build`; `vite-ssr-components` wires the client bundle and stylesheet into the server-rendered page. The console is styled with Tailwind CSS v4 (`@tailwindcss/vite`) and shadcn/ui; `CLAUDE.md` has the styling rules.

The Worker code and the browser code live in separate trees with their own TypeScript settings: `tsconfig.json` covers `src/worker`, the tests and the scripts with Hono JSX; `src/client/tsconfig.json` covers the console with React JSX and DOM types. `bun run check` type-checks both. Imports use aliases instead of `../`: `@/` is `src/client/` and `@worker/` is `src/worker/` (tests also use `@scripts/`). Worker, test and script code never imports `@/`, and the console never imports server code; `test/imports.test.ts` enforces both rules (see CLAUDE.md, Imports).

```text
src/
  worker/                    runs in the Worker (wrangler.jsonc "main": src/worker/index.tsx)
    index.tsx                Hono app: error handling, mounts every route group
    renderer.tsx             HTML shell for the console (Hono JSX + vite-ssr-components)
    env.ts                   bindings, vars and secrets
    routes/                  one module per route group
      sync.ts                /v1/sync/* (push, pull, search)
      mcp.ts                 /mcp (project API keys or OAuth access tokens)
      auth.ts                /api/auth/* (better-auth), OAuth discovery under /.well-known/*, /api/signup-policy
      invitations.ts         /api/invitations/*
      projects.ts            /api/projects/* (console data, keys, members, invitations, moving and deleting)
      workspaces.ts          /api/workspaces/* (creating, invitations)
      admin.ts               /api/admin/* and the super admin gate
      pages.tsx              the HTML shell for every console path
    auth/                    better-auth instance, password hashing, API key lookup
    db/                      D1 types and queries
    lib/                     route helpers (errors, session, Origin check), SSRF-guarded fetch, MCP server
  client/                    runs in the browser (React)
    main.tsx                 entry: session provider and router
    routes.ts                the route table: URL pattern, page, access rule, layout, breadcrumb title and parent
    pages/                   one directory per console route
      home/                  /  (opens the last project or the project list)
      sign-in/  sign-up/     /sign-in, /sign-up
      invite/                /invite/:id
      oauth/project/  oauth/consent/   /oauth/* (remote MCP sign-in: pick the project, approve the client)
      projects/              /projects (list by workspace, create projects and workspaces)
      workspace/             /workspaces/:id (its projects, members, invitations, name)
      project/memories/      /projects/:slug/memories
      project/sources/       /projects/:slug/sources and /projects/:slug/sources/:sourceId
      project/admin/         /projects/:slug/admin (members and invitations)
      project/settings/      /projects/:slug/settings (connect, keys, workspace)
      admin/users/  admin/projects/  admin/audit/    /admin/* (super admins only)
      not-found/             any other console URL
    components/              pieces used by several pages: project and admin layouts, links, confirmations, status messages
      app-shell/             the signed-in frame (shadcn sidebar-07): workspace switcher, page links, account menu, breadcrumb
      ui/                    shadcn/ui components, edited for the console (see CLAUDE.md, Styling)
    hooks/                   use-mobile (the sidebar's mobile breakpoint)
    lib/                     API client, router, session, formatting, cn()
    styles/index.css         Tailwind CSS v4 and the theme tokens, light and dark
```

The console uses real URLs: links push history entries, back and forward work, and every path in `src/client/routes.ts` can be opened directly or reloaded because `src/worker/routes/pages.tsx` serves the same HTML shell for it. Navigation is a few lines on top of the History API (`src/client/lib/router.ts`); there is no router dependency. Paths outside the console still get the JSON 404, and `/admin` and `/admin/*` answer that same 404 to anyone who is not a super admin. Inside the console, an unknown path shows a "Page not found" page. Signed-in pages render inside the app shell: a sidebar that collapses to icons (Ctrl+B or Cmd+B) and becomes a sheet on narrow screens, and a header with the breadcrumb. Sign-in, sign-up and the invite page render without it.

| Path | What it is |
|---|---|
| `migrations/` | D1 schema. `0003_auth.sql` and `0005_admin_plugin.sql` are generated by the better-auth CLI. |
| `scripts/keys.ts` | Emergency key tools, the legacy-project claim, and granting or revoking super admin. |
| `scripts/auth-schema.ts` | Config the better-auth CLI loads to generate auth migrations. |

## Commands

```sh
bun run dev                 # vite dev server with the Worker in workerd and the console, http://localhost:5173
bun run build               # vite build: dist/client (console assets) and dist/sieve_cloud (Worker + generated wrangler.json)
bun run deploy              # vite build && wrangler deploy
bun run cf-typegen          # wrangler types for the bindings, if you want generated types
bun run db:migrate          # apply migrations/ to the remote D1 database
bun run db:migrate:local    # apply them to the local database used by dev
bun run keys ...            # see "API keys"
bun run test                # bun test
bun run check               # type-check worker and client, bun test, vite build
```

## Secrets and settings

| Name | Kind | What it does |
|---|---|---|
| `BETTER_AUTH_SECRET` | secret | Signs session cookies. At least 32 random characters: `openssl rand -base64 32`. |
| `BETTER_AUTH_URL` | var in `wrangler.jsonc` | The Worker's public URL. Cookies and the origin check depend on it, so set it before deploying. |
| `TRUSTED_ORIGINS` | optional var | Extra comma-separated origins allowed to call the console and auth API. |
| `ALLOW_SIGNUP` | var, default `"true"` | `"false"` makes sign-up invite-only: only someone holding a live invite link can create an account. |

Locally, copy `.dev.vars.example` to `.dev.vars` (it is gitignored) and fill in the secret. `BETTER_AUTH_URL` there must match the dev server URL, for example `http://localhost:5173`.

## Deploy

The repo deploys to `https://sieve.kaha.my.id`. For another deployment, change the three values marked below in `wrangler.jsonc`.

One-time setup, from `apps/cloud`:

```sh
bunx wrangler login
bunx wrangler d1 create sieve                  # put the printed id in d1_databases[0].database_id
bunx wrangler secret put BETTER_AUTH_SECRET    # paste the output of: openssl rand -base64 32
```

In `wrangler.jsonc`:

- `database_id`: the id from `d1 create`.
- `vars.BETTER_AUTH_URL`: the public URL, for example `https://sieve.kaha.my.id`. Cookies, the origin check, the `/mcp` Host guard and the OAuth `resource` all depend on it.
- `routes`: the same hostname as a custom domain, `[{ "pattern": "sieve.kaha.my.id", "custom_domain": true }]`. The zone must be in the same Cloudflare account. `workers_dev` is `false` because sign-in and `/mcp` refuse the `*.workers.dev` host anyway.

`BETTER_AUTH_SECRET` is the only secret. It signs session cookies and encrypts the OAuth signing key in the `jwks` table, so rotating it signs everyone out and invalidates live OAuth tokens; project and account keys are SHA-256 hashes and keep working.

Every deploy:

```sh
bun run db:migrate    # applies new files in migrations/ to the remote D1; run it before deploy
bun run deploy        # vite build (Worker and console minified, Worker source maps uploaded) + wrangler deploy
```

Right after a first deploy the custom domain can answer 500 for a minute while its certificate is issued. Check with `curl https://sieve.kaha.my.id/health`.

After the first deploy:

1. Sign up at `/sign-up`.
2. Make yourself super admin: `bun run keys superadmin grant <your email>` (without `--local` this writes to the remote D1; see "Platform super admin").
3. Optional: set `vars.ALLOW_SIGNUP` to `"false"` and deploy again, so new accounts need an invite link.

On each machine that runs a local sieve:

```sh
sieve login --cloud-url https://sieve.kaha.my.id   # approve in the browser
sieve link                                          # in every repo that should sync
```

Env vars (`SIEVE_CLOUD_URL`, `SIEVE_API_KEY` with a key from the console's Settings) still work and take precedence over the login. MCP clients that support OAuth with Client ID Metadata Documents need only `https://sieve.kaha.my.id/mcp`; see "Remote MCP".

## Local development

```sh
cp .dev.vars.example .dev.vars    # then set BETTER_AUTH_SECRET
bun run db:migrate:local
bun run dev
```

To test with a real local `sieve`, run `sieve login --cloud-url http://localhost:5173` and `sieve link`, or point `SIEVE_CLOUD_URL` at the dev server URL.

## Accounts

Sign-in is email and password only, through [better-auth](https://www.better-auth.com/docs) mounted at `/api/auth/*`. Session cookies are httpOnly, Secure and SameSite=Lax. Requests that change something must come from `BETTER_AUTH_URL` or `TRUSTED_ORIGINS` (better-auth checks its own routes; the Worker checks the Origin header on `/api/projects/*`).

There is no email service, so:

- email addresses are not verified,
- there is no password reset by email. If someone loses their password, they sign up again with another address and a project admin invites the new account (and removes the old one). To reuse the same address, someone with Cloudflare access deletes the old account first (its sessions and memberships go with it):

  ```sh
  bunx wrangler d1 execute sieve --remote --command "DELETE FROM \"user\" WHERE email = 'person@example.com'"
  ```

Sign-up is open to anyone by default, and every user can create projects and owns the ones they create. With `ALLOW_SIGNUP="false"` a better-auth database hook refuses sign-up unless the request carries a pending, unexpired invite link (any email address can use it; see "Invitations").

Because anyone can sign up and no address is verified, anyone can register any email address. Two rules follow from that, and both are enforced on the server:

- nothing is granted because of an email address: super admin comes only from the CLI (see "Platform super admin"),
- an invite link is the credential, not the email it was made out to (see "Invitations").

Sign-in and the other auth endpoints are rate limited by better-auth with its counters in D1 (the `rateLimit` table), so every Worker isolate shares them. The client address comes from `CF-Connecting-IP`.

### Password hashing

better-auth hashes with scrypt in JavaScript by default. This Worker uses PBKDF2-SHA256 through Web Crypto with 50,000 iterations and a 16-byte random salt. Measured on workerd (`wrangler dev`, local D1, median of 15 requests):

| | Sign-up | Sign-in | Session check (no hashing) |
|---|---|---|---|
| scrypt (better-auth default) | 85.6 ms | 84.7 ms | 9.4 ms |
| PBKDF2-SHA256, 100,000 iterations | 27.0 ms | 21.9 ms | 9.5 ms |
| PBKDF2-SHA256, 50,000 iterations (this Worker) | 16.8 ms | 15.1 ms | 7.8 ms |

These are wall times on a laptop, so they include local D1 I/O; the hashing share is the difference to the session check. In process CPU time under Bun, one hash or verify takes about 67 ms with scrypt, 10.5 ms with PBKDF2 at 100,000 iterations and 5.3 ms at 50,000. The Workers free plan allows 10 ms of CPU per request: scrypt fails there, 100,000 iterations sits at the limit, and 50,000 leaves room for the rest of the request.

Security note: 50,000 iterations is below OWASP's current guidance for PBKDF2-SHA256 (600,000), so a stolen database is cheaper to brute-force than with a stronger setting. It was chosen to fit the free plan's CPU limit. Each stored hash records its own iteration count, so raising the count later (Cloudflare's Web Crypto accepts at most 100,000) breaks no existing password; older hashes keep their count until the user's password is set again, because better-auth has no rehash-on-login hook.

## Workspaces, projects and roles

A workspace is a better-auth organization. Projects are our own tables one level below it (`projects`, `project_members`, migration `0012`). A project's slug is the project id that `SIEVE_PROJECT_ID` and the sync protocol's `project_id` refer to. Data rows (`events`, `memories`, shared sources, keys) are keyed by the project's internal id, which never changes, so renaming the slug or moving the project rewrites nothing. The sync API accepts either the slug or the id as `project_id`.

A person can open a project in two ways:

| Invited to | Opens |
|---|---|
| The workspace | Every project in it, including ones created later |
| One project | That project. Its siblings and the workspace's member list stay hidden (404 or 403) |

When both apply, the higher role wins. The SQL view `project_access (project_id, user_id, role)` is the only place this rule is written; API keys, the console, OAuth on `/mcp` and the admin pages all read it. A new query that decides who may see a project must use it too, never `member` or `project_members` directly.

| In a project | Owner | Admin | Member |
|---|---|---|---|
| Read and write project data (sync, `/mcp`, console) | yes | yes | yes |
| Create and revoke their own API keys | yes | yes | yes |
| See and revoke every key in the project, legacy keys included | yes | yes | no |
| Create and revoke invite links to the project | yes | yes | no |
| Remove people invited to the project, change roles of members and admins | yes | yes | no |
| Change an owner's role, remove an owner, make someone owner | yes | no | no |
| Delete the project (its data and keys go with it) | yes | no | no |

| In a workspace | Owner | Admin | Member |
|---|---|---|---|
| Their role in every project of the workspace | owner | admin | member |
| Create projects in it (the creator owns the new project) | yes | yes | yes |
| Invite people to the workspace, remove members, rename it | yes | yes | no |
| Move a project to another workspace they belong to | yes | yes | no |
| Delete the workspace, once it has no projects left | yes | no | no |

- Workspace membership, renaming, leaving and deleting are better-auth's organization routes with its default roles. Project routes and all invitations are the Worker's. A workspace's last owner cannot leave or be removed.
- Leaving a workspace, or being removed, ends access to every project in it, including projects that person created. Projects they were also invited to directly stay open to them. The trigger `member_leaves_workspace` does this, so it holds for every way a member row can go.
- Moving a project gives it to everyone in the new workspace. People who had it only through the old one lose it, and their keys for it stop working.
- A project created without naming a workspace goes to the user's personal workspace (id `personal_<user id>`), created on first use. It is a normal workspace that starts with one person in it.

## Invitations

An owner or admin enters the invitee's email and role in the console, on the project's Admin page or on the workspace's page, and gets a link to that project or that workspace, `/invite/<id>`, to send by hand. Nothing is emailed. A link:

- expires after 48 hours,
- works once,
- can be accepted by whoever opens it while signed in (or signs up from it), whatever their email address,
- stops working when it is revoked from the console.

The email entered when creating the link is a label. With open sign-up, checking it would not prove anything (anyone could register that address first and accept), so the link itself is the secret: share it only with the person it is for. Link ids are 32 random characters from a 62-symbol alphabet drawn with `crypto.getRandomValues` (about 190 bits), so they cannot be guessed.

The same page lists pending links (revocable) and, for every accepted link, "invited as <label>, joined as <actual email>", with a Remove button while that person is still a member. Both kinds live in the `invitation` table; `project_id` is empty for a workspace link. All of it goes through the Worker's own routes; better-auth's invitation routes (create, cancel, accept, reject, get, list, list for a user, and get-full-organization, which includes invitation ids) know nothing of projects or trust the email, so they are closed and answer 404.

## API keys

Each member creates their own keys in the console (Settings), or lets `sieve login` create one for a machine (see below). A key belongs to one user and one project. The plaintext (`sk_sieve_...`) is shown once; D1 stores only its SHA-256 hash, with a label, the creation time and when it was last used.

Every sync and `/mcp` request looks the key up in one query that also requires the key's user to still have access to the project and not be banned. Removing a member from the project or its workspace, a member leaving, or a super admin banning the user makes their keys fail with 401 on the next request; unbanning makes them work again.

Keys live in the Worker's own `api_keys` table rather than better-auth's API key plugin. The plugin ships as a separate package, uses its own key format and hashing, and would need a second lookup for the membership check; the existing table already has the `sk_sieve_` format and SHA-256 hashes the local client uses, and one indexed join keeps a full push at 24 D1 queries.

Who wrote what is recorded on the server from the key: `events.author_id`, `memories.updated_by` and `shared_sources.created_by`. The console shows the author's name. The sync wire format to local clients does not change.

### `sieve login` (device flow)

`sieve login` uses better-auth's `deviceAuthorization` plugin (RFC 8628, migration `0008`), limited to the client id `sieve-cli`:

1. The CLI calls `POST /api/auth/device/code` and opens `/device?user_code=...` in the browser.
2. The signed-in user checks the code on the console's `/device` page and approves (the page calls `GET /api/auth/device`, which claims the code for that session, then `POST /api/auth/device/approve`).
3. The CLI polls `POST /api/auth/device/token` and receives a session token. With the `bearer` plugin that token works as `Authorization: Bearer`; console routes skip the Origin check only for bearer requests without cookies, which a browser cannot forge.
4. The CLI creates an account key (`POST /api/account-keys`, label `sieve CLI on <hostname>`) and signs the session out.

Account keys (`sk_sieve_acct_...`, table `account_keys`, migration `0009`) are per user and machine. They cannot authenticate as a project key, a console session or against better-auth. They work only on:

| Route | What it does |
|---|---|
| `GET /v1/account` | `sieve whoami`: the user and their projects. |
| `POST /v1/account/projects` | `sieve link`: `{ repo_id \| slug, name?, label, workspace?, ask_workspace? }`. With `repo_id` (the local index id, kept in `project_repos`, migration `0010`): joins one of the user's projects linked from that repo, owned ones first, or creates a project they own with slug `<name>-<6 random chars>` (slugs are global, repos are per user). With `slug`: joins it if the user can open it, creates it if free, 403 if it belongs to others. `workspace` (an id, a name or `personal`) limits the search to that workspace and creates there. Without it a new project goes to the personal workspace, unless `ask_workspace` is set and the user is in other workspaces: then nothing is created and the answer is a 409 with the choices. CLIs from before workspaces send neither field, so they never put a repo in a team's workspace. Returns a new project key. |
| `DELETE /v1/account/key` | The account key revokes itself (`sieve logout`). |

The console's Profile page lists them as signed-in machines and can revoke them (`GET`/`DELETE /api/account-keys`). `DELETE /v1/key` lets a project key revoke itself. The trade-off of the bearer plugin: while the CLI holds the session token (seconds), that token can call any better-auth endpoint for the account.

The repo's key script keeps two emergency tools; it does not create keys:

```sh
bun run keys list [--local]              # every key with its project, owner and last use
bun run keys revoke <key_id> [--local]
```

## Platform super admin

A super admin sees who uses this deployment and how much, and can stop abuse, without reading anyone's project content.

Granting and revoking happens only through the CLI, which runs `wrangler d1 execute` and so needs Cloudflare credentials for the account:

```sh
bun run keys superadmin grant <email> [--local]
bun run keys superadmin revoke <email> [--local]
bun run keys superadmin list [--local]
```

The person must have signed up first. The role is stored as `superadmin` in the `role` column that better-auth's admin plugin adds to `user`; that name cannot be confused with the workspace and project role `admin`. No HTTP route can set it: the admin plugin's own routes (`/api/auth/admin/*`, which include impersonation, role and password changes) answer 404, the plugin marks `role` as not writable by users, and the `superadmin` role is defined with only the permissions to list and ban users and list and revoke sessions. Grants and revokes are written to the audit log as actions by the CLI.

The page `/admin` and the API under `/api/admin/*` answer exactly like an unknown URL (404, `{"error":"not found"}`) for anyone who is not a super admin, signed in or not.

| Section | Shows | Actions |
|---|---|---|
| Users | Name, email, sign-up date, last seen (latest session or key use), banned and reason, projects owned and joined | Ban with a reason (signs them out everywhere, blocks sign-in, stops their API keys), unban, sign out everywhere |
| Projects | Name, project id, workspace, owners, member count, counts of memories, shared sources, chunks, active keys and sync events, last activity | Delete the project after typing its id (data, keys, members and invitations go with it) |
| Audit log | Every super admin action and CLI grant or revoke: who, what, on which user or project, the reason, when | |

The admin API never returns memory or chunk text, event payloads, key labels or key hashes; a test walks every admin response and checks that none of them appear. A super admin is otherwise a normal user: they reach a project's data only as a member of it, and their API keys work only for their own projects. Super admins cannot ban themselves or another super admin (revoke the role with the CLI first).

## Upgrading from per-project keys (migration 0004)

Before accounts, keys were created per project with the CLI. Migration `0004_teams.sql` turns every project id found in the data into an organization whose id and slug are that old id, with no members, and `0012_workspaces.sql` turns those into projects that are in no workspace, so nobody can open them. Old keys keep working as "legacy keys" (no user) until an owner or admin revokes them in the console, which lists them.

To take over a migrated project, the person signs up first, then someone with Cloudflare access runs:

```sh
bun run keys claim <project_id> <email> [--local]
```

This puts the project in that user's personal workspace, and only works while it is in no workspace, so it cannot be used to take over someone's project. Writes from legacy keys show "by a legacy key" in the console.

## Upgrading to workspaces (migration 0012)

Until `0012_workspaces.sql` every project was an organization. The migration turns each one into a row in `projects` with the same id and slug, and puts it in the personal workspace of its first owner. Everyone keeps exactly the access and role they had, now as project members, and nobody gains any. API keys, `sieve link` folders, live MCP sign-ins and pending invite links keep working. To share projects with a team afterwards: create a workspace, move the projects there (project Settings), and invite people to the workspace.

The old Worker cannot read the new schema. Between `bun run db:migrate` and the end of `bun run deploy` sync and the console answer with errors; local servers keep their outbox and push again later. Note a restore point first: `bunx wrangler d1 time-travel info sieve` prints a bookmark, and `bunx wrangler d1 time-travel restore sieve --bookmark=<bookmark>` goes back to it, losing writes made since. Going back also needs the previous Worker version (`bunx wrangler rollback`).

## Migrations

| File | What it adds |
|---|---|
| `0001_init.sql` | `api_keys`, the `events` log, `memories` with a Porter FTS5 index. |
| `0002_shared_chunks.sql` | `shared_sources` and `shared_chunks`, two FTS5 indexes over the chunks (Porter and trigram, like the local index), and a backfill from existing `chunks` events. When the same source was pushed more than once, the first event wins. |
| `0003_auth.sql` | better-auth tables: `user`, `session`, `account`, `verification`, `organization`, `member`, `invitation`, `rateLimit`. |
| `0004_teams.sql` | Key owner and last use, author columns, and organizations for legacy project ids. |
| `0005_admin_plugin.sql` | Admin plugin fields: `user.role`, `banned`, `banReason`, `banExpires`, `session.impersonatedBy` (generated). |
| `0006_platform_admin.sql` | Who accepted each invitation and when, and the `admin_audit` table. |
| `0011_mcp_oauth.sql` | OAuth for `/mcp` (generated): `jwks` (signing keys, private keys encrypted with `BETTER_AUTH_SECRET`), `oauthClient`, `oauthResource`, `oauthClientResource`, `oauthAccessToken`, `oauthRefreshToken`, `oauthConsent`, `oauthClientAssertion`. |

| `0012_workspaces.sql` | Workspaces: `projects`, `project_members`, the `project_access` view, `invitation.project_id`, `session.activeProjectId`, and the move of every existing project (see above). Hand-written. |

The better-auth migrations are generated, not hand-written. `scripts/auth-schema.ts` applies the existing migrations to an in-memory database first, so after changing better-auth plugins or options the CLI writes only what is missing:

```sh
bunx --bun auth@1.7.30 generate --config scripts/auth-schema.ts --output migrations/000N_auth_update.sql
```

Runtime schema validation is off (it would cost about 30 D1 queries per request); a test runs better-auth's migration check against the committed migrations instead.

## Sync API

All `/v1/*` routes need `Authorization: Bearer sk_sieve_...`. Request and response shapes are defined in `packages/core/src/protocol.ts`.

| Route | What it does |
|---|---|
| `GET /health` | Public liveness check. |
| `POST /v1/sync/push` | Up to 20 events per call. Validates every payload, stores events idempotently by `(project, event id)`, and updates the memory table only if the incoming `updated_at` is newer. A `chunks` event also lands in the shared chunk tables, once per `(project, source_id)`. Any invalid event rejects the whole batch (400); a payload over 1.5 MB gets 413. |
| `GET /v1/sync/pull?since=<cursor>` | Up to 100 events (and at most about 8 MB) after the cursor, with `has_more` for paging. |
| `POST /v1/sync/search` | FTS5 (Porter) search over the project's current memories, with a `LIKE` substring fallback. |
| `POST /v1/sync/report` | Usage and sessions from a local server: up to 31 daily totals for one `machine_id` (a re-sent day replaces the stored one) and up to 20 session digests (4 KB each). Stored per user in `usage_daily` and `sessions` in one 3-statement batch; sessions older than a year are pruned. Keys without a user get 403. |

The project always comes from the API key. A `project_id` in the request is optional and only checked: a mismatch returns 403, so one key can never read or write another project. Errors are always `{ "error": "..." }`.

## Remote MCP

`POST /mcp` speaks MCP over Streamable HTTP, statelessly: each request gets a fresh server bound to one project and user, so what the agent writes is attributed to that user. Clients on the 2026-07-28 protocol get JSON responses; 2025-era clients are served by the SDK's stateless fallback, which answers with a single SSE event. `GET` and `DELETE /mcp` return 405.

Two kinds of credentials work, both as `Authorization: Bearer`:

- A project API key (`sk_sieve_...`). An unknown or revoked key returns 401 `{ "error": "missing, unknown or revoked API key" }`.
- An OAuth access token, so a client needs only the URL and the user signs in through the browser (next section). A request with no credentials, or with a token that fails verification, gets a JSON-RPC 401 with `WWW-Authenticate: Bearer resource_metadata="<origin>/.well-known/oauth-protected-resource/mcp"`, which is how MCP clients find the authorization server.

### OAuth sign-in

better-auth's `mcp()` plugin (`@better-auth/mcp`) makes the Worker the authorization server for `/mcp`, following the MCP authorization spec: OAuth 2.1 authorization code with PKCE (S256 only), RFC 8707 resource indicators and RFC 9728 protected resource metadata. Clients identify themselves with a Client ID Metadata Document (`@better-auth/cimd`, MCP 2026-07-28 profile): the `client_id` is an HTTPS URL whose JSON names the client and its redirect URIs. Dynamic Client Registration is off, and client management over HTTP is refused for everyone (`clientPrivileges`), so CIMD documents are the only way a client comes to exist.

| URL | What it is |
|---|---|
| `/.well-known/oauth-protected-resource` and `/.well-known/oauth-protected-resource/mcp` | Protected resource metadata: `resource` is `<origin of BETTER_AUTH_URL>/mcp`, the authorization server is `<origin>/api/auth`. |
| `/.well-known/oauth-authorization-server/api/auth` | Authorization server metadata (RFC 8414, issuer-inserted path); `/api/auth/.well-known/openid-configuration` serves the OIDC form. |
| `/api/auth/oauth2/authorize`, `/api/auth/oauth2/token` | Authorization and token endpoints. |
| `/api/auth/jwks` | Public keys for the access tokens. |

The browser leg: `/oauth2/authorize` sends a signed-out user to `/sign-in`, whose form forwards the signed query (`oauth_query`) so better-auth resumes the authorization after sign-in or sign-up. Then `/oauth/project` lists the projects the user can open; picking one stores it on the session (`POST /api/oauth/project`, `session.activeProjectId`) and continues. With exactly one project that is already active the picker is skipped; a user with no project is told to create one under `/projects`. `/oauth/consent` shows the name and website the client gives about itself, the host of its `client_id` and of the redirect URI, the chosen project and the requested scopes, with Approve and Deny. Consent is stored per project (`postLogin.consentReferenceId` is the project id), so approving a client for one project does not approve it for another.

Scopes: `sieve` (required by `/mcp`; it names what the tools can do on the consent page), `offline_access` (refresh tokens), and `openid` and `profile` for clients that always ask for them. Access tokens are JWTs (EdDSA, 1 hour) with `aud` = the `/mcp` resource and the chosen project id in the `sieve_project` claim (`customAccessTokenClaims`). `/mcp` verifies the token locally (`requireMcpAuth`: signature, issuer, audience, expiry, DPoP when bound), then looks the project up in one query that also requires the user to still have access and not be banned, as for API keys. Removal or a ban returns a JSON-RPC 403 on the next request. Refresh tokens keep the project.

Client ID Metadata Documents are fetched through `fetchClientMetadataResource` in `src/worker/lib/fetch.ts`: HTTPS only, GET and HEAD only, every IP literal and DNS-over-HTTPS answer checked as for `sieve_index`, redirects returned unfollowed (the plugin rejects them), 5 seconds and 64 KiB at most (the plugin also caps documents at 5 KB). The plugin asks for a transport that pins the checked address; Workers `fetch` cannot, see "Limits and open ends".

DNS-rebinding protection: the SDK's `createMcpHandler` checks neither `Host` nor `Origin`, so `/mcp` runs the SDK's `validateHostHeader` and `validateOriginHeader` before the key is looked up (`src/worker/routes/mcp.ts`). Allowed hostnames are the one in `BETTER_AUTH_URL` and every origin in `TRUSTED_ORIGINS`, plus `localhost`, `127.0.0.1` and `[::1]` when `BETTER_AUTH_URL` itself is local. Anything else gets a JSON-RPC 403. Requests without an `Origin` header (Claude Code, Cursor, Gemini CLI) pass the origin check. If the Worker answers on more than one hostname (for example both `*.workers.dev` and a custom domain), list the extra ones in `TRUSTED_ORIGINS`.

Tools, with the same names and output style as the local server so agent instructions carry over:

| Tool | What it does |
|---|---|
| `sieve_remember { key, content, tags? }` | Saves a memory. It goes through the push path, so local daemons pull it on their next sync. |
| `sieve_recall { query?, limit=10 }` | Full-text search over memories, or the most recent ones without a query. Output capped at 2 KB. |
| `sieve_search { queries, source_id?, limit=5 }` | Porter and trigram search over shared chunks plus memory search, fused by RRF, 800-byte snippets. At most 10 queries per call, to stay under D1's 50 queries per request. |
| `sieve_index { url? \| text?, label? }` | Fetches a URL (or takes text), converts HTML to Markdown, chunks it, stores it as a shared source and appends a `chunks` event so local daemons get it too. Replies with source id, chunk count and bytes. |
| `sieve_stats {}` | Counts of memories, shared sources, chunks and events for the project. |

`sieve_execute`, `sieve_batch` and `sieve_discover` exist only in the local server: a Worker cannot run shell commands or read your files.

URL fetches only allow `http` and `https`, reject IP-literal hosts in private, loopback, link-local or CGNAT ranges, resolve hostnames through DNS-over-HTTPS (A and AAAA) and reject the URL if any answer is private, follow at most 5 redirects with every hop checked again, and stop after 15 seconds or 10 MB.

### Client configuration

A client that supports OAuth with Client ID Metadata Documents needs only the URL; it opens the browser for sign-in the first time. For Claude Code (`.mcp.json`):

```json
{
  "mcpServers": {
    "sieve": { "type": "http", "url": "https://sieve.kaha.my.id/mcp" }
  }
}
```

Whether a given client release supports CIMD has not been verified here, and `sieve setup` still writes the API-key form below. Clients without CIMD support keep using API keys: create a key in the console (API keys tab) and export it as `SIEVE_API_KEY` in the shell that starts the client.

Claude Code (`.mcp.json`):

```json
{
  "mcpServers": {
    "sieve": {
      "type": "http",
      "url": "https://sieve.kaha.my.id/mcp",
      "headers": { "Authorization": "Bearer ${SIEVE_API_KEY}" }
    }
  }
}
```

Cursor (`.cursor/mcp.json`):

```json
{
  "mcpServers": {
    "sieve": {
      "url": "https://sieve.kaha.my.id/mcp",
      "headers": { "Authorization": "Bearer ${env:SIEVE_API_KEY}" }
    }
  }
}
```

Gemini CLI (`.gemini/settings.json`):

```json
{
  "mcpServers": {
    "sieve": {
      "httpUrl": "https://sieve.kaha.my.id/mcp",
      "headers": { "Authorization": "Bearer $SIEVE_API_KEY" }
    }
  }
}
```

## Console

The console at `/` covers sign-in and sign-up, invite links (`/invite/<id>`), a workspace switcher that also lists projects shared with you alone, creating projects and workspaces, per workspace its projects, members and invitations, and per project: memories with search, shared sources and their chunks, members, invitations and API keys. Super admins also get a "Platform admin" link to `/admin`. Removing a member, revoking a key or an invitation, leaving a project, banning a user and deleting a project ask for confirmation inline first.

Its JSON endpoints, besides better-auth's own (`/api/auth/*`, including the organization routes for workspace members, renaming, leaving and deleting):

| Route | Who | Returns |
|---|---|---|
| `GET /api/signup-policy` | anyone | `open` or `invite-only`. |
| `GET /api/projects` | signed in | The user (with a `superadmin` flag) the projects they can open with their effective role, and the workspaces they are in. |
| `POST /api/projects` | signed in | Creates a project (`name`, `slug`, optional `workspace_id`); 409 if the slug is taken. |
| `POST /api/workspaces` | signed in | Creates a workspace (`name`). |
| `GET`, `POST /api/workspaces/:id/invitations` | workspace owner, admin | Lists links to the workspace, or creates one (`email`, `role`). |
| `POST /api/oauth/project` | signed in | Picks the project for an MCP sign-in. |
| `GET /api/invitations/:id` | signed in | The workspace, the project if the link is for one, role, invited email label and inviter behind a link, and whether it can still be used. |
| `POST /api/invitations/:id/accept` | signed in | Joins the project or workspace once: 409 if already a member, 410 if used, revoked or expired. |
| `DELETE /api/invitations/:id` | owner, admin | Revokes a pending link. |
| `GET`, `POST /api/projects/:project/invitations` | owner, admin | Pending links and who joined through each accepted one, or a new link to this project. |
| `GET /api/projects/:project/members` | member | Everyone who can open the project, and whether through the project or the workspace. |
| `PATCH`, `DELETE /api/projects/:project/members/:user` | owner, admin (or yourself, to leave) | Changes the role of, or removes, someone invited to the project. |
| `POST /api/projects/:project/move` | workspace owner, admin | Moves the project to another workspace the caller is in. |
| `DELETE /api/projects/:project` | owner | Deletes the project; the body's `confirm` must equal its project id. |
| `GET /api/projects/:project/stats` | member | Counts of memories, sources, chunks and events. |
| `GET /api/projects/:project/memories?q=&limit=` | member | Recent memories or matches for `q`, with the author's name. |
| `GET /api/projects/:project/sources` | member | The 200 newest shared sources, with who shared them. |
| `GET /api/projects/:project/sources/:id` | member | One source and its chunks. |
| `GET /api/projects/:project/keys` | member | Their own keys; owners and admins get every key, legacy keys included. |
| `POST /api/projects/:project/keys` | member | Creates a key for the caller and returns the plaintext once. |
| `DELETE /api/projects/:project/keys/:id` | member | Revokes their own key; owners and admins can revoke any key in the project. |
| `GET /api/admin/users`, `/projects`, `/audit` | super admin | Metadata lists (see "Platform super admin"). |
| `POST /api/admin/users/:id/ban`, `/unban`, `/revoke-sessions` | super admin | Ban (with `reason`), unban, end all sessions. |
| `DELETE /api/admin/projects/:id` | super admin | Deletes a project; the body's `confirm` must equal its project id. |

Non-members get 404 for a project, so project ids are not confirmed to outsiders.

Design status: there is no `DESIGN.md`, so the console is a **draft without direction** with dials ENERGY 1 / RHYTHM 1 / MOTION 1. It uses the system font stack, one green accent for the primary action, links, the current section and focus, red only for destructive actions, and follows the OS light or dark setting. Text colors meet WCAG AA in both themes. No branding, logo or marketing copy was invented.

## Tests

`bun test` runs the Hono app's `fetch` against an in-memory SQLite database with the real migrations applied. `test/d1.ts` mirrors the parts of the D1 API that the Worker and better-auth's D1 dialect use, and `test/helpers.ts` mints keys the way the console does (sign up, create a project, create a key).

| File | Covers |
|---|---|
| `test/worker.test.ts` | Sync API: auth, project isolation, push, pull paging, search. |
| `test/contract.test.ts` | Starts the Worker on a local port and syncs two `@agungkes/sieve` instances through it. |
| `test/mcp.test.ts` | `/mcp` through the MCP SDK client: tool list, remember and recall, index and search, stats, project isolation, a 2025-era JSON-RPC client, 401 and 405. |
| `test/oauth.test.ts` | OAuth on `/mcp` with a CIMD client served by a test double (`CIMD_FETCH`): sign-in resuming the authorization, project picker, consent, token exchange with `resource`, `tools/list` with the access token, refresh, consent per project, removal and ban, the 401 challenge and discovery documents, API keys unchanged, no client registration over HTTP. |
| `test/shared.test.ts` | Shared tables filled and deduped by push, the D1 query budget for a full push, the 0002 backfill. |
| `test/fetch.test.ts` | SSRF guard: private IP literals, hostnames resolving to private IPs (stubbed DNS), schemes, redirect hops; the CIMD transport's refusals (http, other methods, private addresses, redirects, size). |
| `test/admin.test.ts` | Super admin: CLI grant, list and revoke; 404 for everyone else on every admin route; no self-promotion over HTTP and no impersonation; no project content for super admins outside their own projects; ban signs out, refuses sign-in and stops keys, unban restores them; sessions revoked; audit entries; typed-id project deletion; no admin response contains memory or chunk text, payloads, key labels, plaintext keys or hashes. |
| `test/workspaces.test.ts` | Who can open what (workspace owner, admin, member, project guest, outsider), the higher role winning, losing access through the workspace or the project, workspace invitations, moving projects, refusing to delete a workspace with projects, `sieve link` with and without a workspace. |
| `test/workspaces-migration.test.ts` | Migration 0012 on seeded data: ids, slugs and access unchanged, `keys claim`, and that access lookups use indexes. |
| `test/teams.test.ts` | Sign-up policy (open by default, invite-only with `ALLOW_SIGNUP="false"`), password storage, rate limiting, invitations (another email holding the link joins, label shown, reused, expired, revoked, unknown, already a member, closed better-auth routes), the role matrix for every console route and membership action, origin checks, project deletion, keys (plaintext once, hash only, revocation, removal, leaving), attribution, legacy migration and legacy keys, schema parity with better-auth. |

## Limits and open ends

- No password reset and no email verification (no email service). Anyone can register any address, so invite links and the CLI are the only things that grant access. Recovery is a new account and a new invite, plus deleting the old account by hand if the same email should be reused.
- Passwords use PBKDF2-SHA256 at 50,000 iterations, below OWASP guidance, to fit the free plan's 10 ms CPU limit (see "Password hashing").
- An invite link works for whoever holds it until it is used, revoked or expires (48 hours). A leaked link lets the wrong person join once; owners see who joined through which link and can remove them.
- Bans set from the console never expire. A ban with an expiry set some other way still blocks API keys after it lapses, until someone unbans the user.
- D1's free plan allows 50 queries per request. A push of 20 events costs 24 (key lookup, a throttled last-used update, one events insert, one statement per event, one shared-sources insert).
- No deletes for memories or shared sources: forgetting is not part of the protocol yet, and the event log grows without compaction. Deleting a whole project does delete its data.
- Shared-chunk FTS matches across all projects before filtering by project; fine at small scale, worth partitioning if one project grows large.
- `sieve_index` URL fetches: the DNS-over-HTTPS check and the Worker's own `fetch` resolve separately, and Workers cannot pin the checked address, so a host that changes its DNS answer between the two (DNS rebinding) is not fully covered. The impact is small because outbound fetches from Workers cannot reach private or loopback addresses anyway. The local server closes this gap by checking inside the socket's DNS lookup.
- OAuth on `/mcp`: the CIMD transport has the same DNS gap as `sieve_index` (no address pinning on Workers), and `isBlockedIp` does not list every RFC 6890 block (documentation and benchmarking ranges, NAT64). better-auth also checks the `client_id` and `jwks_uri` hosts against special-use names and literals before fetching. Access tokens are verified locally, so signing out of the console does not end them before they expire (1 hour); removal from the project and bans do, on the next request. The consent page does not show `logo_uri` (better-auth never fetches it, and hotlinking a client-chosen image is unsafe). No CORS headers are sent, so browser-based MCP clients on other origins cannot use the token endpoint. Measured D1 queries in tests: about 12 for `/oauth2/authorize`, 15 for consent, 24 for the code exchange, 17 for a refresh and 3 for an OAuth `/mcp` call, plus the tool's own queries.
- The Worker build is minified with source maps (`environments.sieve_cloud.build` in `vite.config.ts`; Vite leaves Worker builds unminified by default) and `upload_source_maps` sends the maps to Cloudflare so stack traces stay readable. The whole Worker is about 1.46 MB (383 KB gzipped), mostly better-auth (with the OAuth provider plugins), kysely, the MCP SDK and zod; the free-plan limit is 3 MB compressed. better-auth lazy-loads adapters for Bun SQLite, Node SQLite and an in-memory store, which a D1-only Worker never uses; a small Vite plugin in `vite.config.ts` replaces them with a stub that throws if reached.
