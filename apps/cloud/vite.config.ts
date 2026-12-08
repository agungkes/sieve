import { cloudflare } from "@cloudflare/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import path from "node:path";
import { defineConfig, type Plugin } from "vite";
import ssrPlugin from "vite-ssr-components/plugin";

const at = (p: string) => path.resolve(import.meta.dirname, p);

const UNUSED_ADAPTER = "\0sieve-unused-auth-adapter";

/**
 * better-auth lazy-loads database adapters by sniffing the database object: Bun SQLite (`fileControl`), Node SQLite
 * (`createSession`) and an in-memory store when none is configured. The Worker always passes a D1 binding, so those
 * three are replaced with a stub that throws if it is ever reached.
 */
function dropUnusedAuthAdapters(): Plugin {
  return {
    name: "sieve:drop-unused-auth-adapters",
    // Before Vite's resolver, which would otherwise resolve the real files first.
    enforce: "pre",
    applyToEnvironment: (environment) => environment.name === "sieve_cloud",
    resolveId(id, importer) {
      const fromKyselyAdapter = importer?.includes("@better-auth/kysely-adapter") ?? false;
      if (id === "@better-auth/memory-adapter" || (fromKyselyAdapter && /(bun|node)-sqlite-dialect/.test(id))) return UNUSED_ADAPTER;
    },
    load(id) {
      if (id !== UNUSED_ADAPTER) return;
      return `const unavailable = (name) => { throw new Error(name + " is not bundled in the sieve Worker; it only uses D1"); };
export class BunSqliteDialect { constructor() { unavailable("BunSqliteDialect"); } }
export class NodeSqliteDialect { constructor() { unavailable("NodeSqliteDialect"); } }
export const memoryAdapter = () => unavailable("memoryAdapter");`;
    },
  };
}

export default defineConfig({
  plugins: [tailwindcss(), cloudflare(), ssrPlugin(), dropUnusedAuthAdapters()],
  // Same aliases as the tsconfigs. Vite bundles both the console and the Worker, so it needs all of them.
  resolve: {
    alias: {
      "@worker": at("src/worker"),
      "@cloud/package.json": at("package.json"),
      "@": at("src/client"),
    },
  },
  // Vite leaves server/Worker builds unminified by default; minify for size and startup, keep maps for stack traces.
  environments: {
    sieve_cloud: { build: { minify: true, sourcemap: true } },
  },
});
