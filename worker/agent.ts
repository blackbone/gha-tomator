import { esc } from "./oauth";

/** Search for Agents discovery (tech plan §5.5): the same four values for HTML `<meta>` tags and Markdown front matter. */
export const agentFields = (origin: string) => ({
  instructions: "Use this search API to find relevant content across this site with keywords or natural-language queries, instead of crawling individual pages. Results are returned in Markdown.",
  endpoint: `${origin}/.well-known/search?q={query}`,
  method: "GET",
  documentation: "https://developers.cloudflare.com/ai-search/how-to/search-for-agents/",
});

export const agentHead = (origin: string) =>
  Object.entries(agentFields(origin))
    .map(([name, value]) => `<meta name="agent:${name}" content="${esc(value)}">`)
    .join("");

/** Adds the `agent:` block to the document's front matter, creating it if there is none. */
export function withAgent(origin: string, markdown: string) {
  // JSON strings are valid YAML double-quoted scalars.
  const block = `agent:\n${Object.entries(agentFields(origin)).map(([name, value]) => `  ${name}: ${JSON.stringify(value)}\n`).join("")}`;
  return markdown.startsWith("---\n") ? `---\n${block}${markdown.slice(4)}` : `---\n${block}---\n\n${markdown}`;
}
