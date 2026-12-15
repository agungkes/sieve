import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { claimSql } from "@scripts/keys";

const MIGRATIONS = join(import.meta.dir, "../migrations");

/** A database as it was before workspaces, when every project was an organization. */
function before() {
  const db = new Database(":memory:");
  db.exec("PRAGMA foreign_keys = ON");
  const files = readdirSync(MIGRATIONS).sort();
  const run = (f: string) => db.exec(readFileSync(join(MIGRATIONS, f), "utf8"));
  files.filter((f) => f < "0012").forEach(run);
  for (const id of ["ann", "bob", "cat"]) {
    db.run(`INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, 0, 'x', 'x')`, [id, id, `${id}@x.dev`]);
  }
  const project = (id: string, members: [string, string][]) => {
    db.run("INSERT INTO organization (id, name, slug, createdAt) VALUES (?, ?, ?, '2026-01-01')", [id, id.toUpperCase(), `${id}-slug`]);
    members.forEach(([user, role], i) =>
      db.run("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)", [`${id}-${user}`, id, user, role, `2026-01-0${i + 1}`]),
    );
  };
  project("p1", [["ann", "owner"], ["bob", "member"]]);
  project("p2", [["ann", "owner"], ["bob", "owner"]]);
  project("p3", [["bob", "owner"], ["cat", "admin"]]);
  project("legacy", []);
  return { db, migrate: () => files.filter((f) => f >= "0012").forEach(run) };
}

test("projects keep their id and slug, move to their owner's personal workspace, and nobody gains or loses access", () => {
  const { db, migrate } = before();
  const access = db.query("SELECT organizationId AS project_id, userId AS user_id, role FROM member ORDER BY 1, 2").all();
  db.run("INSERT INTO invitation (id, organizationId, email, role, status, expiresAt, createdAt, inviterId) VALUES ('inv', 'p1', 'd@x.dev', 'member', 'pending', '2099', 'x', 'ann')");
  db.run("INSERT INTO session (id, expiresAt, token, createdAt, updatedAt, userId, activeOrganizationId) VALUES ('s', 'x', 't', 'x', 'x', 'ann', 'p1')");
  migrate();

  expect(db.query("SELECT id, slug, name, workspace_id FROM projects ORDER BY id").all()).toEqual([
    { id: "legacy", slug: "legacy-slug", name: "LEGACY", workspace_id: null },
    { id: "p1", slug: "p1-slug", name: "P1", workspace_id: "personal_ann" },
    { id: "p2", slug: "p2-slug", name: "P2", workspace_id: "personal_ann" },
    { id: "p3", slug: "p3-slug", name: "P3", workspace_id: "personal_bob" },
  ]);
  expect(db.query("SELECT project_id, user_id, role FROM project_access ORDER BY 1, 2").all()).toEqual(access);
  expect(db.query("SELECT id, name FROM organization ORDER BY id").all()).toEqual([
    { id: "personal_ann", name: "ann's workspace" },
    { id: "personal_bob", name: "bob's workspace" },
  ]);
  expect(db.query("SELECT organizationId, project_id, status FROM invitation").all()).toEqual([{ organizationId: "personal_ann", project_id: "p1", status: "pending" }]);
  expect(db.query("SELECT activeProjectId, activeOrganizationId FROM session").get()).toEqual({ activeProjectId: "p1", activeOrganizationId: null });
  expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]);
});

test("keys claim puts an unclaimed project in the user's personal workspace, once", () => {
  const { db, migrate } = before();
  migrate();
  const claim = (slug: string, email: string) => {
    const [workspace, member, project] = claimSql(slug, email, new Date());
    db.exec(workspace);
    db.exec(member);
    return db.query(project).all();
  };
  expect(claim("legacy-slug", "CAT@x.dev")).toEqual([{ id: "legacy", workspace_id: "personal_cat" }]);
  expect(db.query("SELECT user_id, role FROM project_access WHERE project_id = 'legacy'").all()).toEqual([{ user_id: "cat", role: "owner" }]);
  expect(claim("legacy-slug", "bob@x.dev")).toEqual([]);
  expect(claim("p1-slug", "bob@x.dev")).toEqual([]);
  expect(() => claimSql("legacy-slug", "x'; DROP TABLE member; --@x", new Date())).toThrow();
});

test("access lookups by project and user use indexes", () => {
  const { db, migrate } = before();
  migrate();
  const plan = (where: string) => db.query(`EXPLAIN QUERY PLAN SELECT role FROM project_access WHERE ${where}`).all().map((r: any) => r.detail).join("\n");
  expect(plan("project_id = 'p1' AND user_id = 'ann'")).not.toMatch(/SCAN (m|p|d)\b/);
  expect(plan("user_id = 'ann'")).not.toMatch(/SCAN (m|p|d)\b/);
});
