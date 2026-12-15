import { type Context, Hono } from "hono";
import type { AppEnv } from "@worker/lib/http";
import { renderer } from "@worker/renderer";
import { superadminPage } from "./admin";

/**
 * The console's HTML shell for every path src/client/routes.ts handles, so deep links and reloads work.
 * Other paths keep the JSON 404, and /admin* stays a 404 for anyone who is not a super admin.
 */
export const pageRoutes = new Hono<AppEnv>();

const shell = (c: Context<AppEnv>) => c.render(<div id="root" />);

for (const path of ["/", "/sign-in", "/sign-up", "/invite/:id", "/device", "/oauth/project", "/oauth/consent", "/profile", "/projects", "/projects/*", "/workspaces", "/workspaces/*"]) pageRoutes.get(path, renderer, shell);
for (const path of ["/admin", "/admin/*"]) pageRoutes.get(path, superadminPage, renderer, shell);
