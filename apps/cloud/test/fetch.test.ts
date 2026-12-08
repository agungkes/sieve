import { afterEach, describe, expect, test } from "bun:test";
import { assertPublicUrl, fetchClientMetadataResource, safeFetch } from "@worker/lib/fetch";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

/** Answers DoH lookups from `dns` and page requests from `pages`; anything else fails the test. */
function stubFetch(dns: Record<string, string[]>, pages: Record<string, Response> = {}) {
  const seen: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(input instanceof Request ? input.url : input);
    seen.push(url.toString());
    if (url.hostname === "cloudflare-dns.com") {
      const name = url.searchParams.get("name")!;
      const type = url.searchParams.get("type") === "AAAA" ? 28 : 1;
      const answers = (dns[name] ?? []).filter((ip) => ip.includes(":") === (type === 28)).map((data) => ({ type, data }));
      return Response.json({ Answer: answers });
    }
    const page = pages[url.toString()];
    if (!page) throw new Error(`unexpected fetch ${url}`);
    return page;
  }) as typeof fetch;
  return seen;
}

describe("SSRF guard", () => {
  test("rejects loopback and metadata IP literals without any DNS lookup", async () => {
    const seen = stubFetch({});
    await expect(assertPublicUrl("http://127.0.0.1/")).rejects.toThrow("Blocked private address 127.0.0.1");
    await expect(assertPublicUrl("http://169.254.169.254/latest/meta-data")).rejects.toThrow("169.254.169.254");
    await expect(assertPublicUrl("http://[::1]/")).rejects.toThrow("Blocked private address");
    await expect(assertPublicUrl("http://2130706433/")).rejects.toThrow("127.0.0.1");
    expect(seen).toEqual([]);
  });

  test("rejects a hostname that resolves to a private address", async () => {
    stubFetch({ "internal.example": ["93.184.215.14", "10.0.0.7"] });
    await expect(assertPublicUrl("https://internal.example/")).rejects.toThrow("Blocked private address 10.0.0.7");
    stubFetch({ "v6.example": ["fd00::1"] });
    await expect(assertPublicUrl("https://v6.example/")).rejects.toThrow("fd00::1");
    stubFetch({});
    await expect(assertPublicUrl("https://nowhere.example/")).rejects.toThrow("Could not resolve");
  });

  test("rejects non-http schemes", async () => {
    stubFetch({});
    for (const url of ["file:///etc/passwd", "ftp://example.com/", "data:text/plain,hi", "javascript:alert(1)"]) {
      await expect(assertPublicUrl(url)).rejects.toThrow("Blocked URL scheme");
    }
  });

  test("re-checks every redirect hop", async () => {
    stubFetch(
      { "public.example": ["93.184.215.14"] },
      { "https://public.example/": new Response(null, { status: 302, headers: { location: "http://169.254.169.254/" } }) },
    );
    await expect(safeFetch("https://public.example/")).rejects.toThrow("169.254.169.254");
  });

  test("follows a public redirect and returns the body", async () => {
    stubFetch(
      { "public.example": ["93.184.215.14"] },
      {
        "https://public.example/": new Response(null, { status: 301, headers: { location: "/docs" } }),
        "https://public.example/docs": new Response("<h1>Docs</h1>", { headers: { "content-type": "text/html" } }),
      },
    );
    expect(await safeFetch("https://public.example/")).toEqual({
      url: "https://public.example/docs",
      contentType: "text/html",
      body: "<h1>Docs</h1>",
      truncated: false,
    });
  });
});

describe("CIMD metadata transport", () => {
  const doc = "https://client.example/oauth/metadata.json";

  test("refuses http URLs and methods other than GET and HEAD before any lookup", async () => {
    const seen = stubFetch({});
    await expect(fetchClientMetadataResource("http://client.example/oauth/metadata.json")).rejects.toThrow("HTTPS");
    await expect(fetchClientMetadataResource(doc, { method: "POST" })).rejects.toThrow("GET and HEAD");
    expect(seen).toEqual([]);
  });

  test("refuses private IP literals and hosts whose DNS answers are private", async () => {
    stubFetch({ "client.example": ["93.184.215.14", "10.1.2.3"] });
    await expect(fetchClientMetadataResource(doc)).rejects.toThrow("Blocked private address 10.1.2.3");
    stubFetch({});
    await expect(fetchClientMetadataResource("https://169.254.169.254/latest")).rejects.toThrow("169.254.169.254");
    await expect(fetchClientMetadataResource("https://[fd00::1]/doc.json")).rejects.toThrow("Blocked private address");
  });

  test("returns a redirect without following it, and refuses oversized responses", async () => {
    const seen = stubFetch(
      { "client.example": ["93.184.215.14"] },
      { [doc]: new Response(null, { status: 302, headers: { location: "https://169.254.169.254/" } }) },
    );
    expect((await fetchClientMetadataResource(doc)).status).toBe(302);
    expect(seen.filter((u) => !u.startsWith("https://cloudflare-dns.com"))).toEqual([doc]);

    stubFetch({ "client.example": ["93.184.215.14"] }, { [doc]: new Response("x", { headers: { "content-length": String(1024 * 1024) } }) });
    await expect(fetchClientMetadataResource(doc)).rejects.toThrow("too large");
  });

  test("fetches a public document", async () => {
    stubFetch({ "client.example": ["93.184.215.14"] }, { [doc]: Response.json({ client_id: doc }) });
    expect(await (await fetchClientMetadataResource(doc)).json()).toEqual({ client_id: doc });
  });
});
