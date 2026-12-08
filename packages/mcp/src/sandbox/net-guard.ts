import { isBlockedIp } from "@agungkes/sieve-core";
import { type LookupAddress, lookup as dnsLookup } from "node:dns";
import http from "node:http";
import https from "node:https";
import { isIP } from "node:net";

type LookupCallback = (err: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void;

/**
 * Socket-level resolver: the addresses checked here are the ones the connection uses, so a DNS server that
 * answers differently on a second query (DNS rebinding) cannot slip a private address past the check.
 */
export function guardedLookup(hostname: string, options: { all?: boolean } | undefined, callback: LookupCallback): void {
  dnsLookup(hostname, { all: true, verbatim: true }, (err, addresses) => {
    if (err) return callback(err, []);
    if (!addresses.length) return callback(new Error(`Could not resolve ${hostname}`), []);
    const blocked = addresses.find((a) => isBlockedIp(a.address));
    if (blocked) return callback(new Error(`Blocked: ${hostname} resolves to private address ${blocked.address}`), []);
    if (options?.all) callback(null, addresses);
    else callback(null, addresses[0]!.address, addresses[0]!.family);
  });
}

/** Protocol and IP-literal checks; hostnames are checked by guardedLookup at connect time. */
export function assertPublicUrl(url: URL): void {
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error(`Unsupported protocol: ${url.protocol}`);
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (isIP(host) && isBlockedIp(host)) throw new Error(`Blocked: ${host} is a private address`);
}

export interface FetchedPage {
  url: string;
  contentType: string;
  body: string;
  truncated: boolean;
}

interface RawResponse {
  status: number;
  location?: string;
  contentType: string;
  body: Buffer;
  truncated: boolean;
}

function get(url: URL, timeoutMs: number, maxBytes: number): Promise<RawResponse> {
  const client = url.protocol === "https:" ? https : http;
  return new Promise((resolve, reject) => {
    const req = client.request(
      url,
      {
        method: "GET",
        lookup: guardedLookup as never,
        timeout: timeoutMs,
        headers: {
          "user-agent": "sieve-mcp",
          accept: "text/html,text/markdown,text/plain,application/json;q=0.9,*/*;q=0.5",
          // node:http does not decompress; ask for identity so the byte cap applies to real content.
          "accept-encoding": "identity",
        },
      },
      (res) => {
        const status = res.statusCode ?? 0;
        const contentType = String(res.headers["content-type"] ?? "");
        if (status >= 300 && status < 400) {
          res.resume();
          return resolve({ status, location: res.headers.location, contentType, body: Buffer.alloc(0), truncated: false });
        }
        const parts: Buffer[] = [];
        let size = 0;
        res.on("data", (chunk: Buffer) => {
          parts.push(chunk);
          size += chunk.length;
          if (size > maxBytes) {
            res.destroy();
            resolve({ status, contentType, body: Buffer.concat(parts).subarray(0, maxBytes), truncated: true });
          }
        });
        res.on("end", () => resolve({ status, contentType, body: Buffer.concat(parts), truncated: false }));
        res.on("error", reject);
      },
    );
    req.on("timeout", () => req.destroy(new Error(`timed out after ${timeoutMs}ms`)));
    req.on("error", reject);
    req.end();
  });
}

/** Fetch that refuses private/loopback targets at connect time and on every redirect hop. */
export async function safeFetch(
  input: string,
  opts: { maxRedirects?: number; timeoutMs?: number; maxBytes?: number } = {},
): Promise<FetchedPage> {
  const { maxRedirects = 5, timeoutMs = 15_000, maxBytes = 10 * 1024 * 1024 } = opts;
  let url = new URL(input);
  for (let hop = 0; hop <= maxRedirects; hop++) {
    assertPublicUrl(url);
    const res = await get(url, timeoutMs, maxBytes);
    if (res.status >= 300 && res.status < 400 && res.location) {
      url = new URL(res.location, url);
      continue;
    }
    if (res.status < 200 || res.status >= 300) throw new Error(`HTTP ${res.status} for ${url.href}`);
    return { url: url.href, contentType: res.contentType, body: new TextDecoder().decode(res.body), truncated: res.truncated };
  }
  throw new Error(`Too many redirects (>${maxRedirects}) starting at ${input}`);
}
