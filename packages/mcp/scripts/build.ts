/**
 * Bundles the published entry points into dist/ for Node 24+ (Bun runs them too). Every dependency is inlined, so
 * the npm package installs nothing and the Claude Code plugin needs no dependency install.
 */
import { chmodSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const outdir = join(root, "dist");
rmSync(outdir, { recursive: true, force: true });

const entries: Array<[source: string, out: string]> = [
  ["src/index.ts", "cli.mjs"],
  ["hooks/pre-tool-use.ts", "hooks/pre-tool-use.mjs"],
  ["hooks/session.ts", "hooks/session.mjs"],
  ["src/sdk/index.ts", "sdk.mjs"],
];

for (const [source, out] of entries) {
  const result = await Bun.build({
    entrypoints: [join(root, source)],
    target: "node",
    format: "esm",
    sourcemap: "none",
    // Each bundle is the program being run; left alone, Bun rewrites import.meta.main to a CommonJS check Node lacks.
    define: { "import.meta.main": "true" },
  });
  if (!result.success) {
    for (const log of result.logs) console.error(log);
    process.exit(1);
  }
  const code = (await result.outputs[0]!.text()).replace(/^#!.*\n/, "");
  const file = join(outdir, out);
  await Bun.write(file, out === "cli.mjs" ? `#!/usr/bin/env node\n${code}` : code);
}
chmodSync(join(outdir, "cli.mjs"), 0o755);
const size = (out: string) => `${(readFileSync(join(outdir, out)).byteLength / 1024).toFixed(0)} KB`;
console.log(entries.map(([, out]) => `dist/${out} ${size(out)}`).join("\n"));
