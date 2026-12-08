// Config the better-auth CLI loads to generate auth migrations. The existing migrations are applied first,
// so `generate` writes only what is missing (see README, "Migrations").
import { Database } from "bun:sqlite";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createAuth } from "@worker/auth/better-auth";

const db = new Database(":memory:");
const dir = join(import.meta.dir, "../migrations");
for (const file of readdirSync(dir).sort()) db.exec(readFileSync(join(dir, file), "utf8"));

export const auth = createAuth({
  DB: db as never,
  BETTER_AUTH_SECRET: "schema-generation-only-0123456789abcdef",
  BETTER_AUTH_URL: "http://localhost",
});
