import { isBlockedIp } from "@agungkes/sieve-core";

const MAX_REDIRECTS = 5;
const TIMEOUT_MS = 15_000;
export const MAX_FETCH_BYTES = 10 * 1024 * 1024;
const DOH = "https://cloudflare-dns.com/dns-query";

export interface FetchedPage {
  url: string;
  contentType: string;
  body: string;
  truncated: boolean;
}

async function resolveHost(host: string, signal: AbortSignal): Promise<string[]> {
  const answers = await Promise.all(
    (["A", "AAAA"] as const).map(async (type) => {
      const res = await fetch(`${DOH}?name=${encodeURIComponent(host)}&type=${type}`, {
        headers: { accept: "application/dns-json" },
        signal,
      });
      if (!res.ok) throw new Error(`DNS lookup for ${host} failed (${res.status})`);
      const body = (await res.json()) as { Answer?: Array<{ type: number; data: string }> };
      return (body.Answer ?? []).filter((a) => a.type === 1 || a.type === 28).map((a) => a.data);
    }),
  );
  return answers.flat();
}

/**
 * Rejects non-http(s) URLs and hosts that are, or resolve to, private, loopback or link-local addresses.
 * shortcut: the Worker's own fetch resolves DNS again, so a rebinding host could still flip between check and use; pin IPs if Cloudflare exposes a resolve-and-connect API.
 */
export async function assertPublicUrl(raw: string | URL, signal: AbortSignal = AbortSignal.timeout(TIMEOUT_MS)): Promise<URL> {
  const url = new URL(raw);
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error(`Blocked URL scheme "${url.protocol}"`);
  const host = url.hostname.replace(/^\[(.*)\]$/, "$1");
  const isIpLiteral = /^[\d.]+$/.test(host) || host.includes(":");
  const ips = isIpLiteral ? [host] : await resolveHost(host, signal);
  if (!ips.length) throw new Error(`Could not resolve ${host}`);
  const blocked = ips.find(isBlockedIp);
  if (blocked) throw new Error(`Blocked private address ${blocked} for ${host}`);
  return url;
}

async function readCapped(res: Response): Promise<{ body: string; truncated: boolean }> {
  const reader = res.body?.getReader();
  if (!reader) return { body: "", truncated: false };
  const parts: Uint8Array[] = [];
  let size = 0;
  let truncated = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (size + value.byteLength > MAX_FETCH_BYTES) {
      parts.push(value.subarray(0, MAX_FETCH_BYTES - size));
      truncated = true;
      await reader.cancel();
      break;
    }
    parts.push(value);
    size += value.byteLength;
  }
  const decoder = new TextDecoder();
  return { body: parts.map((p) => decoder.decode(p, { stream: true })).join("") + decoder.decode(), truncated };
}

/** GET with every redirect hop re-checked by assertPublicUrl, a 15 s budget for the whole chain and a 10 MB body cap. */
export async function safeFetch(raw: string): Promise<FetchedPage> {
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  let url = await assertPublicUrl(raw, signal);
  for (let hop = 0; ; hop++) {
    const res = await fetch(url, { redirect: "manual", signal, headers: { accept: "text/html, text/plain, */*" } });
    const location = res.headers.get("location");
    if (res.status >= 300 && res.status < 400 && location) {
      if (hop >= MAX_REDIRECTS) throw new Error(`More than ${MAX_REDIRECTS} redirects`);
      await res.body?.cancel();
      url = await assertPublicUrl(new URL(location, url), signal);
      continue;
    }
    if (!res.ok) throw new Error(`Fetching ${url} failed with HTTP ${res.status}`);
    const { body, truncated } = await readCapped(res);
    return { url: url.toString(), contentType: res.headers.get("content-type") ?? "", body, truncated };
  }
}
