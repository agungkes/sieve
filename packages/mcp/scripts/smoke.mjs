// Runs the built dist/ with the runtime that runs this script (node scripts/smoke.mjs, or bun): an MCP session
// through the daemon, a few tool calls, and both hooks. Uses a temp SIEVE_HOME and project, never ~/.sieve.
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dist = join(import.meta.dirname, "..", "dist");
const temp = realpathSync(mkdtempSync(join(tmpdir(), "sieve-smoke-")));
const project = join(temp, "project");
execFileSync("git", ["init", "-q", project]);
execFileSync("git", ["-C", project, "-c", "user.name=smoke", "-c", "user.email=smoke@example.invalid", "commit", "-q", "--allow-empty", "-m", "init"]);
writeFileSync(join(project, "notes.md"), "# Notes\n\nThe deploy runs through wrangler on Fridays.\n");
const env = {
  PATH: process.env.PATH ?? "",
  HOME: temp,
  SIEVE_HOME: join(temp, ".sieve"),
  SIEVE_DAEMON_SOCKET: process.platform === "win32" ? `\\\\.\\pipe\\sieve-smoke-${process.pid}` : join(temp, "d.sock"),
  SIEVE_ROOT: project,
};

const fail = (message) => {
  console.error(`smoke: ${message}`);
  process.exitCode = 1;
};
const client = new Client({ name: "smoke", version: "0" });
const call = async (name, args) => {
  const result = await client.callTool({ name, arguments: args });
  const text = result.content.map((c) => c.text ?? "").join("\n");
  if (result.isError) fail(`${name} errored: ${text}`);
  return text;
};

try {
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [join(dist, "cli.mjs")], env, cwd: project, stderr: "inherit" }));
  const tools = (await client.listTools()).tools.map((t) => t.name);
  if (tools.length !== 10) fail(`expected 10 tools, got ${tools.length}`);
  if (!(await call("sieve_execute", { language: "shell", code: "echo shell-ok" })).includes("shell-ok")) fail("shell run");
  const ts = await call("sieve_execute", { language: "typescript", code: 'const t: string = await sdk.workspace.read("notes.md"); console.log("ts-ok", t.length);' });
  if (!ts.includes("ts-ok")) fail(`typescript run: ${ts}`);
  await call("sieve_index", { path: "notes.md" });
  if (!(await call("sieve_search", { queries: ["wrangler deploy"] })).includes("wrangler")) fail("search after index");
  await call("sieve_remember", { key: "smoke", content: "remembered through the bundle" });
  if (!(await call("sieve_recall", { query: "bundle" })).includes("remembered")) fail("recall");
  console.log(`mcp ok: ${tools.length} tools, ${process.versions.bun ? `Bun ${process.versions.bun}` : `Node ${process.versions.node}`}`);
} finally {
  await client.close().catch(() => {});
}

const hook = (file, payload, args = []) =>
  execFileSync(process.execPath, [join(dist, "hooks", file), ...args], { input: JSON.stringify(payload), env, encoding: "utf8" });
writeFileSync(join(project, "big.log"), "x".repeat(200_000));
if (!hook("pre-tool-use.mjs", { tool_name: "Read", tool_input: { file_path: join(project, "big.log") }, cwd: project }).includes('"deny"')) fail("pre-tool-use hook did not deny a large read");
hook("session.mjs", { hook_event_name: "UserPromptSubmit", session_id: "s1", cwd: project, prompt: "smoke prompt" });
const start = hook("session.mjs", { hook_event_name: "SessionStart", session_id: "s2", cwd: project, source: "startup" }, ["--rules"]);
if (!start.includes("smoke prompt") || !start.includes("## sieve")) fail(`session hook did not inject rules and digest: ${start.slice(0, 200)}`);
else console.log("hooks ok");

execFileSync(process.execPath, [join(dist, "cli.mjs"), "daemon", "stop"], { env, stdio: "ignore" });
// Windows keeps the index locked for a moment after the daemon exits; a leftover temp dir is not a failure.
try {
  rmSync(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
} catch {}
