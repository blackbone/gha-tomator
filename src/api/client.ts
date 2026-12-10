export class ApiError extends Error {
  constructor(public status: number, public body: any, public retryAfter?: number) {
    super(body?.message ?? body?.error ?? `HTTP ${status}`);
  }
  /** SAML SSO authorize URL when an org blocks the token until it is authorized. */
  get ssoUrl(): string | undefined {
    return this.body?.sso_url;
  }
}

/** In-memory ETag cache: path → [etag, data]. A 304 returns the cached data. */
const etags = new Map<string, [string, unknown]>();
let pausedUntil = 0;
export const rateLimitedUntil = () => pausedUntil;

export async function api<T>(path: string, init?: { method?: string; body?: unknown; signal?: AbortSignal }): Promise<T> {
  const method = init?.method ?? "GET";
  const headers: Record<string, string> = {};
  const cached = method === "GET" ? etags.get(path) : undefined;
  if (cached) headers["If-None-Match"] = cached[0];
  if (method !== "GET") Object.assign(headers, { "Content-Type": "application/json", "X-Requested-With": "githubkins" });
  const r = await fetch(path, { method, headers, body: init?.body === undefined ? undefined : JSON.stringify(init.body), signal: init?.signal, credentials: "same-origin" });
  if (r.status === 304 && cached) return cached[1] as T;
  const body = r.status === 204 ? null : await r.json().catch(() => null);
  if (!r.ok) {
    const ra = Number(r.headers.get("retry-after")) || undefined;
    if (r.status === 429 && ra) pausedUntil = Date.now() + ra * 1000;
    if (r.status === 401) window.dispatchEvent(new Event("gk:unauth"));
    throw new ApiError(r.status, body, ra);
  }
  const et = r.headers.get("etag");
  if (method === "GET" && et) etags.set(path, [et, body]);
  return body as T;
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
