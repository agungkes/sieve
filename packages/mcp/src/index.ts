#!/usr/bin/env bun
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { resolve } from "node:path";
import { runDaemon } from "./daemon/daemon";
import { controlDaemon, runProxy } from "./daemon/proxy";
import { openProject } from "./project";
import { forwardedEnv } from "./sandbox/runner";
import { ROOT } from "./sdk/workspace";
import { createSieveServer } from "./server";

const USAGE = `usage:
  sieve                                      stdio MCP server (through the shared daemon)
  sieve setup [flags]                        connect Claude Code, Cursor and Gemini CLI to sieve (interactive)
  sieve doctor [flags]                       check that everything is wired up correctly
  sieve login [--cloud-url URL]              sign in through the browser (stores a per-machine account key)
  sieve whoami                               who you are logged in as, your projects, and this folder's link
  sieve link [--project SLUG] [--name NAME]  sync this repo with a cloud project, creating it if nobody has it yet
             [--workspace NAME]              where a new project goes: a workspace name or id, or "personal"
  sieve unlink                               stop syncing this repo
  sieve logout                               revoke the stored keys and forget them
  sieve auth status|header|token             offline login status; header/token print this folder's project key
  sieve upgrade [--pull]                     refresh every integration to this version; --pull also updates the checkout
  sieve upgrade --uninstall [--purge-data]   remove sieve from every agent (and delete ~/.sieve)
  sieve daemon                               run the daemon in the foreground
  sieve daemon status|stop
  sieve setup-hooks [dir]                    only the Claude Code hook and CLAUDE.md rules, no prompts`;

const [command, ...rest] = process.argv.slice(2);

try {
  if (command === "setup") {
    await (await import("./setup/setup")).runSetup(rest);
  } else if (command === "upgrade") {
    const { runUpgrade } = await import("./setup/upgrade");
    const flags = new Set(rest);
    const dirIndex = rest.indexOf("--dir");
    const project = resolve(dirIndex >= 0 && rest[dirIndex + 1] ? rest[dirIndex + 1]! : process.cwd());
    console.log(await runUpgrade({ project, mode: flags.has("--uninstall") ? "uninstall" : "upgrade", pull: flags.has("--pull"), purgeData: flags.has("--purge-data") }));
  } else if (command === "login") {
    await (await import("./setup/login-cli")).runLogin(rest);
  } else if (command === "logout") {
    console.log(await (await import("./setup/login")).logout());
  } else if (command === "whoami") {
    const { here } = await import("./setup/login-cli");
    console.log(await (await import("./setup/login")).whoami(here()));
  } else if (command === "link") {
    await (await import("./setup/login-cli")).runLink(rest);
  } else if (command === "unlink") {
    const { here } = await import("./setup/login-cli");
    console.log((await import("./setup/login")).unlink(here()));
  } else if (command === "auth" && (rest[0] === "status" || rest[0] === "header" || rest[0] === "token")) {
    await (await import("./setup/login-cli")).runAuth(rest[0]);
  } else if (command === "doctor") {
    await (await import("./setup/doctor")).runDoctor(rest);
  } else if (command === "daemon" && !rest[0]) {
    await runDaemon();
  } else if (command === "daemon" && (rest[0] === "status" || rest[0] === "stop")) {
    await controlDaemon(rest[0]);
  } else if (command === "setup-hooks") {
    const { installHooks } = await import("./setup/setup");
    const { settingsPath, rulesPath } = await installHooks(resolve(rest[0] ?? process.cwd()));
    console.log(`sieve hook installed in ${settingsPath}\nsieve rules written to ${rulesPath}`);
  } else if (command === "help" || command === "--help" || command === "-h") {
    console.log(USAGE);
  } else if (command) {
    console.error(USAGE);
    process.exit(1);
  } else if (process.env.SIEVE_NO_DAEMON === "1") {
    await createSieveServer(openProject(ROOT, forwardedEnv())).connect(new StdioServerTransport());
  } else {
    await runProxy(ROOT);
  }
} catch (e) {
  console.error(`sieve: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
}
