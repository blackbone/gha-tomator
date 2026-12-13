import type { Context } from "hono";
import type { HonoEnv } from "./env";
import { clearCookie } from "./session";
import { parseSso } from "../src/api/sso";
import { decodeEtag, encodeEtag } from "./etag";

export const API_VERSION = "2026-03-10";
type C = Context<HonoEnv>;

export class GhError extends Error {
  constructor(public status: number, public body: unknown, public retryAfter?: string, public ssoUrl?: string) {
    super(typeof body === "object" && body && "message" in body ? String((body as { message: unknown }).message) : `GitHub ${status}`);
  }
}

/** Raw call to api.github.com with the session user's token. Path is always built on the server. */
export function ghFetch(c: C, path: string, init: RequestInit & { etag?: string } = {}) {
  const h = new Headers(init.headers);
  h.set("Authorization", `Bearer ${c.get("session").tok}`);
  h.set("Accept", h.get("Accept") ?? "application/vnd.github+json");
  h.set("X-GitHub-Api-Version", API_VERSION);
  h.set("User-Agent", "githubkins");
  if (init.etag) h.set("If-None-Match", init.etag);
  return fetch(path.startsWith("https://") ? path : `https://api.github.com${path}`, { ...init, headers: h });
}

function retryAfter(r: Response) {
  const ra = r.headers.get("retry-after");
  if (ra) return ra;
  if (r.headers.get("x-ratelimit-remaining") === "0") {
    const reset = Number(r.headers.get("x-ratelimit-reset"));
    if (reset) return String(Math.max(1, reset - Math.floor(Date.now() / 1000)));
  }
  return undefined;
}

/** GhError from a non-2xx response, with rate-limit and SAML SSO details. */
export const ghError = async (r: Response) => new GhError(r.status, await r.json().catch(() => null), retryAfter(r), parseSso(r.headers.get("x-github-sso")).url);

async function json<T>(r: Response): Promise<T> {
  if (!r.ok) throw await ghError(r);
  return r.status === 204 ? (undefined as T) : r.json<T>();
}

/** JSON call; throws GhError on non-2xx. */
export async function gh<T>(c: C, path: string, init: RequestInit = {}): Promise<T> {
  return json<T>(await ghFetch(c, path, init));
}

export async function graphql<T>(c: C, query: string, variables: Record<string, unknown>): Promise<T> {
  const r = await gh<{ data?: T; errors?: { type?: string; message: string }[] }>(c, "/graphql", { method: "POST", body: JSON.stringify({ query, variables }) });
  if (r.errors?.length) throw new GhError(422, { message: r.errors.map((e) => e.message).join("; "), errors: r.errors });
  return r.data as T;
}

/** List endpoints flag orgs whose results GitHub hid until the token is SAML-authorized: adds `sso_partial` to object bodies. */
export function withSsoPartial(out: unknown, ssoHeader: string | null) {
  const orgs = parseSso(ssoHeader).orgs;
  return orgs && out && typeof out === "object" && !Array.isArray(out) ? { ...out, sso_partial: orgs } : out;
}

/** GET passthrough with ETag: forwards If-None-Match, returns 304 as is. */
export async function passthrough(c: C, path: string, pick?: (j: any) => unknown) {
  const r = await ghFetch(c, path, { etag: c.req.header("if-none-match") });
  if (r.status === 304) return c.body(null, 304, { ETag: r.headers.get("etag") ?? "" });
  const j = await json<any>(r);
  return c.json(withSsoPartial(pick ? pick(j) : j, r.headers.get("x-github-sso")), 200, r.headers.get("etag") ? { ETag: r.headers.get("etag")! } : {});
}

type Parts<T extends unknown[]> = { data: T; etag?: string };
/** Like `Parts`, with `undefined` for every part GitHub answered 304 to: unchanged since the client's ETag. */
type Patch<T extends unknown[]> = { data: { [K in keyof T]: T[K] | undefined }; etag?: string };

/**
 * Several GETs behind one composite ETag (see etag.ts). Null when every part answered 304: the caller replies 304.
 * Otherwise, by default, parts that answered 304 are refetched in full and parts that changed reuse their 200.
 * With `patch` the 304 parts are not refetched but left `undefined` (the client holds them), which saves a counted
 * GET per unchanged part; the composite then keeps their previous upstream ETags.
 */
export async function ghParts<T extends unknown[]>(c: C, paths: { [K in keyof T]: string }, patch?: false): Promise<Parts<T> | null>;
export async function ghParts<T extends unknown[]>(c: C, paths: { [K in keyof T]: string }, patch: boolean): Promise<Patch<T> | null>;
export async function ghParts<T extends unknown[]>(c: C, paths: { [K in keyof T]: string }, patch = false): Promise<Patch<T> | null> {
  const prev = decodeEtag(c.req.header("if-none-match"), paths.length);
  let rs = await Promise.all(paths.map((p, i) => ghFetch(c, p, { etag: prev?.[i] })));
  if (prev && rs.every((r) => r.status === 304)) return null;
  const bad = rs.find((r) => !r.ok && r.status !== 304);
  if (bad) await json(bad); // fail before the refetch round, which would spend counted calls (possibly while rate-limited)
  if (!patch) rs = await Promise.all(rs.map((r, i) => (r.status === 304 ? ghFetch(c, paths[i]!) : r)));
  const data = await Promise.all(rs.map((r) => (r.status === 304 ? undefined : json(r))));
  // A 304 part has no body, so only `prev` (defined whenever GitHub could answer 304) can supply its ETag.
  return { data: data as Patch<T>["data"], etag: encodeEtag(rs.map((r, i) => (r.status === 304 ? (r.headers.get("etag") ?? prev?.[i]) : r.headers.get("etag")))) };
}

export function onGhError(err: Error, c: C) {
  if (!(err instanceof GhError)) {
    console.error(err.message);
    return c.json({ error: "internal", message: err.message }, 500);
  }
  const body = { error: "github", status: err.status, message: err.message, ...(err.ssoUrl && { sso_url: err.ssoUrl }) };
  if (err.status === 401) {
    clearCookie(c, "s");
    return c.json({ ...body, error: "unauthenticated" }, 401);
  }
  if (err.retryAfter && (err.status === 403 || err.status === 429)) return c.json({ ...body, error: "rate limited" }, 429, { "Retry-After": err.retryAfter });
  return c.json(body, err.status as 400);
}
