import { chmodSync, unlinkSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { closeAllProjects, openProject, openProjectRoots } from "../project";
import { createSieveServer } from "../server";
import {
  buildId,
  type ClientHello,
  connectSocket,
  ensureSocketDir,
  isNamedPipe,
  readFirstLine,
  SocketTransport,
  socketPath,
  writeLine,
} from "./common";

const DEFAULT_IDLE_MS = 15 * 60_000;

const log = (msg: string) => console.error(`${new Date().toISOString()} [sieve-daemon ${process.pid}] ${msg}`);

function listen(server: Server, path: string): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(path, () => {
      server.off("error", reject);
      resolve();
    });
  });
}

/**
 * One process per machine. Each connection is an independent MCP session for the project root named in
 * its handshake; projects (SQLite handle, sync worker) are cached, sessions keep nothing else.
 */
export async function runDaemon(): Promise<void> {
  ensureSocketDir();
  const path = socketPath();
  const build = await buildId();
  const started = Date.now();
  const idleMs = Number(process.env.SIEVE_DAEMON_IDLE_MS ?? DEFAULT_IDLE_MS);
  let sessions = 0;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  let stopping = false;

  const server = createServer((socket) => void handle(socket));

  function shutdown(reason: string): void {
    if (stopping) return;
    stopping = true;
    log(`shutting down: ${reason}`);
    server.close();
    if (!isNamedPipe(path)) {
      try {
        unlinkSync(path);
      } catch {}
    }
    closeAllProjects();
    setTimeout(() => process.exit(0), 50);
  }

  const armIdle = () => {
    clearTimeout(idleTimer);
    if (sessions === 0) idleTimer = setTimeout(() => shutdown(`idle for ${idleMs}ms`), idleMs);
  };

  async function handle(socket: Socket): Promise<void> {
    let hello: ClientHello;
    let rest: Buffer;
    try {
      const first = await readFirstLine(socket);
      hello = JSON.parse(first.line) as ClientHello;
      rest = first.rest;
    } catch {
      socket.destroy();
      return;
    }

    if (hello.type === "status") {
      writeLine(socket, { type: "status", pid: process.pid, build, uptimeMs: Date.now() - started, sessions, projects: openProjectRoots() });
      socket.end();
      return;
    }
    if (hello.type === "shutdown") {
      writeLine(socket, { type: "ok" });
      socket.end();
      shutdown("requested");
      return;
    }
    if (hello.type !== "hello") {
      socket.destroy();
      return;
    }
    if (hello.build !== build) {
      // The code on disk changed since this daemon started; the client respawns from the new code.
      writeLine(socket, { type: "restart" });
      socket.end();
      shutdown(`build ${build} replaced by ${hello.build}`);
      return;
    }

    let project;
    try {
      project = openProject(hello.root, hello.env);
    } catch (e) {
      writeLine(socket, { type: "error", message: e instanceof Error ? e.message : String(e) });
      socket.end();
      return;
    }

    writeLine(socket, { type: "welcome", pid: process.pid, build });
    sessions++;
    clearTimeout(idleTimer);
    log(`session opened for ${project.root} (${sessions} active)`);

    const transport = new SocketTransport(socket, rest);
    transport.onclose = () => {
      sessions--;
      log(`session closed for ${project.root} (${sessions} active)`);
      armIdle();
    };
    await createSieveServer(project).connect(transport);
  }

  try {
    await listen(server, path);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EADDRINUSE") throw e;
    try {
      (await connectSocket(path)).destroy();
      log("another daemon is already listening, exiting");
      process.exit(0);
    } catch {
      // A named pipe in use always has a live owner; only a unix socket file can be left behind by a dead daemon.
      if (isNamedPipe(path)) throw e;
      unlinkSync(path);
      await listen(server, path);
    }
  }
  if (!isNamedPipe(path)) chmodSync(path, 0o600);
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
  armIdle();
  log(`listening on ${path} (build ${build})`);
}
