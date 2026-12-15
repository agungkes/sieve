import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import type { AppEnv } from "./lib/http";
import { accountRoutes } from "./routes/account";
import { adminApi } from "./routes/admin";
import { authRoutes } from "./routes/auth";
import { invitationRoutes } from "./routes/invitations";
import { mcpRoutes } from "./routes/mcp";
import { pageRoutes } from "./routes/pages";
import { projectRoutes } from "./routes/projects";
import { syncRoutes } from "./routes/sync";
import { workspaceRoutes } from "./routes/workspaces";

const app = new Hono<AppEnv>();

app.onError((e, c) => {
  if (e instanceof HTTPException) return c.json({ error: e.message }, e.status);
  console.error(e);
  return c.json({ error: "internal error" }, 500);
});
app.notFound((c) => c.json({ error: "not found" }, 404));

app.get("/health", (c) => c.json({ ok: true }));
app.route("/", syncRoutes);
app.route("/", accountRoutes);
app.route("/", mcpRoutes);
app.route("/", authRoutes);
app.route("/", invitationRoutes);
app.route("/", projectRoutes);
app.route("/", workspaceRoutes);
app.route("/api/admin", adminApi);
app.route("/", pageRoutes);

export default app;
