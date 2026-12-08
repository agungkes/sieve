import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** A daemon address private to one test: a socket file on macOS/Linux, a uniquely named pipe on Windows. */
export const testSocket = (): string =>
  process.platform === "win32" ? `\\\\.\\pipe\\sieve-test-${crypto.randomUUID()}` : join(mkdtempSync(join(tmpdir(), "sv-")), "d.sock");
