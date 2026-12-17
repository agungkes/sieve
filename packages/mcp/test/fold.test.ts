import { describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { foldIsWorthIt, foldOutput } from "../src/fold";
import { headTailSummary, summaryLines } from "../src/server";

process.env.SIEVE_HOME = mkdtempSync(join(tmpdir(), "sieve-home-"));

const bunRun = (passing: number) =>
  [
    "bun test v1.3.0",
    "",
    "test/a.test.ts:",
    ...Array.from({ length: passing }, (_, i) => `(pass) suite > case number ${i} [0.12ms]`),
    "(fail) suite > breaks on empty input [1.02ms]",
    "error: expect(received).toBe(expected)",
    "Expected: 1",
    "Received: 0",
    "      at <anonymous> (/repo/test/a.test.ts:12:5)",
    "",
    ` ${passing} pass`,
    " 1 fail",
    `Ran ${passing + 1} tests across 1 file. [210.00ms]`,
  ].join("\n");

const rule = "─".repeat(80);
const playwrightRun = (failures: number) =>
  [
    `Running ${failures + 3} tests using 4 workers`,
    "",
    ...Array.from({ length: failures }, (_, i) => {
      const dir = `test-results/checkout-case-${i}-chromium`;
      return [
        `  ${i + 1}) [chromium] › tests/checkout.spec.ts:${12 + i}:5 › checkout case ${i} ${rule}`,
        "",
        "    Error: expect(locator).toBeVisible() failed",
        "",
        `    Locator: getByRole('button', { name: 'Pay ${i}' })`,
        "    Expected: visible",
        "",
        `    attachment #1: screenshot (image/png) ${rule}`,
        `    ${dir}/test-failed-1.png`,
        `    ${rule}`,
        "",
        `    attachment #2: video (video/webm) ${rule}`,
        `    ${dir}/video.webm`,
        `    ${rule}`,
        "",
        `    Error Context: ${dir}/error-context.md`,
        "",
        `    attachment #3: trace (application/zip) ${rule}`,
        `    ${dir}/trace.zip`,
        "    Usage:",
        "",
        `        npx playwright show-trace ${dir}/trace.zip`,
        "",
        `    ${rule}`,
        "",
      ].join("\n");
    }),
    `  ${failures} failed`,
    ...Array.from({ length: failures }, (_, i) => `    [chromium] › tests/checkout.spec.ts:${12 + i}:5 › checkout case ${i}`),
    "  3 passed (21.4s)",
  ].join("\n");

describe("foldOutput", () => {
  test("folds passing tests and keeps the failure and summary as printed", () => {
    const out = bunRun(600);
    const folded = foldOutput(out);
    expect(folded.text).toContain("... 600 passing tests folded");
    expect(folded.text).toContain("(fail) suite > breaks on empty input [1.02ms]");
    expect(folded.text).toContain("Received: 0");
    expect(folded.text).toContain("Ran 601 tests across 1 file.");
    expect(folded.notes).toEqual(["600 passing tests"]);
    expect(folded.text.length).toBeLessThan(out.length / 10);
    expect(foldIsWorthIt(out, folded)).toBe(true);
  });

  test("collapses library stack frames, keeps own frames", () => {
    const out = [
      "TypeError: cannot read x",
      "    at handler (/repo/src/api.ts:10:3)",
      ...Array.from({ length: 30 }, (_, i) => `    at fn${i} (/repo/node_modules/express/lib/router/layer.js:${i}:9)`),
      "    at main (/repo/src/index.ts:4:1)",
    ].join("\n");
    const folded = foldOutput(out);
    expect(folded.text).toContain("    ... 30 library frames");
    expect(folded.text).toContain("/repo/src/api.ts:10:3");
    expect(folded.text).toContain("/repo/src/index.ts:4:1");
  });

  test("counts repeated lines and groups grep matches by file", () => {
    const out = [
      ...Array.from({ length: 40 }, () => "warning: deprecated option --legacy"),
      ...Array.from({ length: 20 }, (_, i) => `src/very/long/path/to/module/file.ts:${i + 1}:const value${i} = compute(${i});`),
    ].join("\n");
    const folded = foldOutput(out);
    expect(folded.text).toContain("warning: deprecated option --legacy (x40)");
    expect(folded.text).toContain("src/very/long/path/to/module/file.ts:\n  1:const value0 = compute(0);");
    expect(folded.notes).toEqual(["39 repeated lines", "20 matches grouped by file"]);
  });

  test("keeps every JSON key and shortens long arrays", () => {
    const doc = { total: 500, items: Array.from({ length: 500 }, (_, i) => ({ id: i, name: `item-${i}` })) };
    const folded = foldOutput(`${JSON.stringify(doc)}\n[exit 0, 12ms]`);
    const parsed = JSON.parse(folded.text.slice(0, folded.text.lastIndexOf("\n")));
    expect(parsed.total).toBe(500);
    expect(parsed.items).toHaveLength(5);
    expect(parsed.items[3]).toBe("... 496 more items ...");
    expect(parsed.items[4]).toEqual({ id: 499, name: "item-499" });
    expect(folded.text.endsWith("[exit 0, 12ms]")).toBe(true);
  });

  test("shortens Playwright attachment blocks to one line with their path", () => {
    const folded = foldOutput(playwrightRun(5));
    expect(folded.notes).toContain("15 attachment blocks");
    expect(folded.text).toContain("    attachment #1: screenshot: test-results/checkout-case-0-chromium/test-failed-1.png");
    expect(folded.text).toContain("    attachment #3: trace: test-results/checkout-case-4-chromium/trace.zip");
    expect(folded.text).not.toContain("show-trace");
    expect(folded.text).toContain("Error: expect(locator).toBeVisible() failed");
  });

  test("digest merges similar error lines and finds the runner summary", () => {
    const digest = headTailSummary(playwrightRun(5));
    expect(digest).toContain("    Error: expect(locator).toBeVisible() failed (x5)");
    expect(digest).not.toMatch(/error-like[^]*test-failed-1\.png/);
    expect(summaryLines(playwrightRun(5))).toEqual(["  5 failed", "  3 passed (21.4s)"]);
  });

  test("leaves small or unrecognized output alone", () => {
    expect(foldOutput("(pass) a\n(pass) b\n(pass) c").saved).toBe(0);
    const plain = Array.from({ length: 200 }, (_, i) => `line ${i}`).join("\n");
    const folded = foldOutput(plain);
    expect(folded.text).toBe(plain);
    expect(foldIsWorthIt(plain, folded)).toBe(false);
  });
});

test("sieve_execute returns folded output with a label naming the index", async () => {
  const client = new Client({ name: "t", version: "0" });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ["run", join(import.meta.dir, "../src/index.ts")],
      env: { ...(process.env as Record<string, string>), SIEVE_NO_DAEMON: "1", SIEVE_ROOT: mkdtempSync(join(tmpdir(), "sieve-fold-")) },
    }),
  );
  try {
    const res = (await client.callTool({
      name: "sieve_execute",
      arguments: { language: "javascript", code: `console.log(${JSON.stringify(bunRun(300))})` },
    })) as { content: Array<{ text: string }> };
    const out = res.content[0]!.text;
    expect(out).toContain("... 300 passing tests folded");
    expect(out).toContain("(fail) suite > breaks on empty input");
    expect(out).toMatch(/\[folded: 300 passing tests; full output \(\d+ bytes\) indexed as src_[0-9a-f]+/);

    // An intent whose hits land on attachment chunks must still report the final counts.
    const pw = (await client.callTool({
      name: "sieve_execute",
      arguments: { language: "javascript", code: `console.log(${JSON.stringify(playwrightRun(40))})`, intent: "failed screenshot" },
    })) as { content: Array<{ text: string }> };
    expect(pw.content[0]!.text).toContain("--- summary ---\n  40 failed\n  3 passed (21.4s)");
  } finally {
    await client.close();
  }
}, 30_000);
