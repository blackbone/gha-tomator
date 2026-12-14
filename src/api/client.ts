import { rateLimited, rateOk } from "@/lib/poll";
import { PATCH_HEADER } from "./types";

export class ApiError extends Error {
  constructor(public status: number, public body: any, public retryAfter?: number) {
    super(body?.message ?? body?.error ?? `HTTP ${status}`);
  }
  /** SAML SSO authorize URL when an org blocks the token until it is authorized. */
  get ssoUrl(): string | undefined {
    return this.body?.sso_url;
  }
}

/**
 * In-memory ETag store (tech-plan §4): request path (with its query, so every page has its own entry) → the ETag and
 * the body it belongs to. A 304 returns that body. Per tab only, never persisted; dropped with the session.
 */
const etags = new Map<string, [etag: string, body: unknown]>();
/** Bumped on every reset: a response to a request sent before the reset must not refill the store. */
let session = 0;

/** Drop every ETag and body: a 401 does it, a sign-in as another user starts from an empty store. */
export function resetEtags() {
  etags.clear();
  session++;
}

export type ApiInit = {
  method?: string;
  body?: unknown;
  signal?: AbortSignal;
  /**
   * GET only. When the store holds the body of the ETag sent, ask for a partial reply (`PATCH_HEADER`): top-level keys
   * the server leaves out are unchanged since that ETag and are taken from the held body. A full reply merges the same way.
   */
  patch?: boolean;
};

export async function api<T>(path: string, init?: ApiInit): Promise<T> {
  const method = init?.method ?? "GET";
  const get = method === "GET";
  const headers: Record<string, string> = {};
  const sent = session;
  const cached = get ? etags.get(path) : undefined;
  const patch = !!(cached && init?.patch);
  if (cached) headers["If-None-Match"] = cached[0];
  if (patch) headers[PATCH_HEADER] = "1";
  if (!get) Object.assign(headers, { "Content-Type": "application/json", "X-Requested-With": "gha-tomator" });
  const r = await fetch(path, { method, headers, body: init?.body === undefined ? undefined : JSON.stringify(init.body), signal: init?.signal, credentials: "same-origin" });
  if (r.ok || r.status === 304) rateOk();
  if (r.status === 304 && cached) return cached[1] as T;
  const body = r.status === 204 ? null : await r.json().catch(() => null);
  if (!r.ok) {
    const ra = Number(r.headers.get("retry-after")) || undefined;
    if (r.status === 429) rateLimited(ra);
    if (r.status === 401) {
      resetEtags();
      window.dispatchEvent(new Event("gk:unauth"));
    }
    throw new ApiError(r.status, body, ra);
  }
  const data = patch && body && typeof body === "object" ? { ...(cached![1] as object), ...body } : body;
  const et = r.headers.get("etag");
  if (get && sent === session) {
    if (et) etags.set(path, [et, data]);
    // A 200 without an ETag leaves nothing to revalidate against: never pair the old ETag with a newer body.
    else etags.delete(path);
  }
  return data as T;
}

export const repoPath = (o: string, r: string) => `/api/r/${encodeURIComponent(o)}/${encodeURIComponent(r)}`;

export function errorText(e: unknown) {
  if (!(e instanceof ApiError)) return e instanceof Error ? e.message : String(e);
  if (e.ssoUrl) return "This organization requires SAML SSO: authorize your token";
  if (e.status === 401) return "Session expired, sign in again.";
  if (e.status === 404) return "Not found, no access, or the App is not installed on this repo.";
  if (e.status === 403) return `Forbidden: ${e.message}`;
  if (e.status === 429) return `Rate limited${e.retryAfter ? `, retry in ${e.retryAfter} s` : ""}.`;
  return `${e.status}: ${e.message}`;
}
