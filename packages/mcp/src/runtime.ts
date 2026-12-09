import { createHash } from "node:crypto";
import { accessSync, constants, readFileSync, statSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** True in the published build (dist/*.mjs, run by Node or Bun); false when Bun runs the TypeScript sources. */
export const BUILT = import.meta.url.endsWith(".mjs");

const isPackageRoot = (dir: string): boolean => {
  try {
    return JSON.parse(readFileSync(join(dir, "package.json"), "utf8")).name === "@agungkes/sieve";
  } catch {
    return false;
  }
};

/** The @agungkes/sieve package directory, found by walking up from this module (sources or bundle). */
export const PKG_ROOT = (() => {
  let dir = dirname(fileURLToPath(import.meta.url));
  while (!isPackageRoot(dir)) {
    const up = dirname(dir);
    if (up === dir) throw new Error(`cannot find the @agungkes/sieve package above ${fileURLToPath(import.meta.url)}`);
    dir = up;
  }
  return dir;
})();

const entry = (source: string, bundle: string) => join(PKG_ROOT, BUILT ? bundle : source);

export const ENTRY = entry("src/index.ts", "dist/cli.mjs");
export const HOOK_PATH = entry("hooks/pre-tool-use.ts", "dist/hooks/pre-tool-use.mjs");
export const SESSION_HOOK_PATH = entry("hooks/session.ts", "dist/hooks/session.mjs");
export const SDK_PATH = entry("src/sdk/index.ts", "dist/sdk.mjs");
export const RULES_TEMPLATE = join(PKG_ROOT, "templates", "AGENT_RULES.md");

/** argv that runs a sieve entry file with the runtime running now (`node x.mjs`, or `bun x.ts` from sources). */
export const runArgs = (file: string): string[] => [process.execPath, file];

export const RUNTIME = process.versions.bun ? `Bun ${process.versions.bun}` : `Node ${process.versions.node}`;

export const sha256 = (value: string | Uint8Array): string => createHash("sha256").update(value).digest("hex");

/** Absolute path of an executable on PATH (PATHEXT on Windows), or null. */
export function which(cmd: string, PATH = process.env.PATH ?? process.env.Path ?? ""): string | null {
  const windows = process.platform === "win32";
  const exts = windows ? ["", ...(process.env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean)] : [""];
  const runnable = (path: string): boolean => {
    try {
      if (!statSync(path).isFile()) return false;
      if (!windows) accessSync(path, constants.X_OK);
      return true;
    } catch {
      return false;
    }
  };
  if (cmd.includes("/") || (windows && cmd.includes("\\"))) return runnable(cmd) ? cmd : null;
  for (const dir of PATH.split(delimiter)) {
    if (!dir) continue;
    for (const ext of exts) {
      const path = join(dir, cmd + ext);
      if (runnable(path)) return path;
    }
  }
  return null;
}

export async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

/**
 * spawn() arguments for a CLI that may be an npm .cmd shim on Windows, which Node only runs through a shell.
 * There every argument is quoted for cmd.exe and the MSVC argv parser, so JSON arguments survive.
 */
export function viaShim(cmd: string, args: string[]): [string, string[], { shell: boolean }] {
  if (process.platform !== "win32") return [cmd, args, { shell: false }];
  const quote = (a: string) => `"${a.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, "$1$1")}"`;
  return [quote(cmd), args.map(quote), { shell: true }];
}
