#!/usr/bin/env bun
/**
 * Non-interactive Claude Code install for one project: the PreToolUse hook and the CLAUDE.md rules.
 *   bun run setup:hooks /path/to/project
 * For MCP config, other agents or user scope use `sieve-mcp setup`. Safe to rerun.
 */
import { join, resolve } from "node:path";
import { applyHook, applyRules } from "../src/setup/setup";

export { HOOK_PATH } from "../src/setup/targets";

export async function installHooks(target: string): Promise<{ settingsPath: string; rulesPath: string }> {
  const settingsPath = join(target, ".claude", "settings.local.json");
  const rulesPath = join(target, "CLAUDE.md");
  // Hook first: it validates settings.local.json, so a broken file stops before CLAUDE.md is touched.
  await applyHook(settingsPath);
  await applyRules(rulesPath, false);
  return { settingsPath, rulesPath };
}

if (import.meta.main) {
  const target = resolve(Bun.argv[2] ?? process.env.INIT_CWD ?? process.cwd());
  if (target === resolve(import.meta.dir, "..")) {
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
