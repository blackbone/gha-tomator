import { parseAccept } from "hono/utils/accept";
import { loginHref, signInErrorText, SIGN_IN_DESCRIPTION, SIGN_IN_NOTICE } from "../shared/signIn";

// The static HTML is an empty React mount. Render the public sign-in screen from the same copy.
function signInMarkdown(url: URL) {
  const error = signInErrorText(url.searchParams.get("error"));
  const login = loginHref(url).replaceAll("(", "%28").replaceAll(")", "%29");
  return error
    ? `# Sign-in didn't complete\n\n${error}\n\n[Try again](${login})\n\n[Back to start](/)\n`
    : `# gha-tomator\n\n${SIGN_IN_DESCRIPTION}\n\n[Sign in with GitHub](${login})\n\n${SIGN_IN_NOTICE}\n`;
}

export async function serveAsset(request: Request, assets: Fetcher) {
  const types = parseAccept(request.headers.get("Accept") ?? "");
  const quality = (type: string) => types.find((entry) => entry.type.toLowerCase() === type)?.q;
  const markdown = quality("text/markdown") ?? 0;
  const html = quality("text/html") ?? quality("text/*") ?? quality("*/*") ?? 0;
  const asset = await assets.fetch(request);
  if (![200, 304].includes(asset.status) || !/^text\/html(?:;|$)/i.test(asset.headers.get("Content-Type") ?? "")) return asset;

  const headers = new Headers(asset.headers);
  headers.append("Vary", "Accept");
  if (!markdown || markdown < html) return new Response(asset.body, { status: asset.status, headers });

  // An HTML validator can yield 304, but never validates the Markdown representation.
  for (const name of ["Content-Length", "Content-Encoding", "ETag", "Last-Modified", "Accept-Ranges"]) headers.delete(name);
  headers.set("Content-Type", "text/markdown; charset=utf-8");
  headers.set("Cache-Control", "private, no-store");
  return new Response(request.method === "HEAD" ? null : signInMarkdown(new URL(request.url)), { headers });
}
