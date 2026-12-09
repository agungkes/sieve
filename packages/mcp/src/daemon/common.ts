import { type JSONRPCMessage, ReadBuffer, serializeMessage, type Transport } from "@modelcontextprotocol/server";
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync } from "node:fs";
import { createConnection, type Socket } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { sieveHome } from "../paths";
import { BUILT, PKG_ROOT, sha256 } from "../runtime";
import type { SessionEnv } from "../sandbox/runner";

/**
 * Unix socket on macOS/Linux; a named pipe on Windows (node:net speaks both). The pipe name is derived from SIEVE_HOME,
 * which sits under the user's home directory, so every user gets their own pipe.
 */
export function socketPath(): string {
  if (process.env.SIEVE_DAEMON_SOCKET) return process.env.SIEVE_DAEMON_SOCKET;
  if (process.platform === "win32") {
    return `\\\\.\\pipe\\sieve-${sha256(sieveHome()).slice(0, 16)}`;
  }
  return join(sieveHome(), "daemon.sock");
}

/** Named pipes live in the kernel namespace: there is no file to chmod, unlink or create a directory for. */
export const isNamedPipe = (path: string): boolean => /^\\\\[.?]\\pipe\\/i.test(path);

export const logPath = (): string => join(sieveHome(), "daemon.log");
export { ENTRY } from "../runtime";

export function ensureSocketDir(): void {
  mkdirSync(sieveHome(), { recursive: true, mode: 0o700 });
  if (!isNamedPipe(socketPath())) mkdirSync(dirname(socketPath()), { recursive: true, mode: 0o700 });
}

/** The installed bundles, or the sources (sieve and sieve-core) when Bun runs them directly. */
const codeDirs = (): Array<[string, string]> =>
  BUILT
    ? [[join(PKG_ROOT, "dist"), ".mjs"]]
    : [
        [join(PKG_ROOT, "src"), ".ts"],
        [dirname(fileURLToPath(import.meta.resolve("@agungkes/sieve-core"))), ".ts"],
      ];

/** Hash of the code on disk. A daemon started from older code sees a different id and restarts itself. */
export async function buildId(): Promise<string> {
  const hasher = createHash("sha256");
  for (const [dir, ext] of codeDirs()) {
    const files = (readdirSync(dir, { recursive: true }) as string[]).filter((f) => f.endsWith(ext)).map((f) => f.replaceAll("\\", "/")).sort();
    for (const file of files) {
      hasher.update(file);
      hasher.update(readFileSync(join(dir, file)));
    }
  }
  return hasher.digest("hex").slice(0, 16);
}

/** First line a client sends on a new connection. */
export type ClientHello =
  | { type: "hello"; build: string; root: string; env: SessionEnv }
  | { type: "status" }
  | { type: "shutdown" };

export type DaemonReply =
  | { type: "welcome"; pid: number; build: string }
  | { type: "restart" }
  | { type: "status"; pid: number; build: string; uptimeMs: number; sessions: number; projects: string[] }
  | { type: "ok" }
  | { type: "error"; message: string };

export const writeLine = (socket: Socket, value: ClientHello | DaemonReply): void => {
  socket.write(`${JSON.stringify(value)}\n`);
};

export function connectSocket(path = socketPath()): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = createConnection(path);
    socket.once("connect", () => {
      socket.off("error", reject);
      resolve(socket);
    });
    socket.once("error", reject);
  });
}

/**
 * Reads the handshake line and pauses the socket, so no MCP bytes arrive before the transport listens.
 * `rest` holds whatever followed the newline in the same chunk.
 */
export function readFirstLine(socket: Socket, maxBytes = 1 << 20): Promise<{ line: string; rest: Buffer }> {
  return new Promise((resolve, reject) => {
    let buf = Buffer.alloc(0);
    const cleanup = () => {
      socket.pause();
      socket.off("data", onData);
      socket.off("close", onClose);
      socket.off("error", onClose);
    };
    const onData = (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk]);
      const nl = buf.indexOf(10);
      if (nl >= 0) {
        cleanup();
        resolve({ line: buf.subarray(0, nl).toString("utf8"), rest: buf.subarray(nl + 1) });
      } else if (buf.length > maxBytes) {
        cleanup();
        reject(new Error("handshake line too long"));
      }
    };
    const onClose = () => {
      cleanup();
      reject(new Error("connection closed during handshake"));
    };
    socket.on("data", onData);
    socket.once("close", onClose);
    socket.once("error", onClose);
  });
}

/** Newline-delimited JSON-RPC over a unix socket, the same framing as MCP stdio. */
export class SocketTransport implements Transport {
  onmessage?: (message: JSONRPCMessage) => void;
  onclose?: () => void;
  onerror?: (error: Error) => void;
  private readonly buffer = new ReadBuffer();

  constructor(
    private readonly socket: Socket,
    private readonly initial: Buffer = Buffer.alloc(0),
  ) {}

  async start(): Promise<void> {
    this.socket.on("data", (chunk: Buffer) => this.feed(chunk));
    this.socket.once("close", () => this.onclose?.());
    this.socket.on("error", (e) => this.onerror?.(e));
    if (this.initial.length) this.feed(this.initial);
    this.socket.resume();
  }

  private feed(chunk: Buffer): void {
    this.buffer.append(chunk);
    for (;;) {
      let message: JSONRPCMessage | null;
      try {
        message = this.buffer.readMessage();
      } catch (e) {
        this.onerror?.(e as Error);
        continue;
      }
      if (!message) return;
      this.onmessage?.(message);
    }
  }

  async send(message: JSONRPCMessage): Promise<void> {
    this.socket.write(serializeMessage(message));
  }

  async close(): Promise<void> {
    this.socket.end();
  }
}
