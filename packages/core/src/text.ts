import { Parser } from "htmlparser2";

export const MAX_CHUNK_BYTES = 4096;

export interface Chunk {
  /** Heading path the chunk sits under, e.g. "Install > macOS". Empty before the first heading. */
  heading: string;
  content: string;
}

const encoder = new TextEncoder();
export const byteLen = (s: string): number => encoder.encode(s).byteLength;

/** Cuts `s` to at most `max` UTF-8 bytes without splitting a code point. */
export function truncateBytes(s: string, max: number): string {
  if (byteLen(s) <= max) return s;
  const cut = encoder.encode(s).subarray(0, max);
  return new TextDecoder().decode(cut).replace(/\uFFFD+$/, "");
}

type Block = { kind: "heading" | "text" } | { kind: "fence"; marker: string };

function isFenceClose(line: string, marker: string): boolean {
  const t = line.trim();
  return t.length >= marker.length && t === marker[0]!.repeat(t.length);
}

function parseBlocks(input: string): Array<Block & { text: string }> {
  const blocks: Array<Block & { text: string }> = [];
  const lines = input.replace(/\r\n?/g, "\n").split("\n");
  let para: string[] = [];
  const flushPara = () => {
    if (para.some((l) => l.trim())) blocks.push({ kind: "text", text: para.join("\n") });
    para = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const open = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (open) {
      flushPara();
      const marker = open[1]!;
      const fence = [line];
      while (++i < lines.length) {
        fence.push(lines[i]!);
        if (isFenceClose(lines[i]!, marker)) break;
      }
      blocks.push({ kind: "fence", marker, text: fence.join("\n") });
    } else if (/^#{1,6}\s/.test(line)) {
      flushPara();
      blocks.push({ kind: "heading", text: line });
    } else if (!line.trim()) {
      flushPara();
    } else {
      para.push(line);
    }
  }
  flushPara();
  return blocks;
}

function hardSplit(line: string, max: number): string[] {
  const out: string[] = [];
  let rest = line;
  while (byteLen(rest) > max) {
    const head = truncateBytes(rest, max);
    out.push(head);
    rest = rest.slice(head.length);
  }
  out.push(rest);
  return out;
}

function packLines(lines: string[], max: number): string[] {
  const out: string[] = [];
  let cur: string[] = [];
  let bytes = 0;
  for (const line of lines.flatMap((l) => (byteLen(l) > max ? hardSplit(l, max) : [l]))) {
    if (cur.length && bytes + 1 + byteLen(line) > max) {
      out.push(cur.join("\n"));
      cur = [];
      bytes = 0;
    }
    bytes += byteLen(line) + (cur.length ? 1 : 0);
    cur.push(line);
  }
  if (cur.length) out.push(cur.join("\n"));
  return out;
}

/** Splits a block larger than `max`; oversize code fences are re-wrapped so every piece stays a valid fence. */
function splitBlock(block: Block & { text: string }, max: number): string[] {
  const lines = block.text.split("\n");
  if (block.kind !== "fence") return packLines(lines, max);
  const open = lines[0]!;
  const closed = lines.length > 1 && isFenceClose(lines.at(-1)!, block.marker);
  const budget = max - byteLen(open) - byteLen(block.marker) - 2;
  if (budget < 256) return packLines(lines, max);
  return packLines(lines.slice(1, closed ? -1 : undefined), budget).map((p) => `${open}\n${p}\n${block.marker}`);
}

/**
 * Groups Markdown (or plain output) into chunks of at most `max` bytes. Each heading starts a new chunk,
 * and fenced code blocks are never split unless a single fence exceeds `max` on its own.
 */
export function chunkMarkdown(input: string, max = MAX_CHUNK_BYTES): Chunk[] {
  const chunks: Chunk[] = [];
  const headings: string[] = [];
  let heading = "";
  let cur: string[] = [];
  let curBytes = 0;
  const flush = () => {
    if (cur.length) chunks.push({ heading, content: cur.join("\n\n") });
    cur = [];
    curBytes = 0;
  };
  const add = (piece: string) => {
    if (cur.length && curBytes + 2 + byteLen(piece) > max) flush();
    curBytes += byteLen(piece) + (cur.length ? 2 : 0);
    cur.push(piece);
  };
  for (const block of parseBlocks(input)) {
    if (block.kind === "heading") {
      flush();
      const [, hashes = "#", title = ""] = /^(#{1,6})\s+(.*)$/.exec(block.text) ?? [];
      headings.length = hashes.length - 1;
      headings[hashes.length - 1] = title.trim();
      heading = headings.filter(Boolean).join(" > ");
    }
    for (const piece of byteLen(block.text) > max ? splitBlock(block, max) : [block.text]) add(piece);
  }
  flush();
  return chunks;
}

const BLOCK = "\uE000";
const BR = "\uE001";
const PRE_OPEN = "\uE002";
const PRE_CLOSE = "\uE003";

const ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", copy: "\u00A9", reg: "\u00AE",
  hellip: "\u2026", mdash: "\u2014", ndash: "\u2013", lsquo: "\u2018", rsquo: "\u2019", ldquo: "\u201C", rdquo: "\u201D",
};

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] !== "#") return ENTITIES[e.toLowerCase()] ?? m;
    const cp = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
  });
}

const DROPPED = new Set(["script", "style", "nav", "noscript", "svg", "iframe", "template", "head", "button"]);
const BLOCKS = new Set(["p", "div", "section", "article", "main", "header", "footer", "aside", "blockquote", "table", "ul", "ol", "dl", "figure", "details"]);

/** Markers written before an element opens and after it closes. */
function markers(name: string, attrs: Record<string, string>, inPre: boolean, baseUrl?: string): [string, string] {
  if (/^h[1-6]$/.test(name)) return [`${BLOCK}${"#".repeat(Number(name[1]))} `, BLOCK];
  if (BLOCKS.has(name)) return [BLOCK, BLOCK];
  switch (name) {
    case "li":
      return [`${BR}- `, ""];
    case "tr":
      return ["", BR];
    case "td":
    case "th":
      return ["", " | "];
    case "br":
      return [BR, ""];
    case "hr":
      return [`${BLOCK}---${BLOCK}`, ""];
    case "pre":
      return [PRE_OPEN, PRE_CLOSE];
    case "code":
      return inPre ? ["", ""] : ["`", "`"];
    case "a": {
      const href = attrs.href;
      if (href === undefined || /^(#|javascript:|mailto:)/i.test(href)) return ["", ""];
      let url = href;
      try {
        url = new URL(href, baseUrl).href;
      } catch {}
      return ["[", `](${url})`];
    }
  }
  return ["", ""];
}

/**
 * Deterministic HTML to Markdown for indexing: drops script/style/nav and other chrome, keeps headings,
 * paragraphs, lists, links, tables (as pipe rows) and code. Private-use markers carry block structure
 * through the parse so whitespace can be collapsed everywhere except inside <pre>. htmlparser2 is plain
 * JavaScript, so this runs the same on Node, Bun and Workers.
 */
export async function htmlToMarkdown(html: string, baseUrl?: string): Promise<string> {
  let rewritten = "";
  let dropDepth = 0;
  let preDepth = 0;
  const closers: Array<{ text: string; pre: boolean }> = [];
  // Entities stay encoded here and are decoded once below, after whitespace handling.
  const parser = new Parser(
    {
      onopentag(name, attrs) {
        if (dropDepth || DROPPED.has(name)) {
          dropDepth++;
          return;
        }
        const [before, after] = markers(name, attrs, preDepth > 0, baseUrl);
        if (name === "pre") preDepth++;
        rewritten += before;
        closers.push({ text: after, pre: name === "pre" });
      },
      onclosetag() {
        if (dropDepth) {
          dropDepth--;
          return;
        }
        const closer = closers.pop();
        if (!closer) return;
        if (closer.pre) preDepth--;
        rewritten += closer.text;
      },
      ontext(text) {
        if (!dropDepth) rewritten += text;
      },
    },
    { decodeEntities: false },
  );
  parser.end(html);

  const parts = rewritten.split(new RegExp(`[${PRE_OPEN}${PRE_CLOSE}]`));
  return parts
    .map((part, i) => {
      if (i % 2 === 1) {
        const code = decodeEntities(part.replaceAll(BR, "\n").replaceAll(BLOCK, "\n")).replace(/^\n+|\s+$/g, "");
        return code ? `\`\`\`\n${code}\n\`\`\`` : "";
      }
      return decodeEntities(part.replace(/\s+/g, " ").replaceAll(BLOCK, "\n\n").replaceAll(BR, "\n"))
        .replace(/[ \t]*\n[ \t]*/g, "\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
    })
    .filter(Boolean)
    .join("\n\n");
}
