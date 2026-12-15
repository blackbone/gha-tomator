/// <reference types="vite/client" />
import type { Context } from "hono";
import authMd from "../public/auth.md?raw";
import { withAgent } from "./agent";
import { guideHtml } from "./discovery";
import { signInMarkdown } from "./markdown";
import { skillMarkdown, skillPath } from "./skills";

/**
 * Search for Agents (tech plan §5.5): ranks passages of the public pages bundled with the Worker. No session, no
 * GitHub calls, so signed-in and anonymous callers get the same results and private data can't leak in.
 */
type Passage = { url: string; title: string; text: string };

const LIMIT = 10;
const MAX_QUERY = 200;
const STOP = new Set(["the", "and", "for", "with", "how", "what", "can", "does", "are", "you", "your", "this", "that", "from", "into"]);
const ENTITIES: Record<string, string> = { "&lt;": "<", "&gt;": ">", "&amp;": "&", "&quot;": '"' };

const plain = (s: string) => s.replace(/\s+/g, " ").trim();
const fromHtml = (s: string) => plain(s.replace(/<[^>]+>/g, " ").replace(/&(?:lt|gt|amp|quot|#(\d+));/g, (m, code?: string) => (code ? String.fromCharCode(Number(code)) : ENTITIES[m]!)));
const fromMarkdown = (s: string) => plain(s.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[`*]|^\s*>/gm, ""));

/** One passage per heading; front matter is dropped. */
const markdownPassages = (url: string, md: string): Passage[] =>
  md
    .replace(/^---\n[\s\S]*?\n---\n/, "")
    .split(/^(?=#{1,3} )/m)
    .filter((part) => part.startsWith("#"))
    .map((part) => {
      const [heading = "", ...body] = part.split("\n");
      return { url, title: heading.replace(/^#+\s*/, ""), text: fromMarkdown(body.join("\n")) };
    });

/** One passage per `<h1>`/`<h2>` inside `<main>`, linked to the heading's id when it has one. */
const htmlPassages = (url: string, html: string): Passage[] =>
  html
    .slice(html.indexOf("<main>"))
    .split(/(?=<h[12][ >])/)
    .slice(1)
    .map((part) => {
      const end = part.search(/<\/h[12]>/);
      const id = /^<h2 id="([^"]+)"/.exec(part)?.[1];
      return { url: id ? `${url}#${id}` : url, title: fromHtml(part.slice(0, end)), text: fromHtml(part.slice(end)) };
    });

type Indexed = Passage & { lower: string; titleLower: string };
let index: { origin: string; passages: Indexed[] } | undefined;
/** The published public pages for `origin`: sign-in screen, auth.md, the agent skill and the API guide. */
function passages(origin: string): Indexed[] {
  if (index?.origin !== origin)
    index = {
      origin,
      passages: [
        ...markdownPassages(`${origin}/`, signInMarkdown(new URL(`${origin}/`))),
        ...markdownPassages(`${origin}/auth.md`, authMd),
        ...markdownPassages(`${origin}${skillPath}`, skillMarkdown),
        ...htmlPassages(`${origin}/api/docs`, guideHtml(origin)),
      ].map((p) => ({ ...p, lower: `${p.title}\n${p.text}`.toLowerCase(), titleLower: p.title.toLowerCase() })),
    };
  return index.passages;
}

/** Matching passages, best first: a term in the title counts 3, in the text 1. */
function search(origin: string, query: string) {
  const terms = [...new Set(query.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])].filter((t) => t.length > 2 && !STOP.has(t));
  return passages(origin)
    .map((p) => ({ p, score: terms.reduce((sum, t) => sum + (p.titleLower.includes(t) ? 3 : p.lower.includes(t) ? 1 : 0), 0) }))
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, LIMIT)
    .map(({ p }) => ({ url: p.url, title: p.title, excerpt: excerpt(p.text, terms) }));
}

/** About 240 characters of text around the first matching term. */
function excerpt(text: string, terms: string[]) {
  const lower = text.toLowerCase();
  const hits = terms.map((t) => lower.indexOf(t)).filter((i) => i >= 0);
  // A title-only match shows the section's opening.
  const at = hits.length ? Math.min(...hits) : 0;
  const start = at > 80 ? text.lastIndexOf(" ", at - 60) + 1 : 0;
  const cut = text.slice(start, start + 240);
  return `${start ? "…" : ""}${cut}${start + 240 < text.length ? "…" : ""}`;
}

/** The query as inert single-line Markdown. */
const quote = (q: string) => q.replace(/[\\`*_{}[\]()<>#+\-.!|"~&]/g, "\\$&");
const label = (s: string) => s.replace(/[\\[\]]/g, "\\$&");

const MARKDOWN = { "Content-Type": "text/markdown; charset=utf-8" };

export function searchRoute(c: Context) {
  const origin = new URL(c.req.url).origin;
  const q = plain((c.req.query("q") ?? "").replace(/\p{Cc}/gu, " ")).slice(0, MAX_QUERY);
  if (!q) {
    const body = `# Search needs a query\n\nPass keywords or a question in \`q\`, URL-encoded: \`${origin}/.well-known/search?q=manual+builds\`. Results are Markdown passages with links to public pages.\n`;
    return c.body(withAgent(origin, body), 400, { ...MARKDOWN, "Cache-Control": "no-store" });
  }
  const results = search(origin, q);
  const list = results.length
    ? results.map((r, i) => `${i + 1}. [${label(r.title)}](${r.url})\n\n   ${r.excerpt}`).join("\n\n")
    : `No public pages match. Try other keywords, or start at [the home page](${origin}/).`;
  return c.body(withAgent(origin, `# Search results for: "${quote(q)}"\n\n${list}\n`), 200, { ...MARKDOWN, "Cache-Control": "public, max-age=300", "Accept-Query": "text/plain" });
}
