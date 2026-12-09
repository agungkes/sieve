#!/usr/bin/env bun
/**
 * Non-interactive Claude Code install for one project: the PreToolUse hook and the CLAUDE.md rules.
 *   bun run setup:hooks /path/to/project
 * For MCP config, other agents or user scope use `sieve setup`. Safe to rerun.
 */
import { resolve } from "node:path";
import { installHooks } from "../src/setup/setup";

export { installHooks } from "../src/setup/setup";
export { HOOK_PATH } from "../src/setup/targets";

if (import.meta.main) {
  const target = resolve(process.argv[2] ?? process.env.INIT_CWD ?? process.cwd());
  if (target === resolve(import.meta.dirname, "..")) {
    console.error("That is the sieve package itself. Pass the project to set up: bun run setup:hooks /path/to/project");
    process.exit(1);
  }
  try {
    const { settingsPath, rulesPath } = await installHooks(target);
    console.log(`sieve hook installed in ${settingsPath}\nsieve rules written to ${rulesPath}`);
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(1);
  }
}
