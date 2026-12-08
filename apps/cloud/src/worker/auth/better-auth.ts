import { projectIdSchema } from "@agungkes/sieve-core";
import { cimd } from "@better-auth/cimd";
import { mcp } from "@better-auth/mcp";
import { betterAuth } from "better-auth";
import { APIError } from "better-auth/api";
import { admin, jwt, organization } from "better-auth/plugins";
import { bearer } from "better-auth/plugins/bearer";
import { deviceAuthorization } from "better-auth/plugins/device-authorization";
import { createAccessControl } from "better-auth/plugins/access";
import { defaultStatements } from "better-auth/plugins/admin/access";
import type { Env } from "@worker/env";
import { hashPassword, verifyPassword } from "./password";
import { deleteProjectData } from "@worker/db/store";
import { fetchClientMetadataResource } from "@worker/lib/fetch";

/** Header the console sends on sign-up from an invite link; the hook below checks it against the invitation. */
export const INVITATION_HEADER = "x-sieve-invitation";

export const trustedOrigins = (env: Env): string[] => [
  new URL(env.BETTER_AUTH_URL).origin,
  ...(env.TRUSTED_ORIGINS ?? "").split(",").map((o) => o.trim()).filter(Boolean),
];

/** The only client allowed to start a device login: `sieve login`. */
export const CLI_CLIENT_ID = "sieve-cli";

export type SignupPolicy = "open" | "invite-only";

export const signupPolicy = (env: Env): SignupPolicy => (env.ALLOW_SIGNUP === "false" ? "invite-only" : "open");

/** Platform role on the user row (admin plugin). Distinct from the project roles owner/admin/member. */
export const SUPERADMIN = "superadmin";
export const isSuperadmin = (role: unknown) => typeof role === "string" && role.split(",").includes(SUPERADMIN);

/** The protected resource MCP OAuth tokens are bound to (their `aud`). */
export const mcpResource = (env: Env) => `${new URL(env.BETTER_AUTH_URL).origin}/mcp`;
/** Scope /mcp requires. Tokens are already bound to one project and to /mcp; the scope is what consent names. */
export const MCP_SCOPE = "sieve";
/** Access-token claim with the organization id the user picked on /oauth/project. */
export const PROJECT_CLAIM = "sieve_project";

// One per isolate: the plugin keeps its metadata cache and fetch budgets in memory, and createAuth runs per request.
const cimdOptions = { metadataProfile: "mcp-2026-07-28" } as const;
const guardedCimd = cimd({ ...cimdOptions, fetchClientMetadataResource });

// The invite link is the credential, not the email: without email verification anyone can register any address.
async function assertSignupAllowed(env: Env, invitationId: string | null | undefined): Promise<void> {
  if (signupPolicy(env) === "open") return;
  const invite = invitationId
    ? await env.DB.prepare("SELECT status, expiresAt FROM invitation WHERE id = ?").bind(invitationId).first<{ status: string; expiresAt: string }>()
    : null;
  if (invite?.status !== "pending" || new Date(invite.expiresAt).getTime() <= Date.now()) {
    throw new APIError("FORBIDDEN", { message: "Sign-up needs an invite link. Ask a project owner or admin for one." });
  }
}

// Super admins see metadata and ban users; they get no impersonation, role changes or password resets.
const ac = createAccessControl(defaultStatements);
const platformRoles = {
  user: ac.newRole({ user: [], session: [] }),
  [SUPERADMIN]: ac.newRole({ user: ["list", "ban"], session: ["list", "revoke"] }),
};

function assertSlug(slug: unknown): void {
  if (slug !== undefined && !projectIdSchema.safeParse(slug).success) {
    throw new APIError("BAD_REQUEST", { message: "Project id: 1-100 characters of letters, digits, _ . or -" });
  }
}

/** Built per request from the Worker's bindings, as the Cloudflare guide recommends. */
export function createAuth(env: Env) {
  return betterAuth({
    database: env.DB as never,
    secret: env.BETTER_AUTH_SECRET,
    baseURL: env.BETTER_AUTH_URL,
    basePath: "/api/auth",
    trustedOrigins: trustedOrigins(env),
    // The jwt plugin's session-JWT route: OAuth access tokens share its signing key, so session JWTs must not exist.
    disabledPaths: ["/token"],
    emailAndPassword: { enabled: true, password: { hash: hashPassword, verify: verifyPassword } },
    // Database storage so every isolate shares one counter; the in-memory default resets per isolate.
    rateLimit: { enabled: true, storage: "database" },
    advanced: {
      ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] },
      useSecureCookies: true,
      // Explicit: better-auth turns its CSRF/origin check off under NODE_ENV=test, which would hide it from our tests.
      disableOriginCheck: false,
      defaultCookieAttributes: { httpOnly: true, secure: true, sameSite: "lax" },
      // The schema ships as migrations/0003_auth.sql; validating it per request would cost ~30 D1 queries.
      database: { validateSchema: false },
    },
    databaseHooks: {
      user: {
        create: {
          before: async (user, ctx) => {
            await assertSignupAllowed(env, ctx?.request?.headers.get(INVITATION_HEADER) ?? ctx?.headers?.get(INVITATION_HEADER));
          },
        },
      },
    },
    plugins: [
      // `sieve login` (RFC 8628): the CLI gets a session token, mints an API key with it, then signs the session out.
      deviceAuthorization({
        expiresIn: "10m",
        interval: "3s",
        verificationUri: "/device",
        validateClient: (clientId) => clientId === CLI_CLIENT_ID,
      }),
      // Lets that session token authenticate as `Authorization: Bearer`; the console itself keeps using cookies.
      bearer(),
      admin({
        ac,
        roles: platformRoles,
        defaultRole: "user",
        bannedUserMessage: "This account is banned. Ask whoever runs this sieve cloud if you think that is a mistake.",
      }),
      organization({
        // Invite links are shared by hand: there is no email service.
        sendInvitationEmail: async () => {},
        organizationHooks: {
          beforeCreateOrganization: async ({ organization }) => assertSlug(organization.slug),
          beforeUpdateOrganization: async ({ organization }) => assertSlug(organization.slug),
          afterDeleteOrganization: async ({ organization }) => deleteProjectData(env.DB, organization.id),
        },
      }),
      // Signing keys (and /jwks) for the OAuth access tokens below.
      jwt({ disableSettingJwtHeader: true }),
      // OAuth for remote MCP clients: authorization code + PKCE, clients identified by CIMD only (no registration).
      mcp({
        resource: mcpResource(env),
        loginPage: "/sign-in",
        consentPage: "/oauth/consent",
        scopes: ["openid", "profile", "offline_access", MCP_SCOPE],
        grantTypes: ["authorization_code", "refresh_token"],
        // Every token serves one project: the user picks it after signing in, and consent is stored per project.
        postLogin: {
          page: "/oauth/project",
          shouldRedirect: async ({ user, session, isContinuation }) => {
            const active = (session.activeOrganizationId as string | null | undefined) ?? "";
            const row = await env.DB.prepare("SELECT count(*) AS n, coalesce(sum(organizationId = ?), 0) AS active FROM member WHERE userId = ?")
              .bind(active, user.id)
              .first<{ n: number; active: number }>();
            if (!row?.active) return true;
            return !isContinuation && row.n > 1;
          },
          consentReferenceId: ({ session }) => {
            const active = session.activeOrganizationId as string | null | undefined;
            if (!active) throw new APIError("BAD_REQUEST", { message: "Pick a project first." });
            return active;
          },
        },
        customAccessTokenClaims: ({ referenceId }) => (referenceId ? { [PROJECT_CLAIM]: referenceId } : {}),
        // Nobody manages OAuth clients or resources over HTTP: clients come from CIMD documents.
        clientPrivileges: () => false,
        resourcePrivileges: () => false,
      }),
      // Tests inject a function; a deployed var is always a string, so it can never replace the guarded fetch.
      typeof env.CIMD_FETCH === "function" ? cimd({ ...cimdOptions, fetchClientMetadataResource: env.CIMD_FETCH }) : guardedCimd,
    ],
  });
}

export type Auth = ReturnType<typeof createAuth>;
