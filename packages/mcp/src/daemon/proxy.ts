import {
  isJSONRPCNotification,
  isJSONRPCRequest,
  type JSONRPCMessage,
  type JSONRPCNotification,
  type JSONRPCRequest,
  ReadBuffer,
  serializeMessage,
} from "@modelcontextprotocol/server";
import { spawn } from "node:child_process";
import { closeSync, openSync } from "node:fs";
import type { Socket } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { sieveHome } from "../paths";
import { forwardedEnv, WINDOWS_BASE_ENV } from "../sandbox/runner";
import {
  buildId,
  connectSocket,
  type DaemonReply,
  ENTRY,
  ensureSocketDir,
  logPath,
  readFirstLine,
  socketPath,
  writeLine,
} from "./common";

const SPAWN_WAIT_MS = 5000;
const MAX_CONSECUTIVE_FAILURES = 5;

export function spawnDaemon(): void {
  ensureSocketDir();
  const log = openSync(logPath(), "a", 0o600);
  const env: Record<string, string> = { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "" };
  for (const key of WINDOWS_BASE_ENV) if (process.env[key]) env[key] = process.env[key]!;
  for (const key of ["SIEVE_HOME", "SIEVE_DAEMON_SOCKET", "SIEVE_DAEMON_IDLE_MS", "CLAUDE_CONFIG_DIR"]) {
    if (process.env[key]) env[key] = process.env[key]!;
  }
  // cwd outside any project so Bun does not auto-load a project's .env into the shared daemon.
  const proc = spawn(process.execPath, [ENTRY, "daemon"], { cwd: sieveHome(), env, stdio: ["ignore", log, log], detached: true, windowsHide: true });
  proc.on("error", () => {});
  proc.unref();
  closeSync(log);
}

async function connectOrSpawn(): Promise<Socket> {
  try {
    return await connectSocket();
  } catch {}
  spawnDaemon();
  const deadline = Date.now() + SPAWN_WAIT_MS;
  while (Date.now() < deadline) {
    await sleep(100);
    try {
      return await connectSocket();
    } catch {}
  }
  throw new Error(`could not start the sieve daemon, see ${logPath()}`);
}

/** Connects (spawning the daemon if needed) and completes the hello/welcome handshake. */
async function openSession(root: string, env: Record<string, string>): Promise<{ socket: Socket; rest: Buffer }> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const socket = await connectOrSpawn();
    writeLine(socket, { type: "hello", build: await buildId(), root, env });
    const { line, rest } = await readFirstLine(socket);
    const reply = JSON.parse(line) as DaemonReply;
    if (reply.type === "welcome") return { socket, rest };
    socket.destroy();
    if (reply.type === "error") throw new Error(reply.message);
    // "restart": the old daemon is exiting; give it a moment to release the socket, then spawn fresh.
    await sleep(150);
  }
  throw new Error("sieve daemon handshake kept failing");
}

/**
 * stdio <-> daemon bridge. If the daemon goes away mid-session (restart, crash, idle exit race), in-flight
 * requests get a JSON-RPC error and the session is re-established by replaying the client's initialize.
 */
export async function runProxy(root: string): Promise<void> {
  const env = forwardedEnv();
  const toClient = (message: JSONRPCMessage) => process.stdout.write(serializeMessage(message));
  const pending = new Set<string | number>();
  const queue: JSONRPCMessage[] = [];
  let socket: Socket | null = null;
  let initRequest: JSONRPCRequest | null = null;
  let initialized: JSONRPCNotification | null = null;
  let replayId: string | null = null;
  let stdinClosed = false;
  let failures = 0;

  const send = (message: JSONRPCMessage) => {
    if (socket) socket.write(serializeMessage(message));
    else queue.push(message);
  };

  const fromDaemon = (message: JSONRPCMessage) => {
    failures = 0;
    if (!isJSONRPCRequest(message) && !isJSONRPCNotification(message)) {
      if (message.id === replayId) {
        replayId = null;
        return;
      }
      pending.delete(message.id as string | number);
    }
    toClient(message);
  };

  const attach = async (replay: boolean): Promise<void> => {
    const session = await openSession(root, env);
    const buffer = new ReadBuffer();
    const onData = (chunk: Buffer) => {
      buffer.append(chunk);
      for (;;) {
        let message: JSONRPCMessage | null;
        try {
          message = buffer.readMessage();
        } catch {
          continue;
        }
        if (!message) return;
        fromDaemon(message);
      }
    };
    session.socket.on("data", onData);
    session.socket.once("close", () => onDaemonClosed(session.socket));
    session.socket.on("error", () => {});
    if (session.rest.length) onData(session.rest);
    session.socket.resume();
    if (replay && initRequest) {
      replayId = `sieve-replay-${Date.now()}`;
      session.socket.write(serializeMessage({ ...initRequest, id: replayId }));
      if (initialized) session.socket.write(serializeMessage(initialized));
    }
    socket = session.socket;
    for (const message of queue.splice(0)) socket.write(serializeMessage(message));
  };

  const reconnect = () => {
    attach(true).catch((e) => {
      if (++failures >= MAX_CONSECUTIVE_FAILURES) {
        process.stderr.write(`sieve: giving up on the daemon: ${e instanceof Error ? e.message : e}\n`);
        process.exit(1);
      }
      setTimeout(reconnect, 200 * failures);
    });
  };

  function onDaemonClosed(closed: Socket): void {
    if (closed !== socket) return;
    socket = null;
    for (const id of pending) {
      toClient({
        jsonrpc: "2.0",
        id,
        error: { code: -32603, message: "The sieve daemon restarted while handling this request. Retry it." },
      });
    }
    pending.clear();
    if (stdinClosed) process.exit(0);
    failures++;
    reconnect();
  }

  const input = new ReadBuffer();
  process.stdin.on("data", (chunk: Buffer) => {
    input.append(chunk);
    for (;;) {
      let message: JSONRPCMessage | null;
      try {
        message = input.readMessage();
      } catch {
        continue;
      }
      if (!message) return;
      if (isJSONRPCRequest(message)) {
        pending.add(message.id);
        if (message.method === "initialize") initRequest = message;
      } else if (isJSONRPCNotification(message) && message.method === "notifications/initialized") {
        initialized = message;
      }
      send(message);
    }
  });
  process.stdin.once("end", () => {
    stdinClosed = true;
    if (socket) socket.end();
    else process.exit(0);
  });

  await attach(false);
}

/** `sieve daemon status|stop` */
export async function controlDaemon(command: "status" | "stop"): Promise<void> {
  let socket: Socket;
  try {
    socket = await connectSocket();
  } catch {
    console.log(`sieve daemon is not running (${socketPath()})`);
    return;
  }
  writeLine(socket, command === "status" ? { type: "status" } : { type: "shutdown" });
  const { line } = await readFirstLine(socket);
  socket.destroy();
  const reply = JSON.parse(line) as DaemonReply;
  if (reply.type === "status") {
    console.log(
      `pid ${reply.pid}, build ${reply.build}, up ${Math.round(reply.uptimeMs / 1000)}s, ` +
        `${reply.sessions} session(s), projects: ${reply.projects.join(", ") || "none"}`,
    );
  } else {
    console.log("sieve daemon stopped");
  }
}
