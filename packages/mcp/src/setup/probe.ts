import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { setTimeout as sleep } from "node:timers/promises";
import { ENTRY } from "./targets";

const PROBE_TIMEOUT_MS = 15_000;

export interface ProbeResult {
  ok: boolean;
  detail: string;
  tools?: string[];
}

function withTimeout<T>(promise: Promise<T>, ms = PROBE_TIMEOUT_MS): Promise<T> {
  return Promise.race([promise, sleep(ms).then(() => Promise.reject(new Error(`no answer after ${ms / 1000}s`)))]);
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Lists tools on the remote /mcp endpoint with the given key. */
export async function probeRemote(baseUrl: string, key: string | undefined): Promise<ProbeResult> {
  if (!key) return { ok: false, detail: "SIEVE_API_KEY is not set in this shell" };
  const client = new Client({ name: "sieve-doctor", version: "0" });
  try {
    const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${key}` } },
    });
    await withTimeout(client.connect(transport));
    const tools = (await withTimeout(client.listTools())).tools.map((t) => t.name);
    return { ok: true, detail: `${tools.length} tools`, tools };
  } catch (e) {
    const text = message(e);
    if (/401/.test(text)) return { ok: false, detail: "the API key was rejected (unknown, revoked, or its user left the project)" };
    return { ok: false, detail: text };
  } finally {
    await client.close().catch(() => {});
  }
}

/** Checks the sync API the local daemon talks to: reachable and the key accepted. */
export async function probeSync(baseUrl: string, key: string | undefined): Promise<ProbeResult> {
  if (!key) return { ok: false, detail: "SIEVE_API_KEY is not set in this shell" };
  try {
    const res = await withTimeout(
      fetch(`${baseUrl}/v1/sync/pull?since=0`, { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) }),
    );
    await res.body?.cancel();
    if (res.ok) return { ok: true, detail: `${new URL(baseUrl).host} accepted the key` };
    if (res.status === 401) return { ok: false, detail: "the API key was rejected (unknown, revoked, or its user left the project)" };
    if (res.status === 403) return { ok: false, detail: "the key belongs to a different project than SIEVE_PROJECT_ID" };
    return { ok: false, detail: `HTTP ${res.status}` };
  } catch (e) {
    return { ok: false, detail: `unreachable: ${message(e)}` };
  }
}

/** Starts a real stdio session (through the shared daemon) for `root` and calls sieve_stats. */
export async function probeLocal(root: string, env: Record<string, string> = {}): Promise<ProbeResult & { stats?: string }> {
  const client = new Client({ name: "sieve-doctor", version: "0" });
  try {
    const base = Object.fromEntries(Object.entries(process.env).filter((e): e is [string, string] => e[1] !== undefined));
    await withTimeout(
      client.connect(new StdioClientTransport({ command: process.execPath, args: [ENTRY], env: { ...base, ...env, SIEVE_ROOT: root }, stderr: "pipe" })),
    );
    const tools = (await withTimeout(client.listTools())).tools.map((t) => t.name);
    const result = (await withTimeout(client.callTool({ name: "sieve_stats", arguments: {} }))) as { content: Array<{ text?: string }> };
    return { ok: true, detail: `${tools.length} tools`, tools, stats: result.content[0]?.text ?? "" };
  } catch (e) {
    return { ok: false, detail: message(e) };
  } finally {
    await client.close().catch(() => {});
  }
}
