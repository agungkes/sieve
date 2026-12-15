import { Hono } from "hono";
import { createMiddleware } from "hono/factory";
import * as z from "zod/mini";
import { createAuth } from "@worker/auth/better-auth";
import { slugFor, type Workspace, workspaceById } from "@worker/db/workspaces";
import { type AppEnv, fail, parse, readJson, sameOrigin, session } from "@worker/lib/http";
import { createInvitation, type InviteTarget, listInvitations } from "./invitations";

/**
 * A workspace is a better-auth organization, so members, roles, renaming, leaving and deleting go through
 * /api/auth/organization/*. Here are only the parts better-auth does not cover: a generated id and our invite links.
 */
export const workspaceRoutes = new Hono<AppEnv>();

workspaceRoutes.post("/api/workspaces", session, sameOrigin, async (c) => {
  const { name } = parse(z.object({ name: z.string().check(z.trim(), z.minLength(1), z.maxLength(100)) }), await readJson(c));
  const created = await createAuth(c.env).api.createOrganization({ body: { name, slug: slugFor(name, "ws"), userId: c.get("user").id } });
  if (!created) throw fail(409, "the workspace could not be created");
  return c.json({ id: created.id, slug: created.slug, name: created.name, role: "owner" } satisfies Workspace, 201);
});

const membership = createMiddleware<AppEnv>(async (c, next) => {
  const workspace = await workspaceById(c.env.DB, c.get("user").id, c.req.param("workspace")!);
  if (!workspace) throw fail(404, "workspace not found, or you are not a member of it");
  c.set("workspace", workspace);
  await next();
});
const target = (w: Workspace): InviteTarget => ({ workspaceId: w.id, projectId: null, role: w.role });

workspaceRoutes.get("/api/workspaces/:workspace/invitations", session, membership, (c) => listInvitations(c, target(c.get("workspace"))));
workspaceRoutes.post("/api/workspaces/:workspace/invitations", session, sameOrigin, membership, (c) => createInvitation(c, target(c.get("workspace"))));
