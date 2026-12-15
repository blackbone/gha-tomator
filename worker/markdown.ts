import { parseAccept } from "hono/utils/accept";
import { loginHref, signInErrorText, SIGN_IN_DESCRIPTION, SIGN_IN_NOTICE } from "../shared/signIn";
import { agentHead, withAgent } from "./agent";

// The static HTML is an empty React mount. Render the public sign-in screen from the same copy.
export function signInMarkdown(url: URL) {
  const error = signInErrorText(url.searchParams.get("error"));
  const login = loginHref(url).replaceAll("(", "%28").replaceAll(")", "%29");
  return error
    ? `# Sign-in didn't complete\n\n${error}\n\n[Try again](${login})\n\n[Back to start](/)\n`
    : `# gha-tomator\n\n${SIGN_IN_DESCRIPTION}\n\n[Sign in with GitHub](${login})\n\n${SIGN_IN_NOTICE}\n`;
}

const isType = (res: Response, type: string) => new RegExp(`^${type}(?:;|$)`, "i").test(res.headers.get("Content-Type") ?? "");

/** A Markdown body generated here: the asset's validators and encoding describe other bytes. */
function markdownResponse(request: Request, from: Headers, body: string) {
  const headers = new Headers(from);
  for (const name of ["Content-Length", "Content-Encoding", "ETag", "Last-Modified", "Accept-Ranges"]) headers.delete(name);
  headers.set("Content-Type", "text/markdown; charset=utf-8");
  return new Response(request.method === "HEAD" ? null : withAgent(new URL(request.url).origin, body), { headers });
}

export async function serveAsset(request: Request, assets: Fetcher) {
  const types = parseAccept(request.headers.get("Accept") ?? "");
  const quality = (type: string) => types.find((entry) => entry.type.toLowerCase() === type)?.q;
  const markdown = quality("text/markdown") ?? 0;
  const html = quality("text/html") ?? quality("text/*") ?? quality("*/*") ?? 0;
  const asset = await assets.fetch(request);
  // Published Markdown (auth.md) carries the search advertisement in its front matter.
  if (asset.status === 200 && isType(asset, "text/markdown")) return markdownResponse(request, asset.headers, await asset.text());
  if (![200, 304].includes(asset.status) || !isType(asset, "text/html")) return asset;

  if (!markdown || markdown < html) {
    const headers = new Headers(asset.headers);
    headers.append("Vary", "Accept");
    if (asset.status === 304) return new Response(null, { status: 304, headers });
    headers.delete("Content-Length");
    const meta = agentHead(new URL(request.url).origin);
    return new HTMLRewriter().on("head", { element: (head) => void head.append(meta, { html: true }) }).transform(new Response(asset.body, { headers }));
  }

  // An HTML validator can yield 304, but never validates the Markdown representation.
  const res = markdownResponse(request, asset.headers, signInMarkdown(new URL(request.url)));
  res.headers.append("Vary", "Accept");
  res.headers.set("Cache-Control", "private, no-store");
  return res;
}
