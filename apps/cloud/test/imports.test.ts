import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

// Import rules (see CLAUDE.md, "Imports"): aliases instead of `../`, and the browser and server trees never import each other.
const root = join(import.meta.dir, "..");
const files = ["src", "test", "scripts"].flatMap((dir) =>
  readdirSync(join(root, dir), { recursive: true, encoding: "utf8" })
    .filter((f) => /\.(ts|tsx)$/.test(f))
    // Forward slashes everywhere: readdirSync returns backslash paths on Windows.
    .map((f) => join(dir, f).replaceAll("\\", "/")),
);
const specifiers = (source: string) => [...source.matchAll(/(?:\bfrom|\bimport\s*\()\s*["']([^"']+)["']/g)].map((m) => m[1]!);

function violations(file: string, source: string): string[] {
  const client = file.startsWith("src/client/");
  return specifiers(source).flatMap((spec) => {
    if (spec.startsWith("../")) return [`${file}: parent-relative import "${spec}"`];
    if (client && /^@(worker|scripts|cloud)\//.test(spec)) return [`${file}: browser code imports server code "${spec}"`];
    if (!client && spec.startsWith("@/")) return [`${file}: server code imports browser code "${spec}"`];
    return [];
  });
}

test("the scan sees the whole tree", () => {
  expect(files.some((f) => f.startsWith("src/client/"))).toBe(true);
  expect(files.some((f) => f.startsWith("src/worker/"))).toBe(true);
  expect(files).toContain(relative(root, import.meta.path).replaceAll("\\", "/"));
});

// Fixtures are built from templates so this file itself passes the scan below.
const imp = (spec: string) => `import { x } from "${spec}";`;
const dyn = (spec: string) => `await import("${spec}");`;

test("the rules catch each kind of violation", () => {
  expect(violations("src/worker/a.ts", imp("../b"))).toHaveLength(1);
  expect(violations("test/a.ts", dyn("../src/worker/index"))).toHaveLength(1);
  expect(violations("src/client/a.tsx", imp("@worker/env"))).toHaveLength(1);
  expect(violations("src/worker/a.ts", imp("@/lib/utils"))).toHaveLength(1);
  expect(violations("src/client/pages/a/index.tsx", imp("./row") + imp("@/lib/utils"))).toEqual([]);
});

test("no file breaks the import rules", () => {
  expect(files.flatMap((f) => violations(f, readFileSync(join(root, f), "utf8")))).toEqual([]);
});
