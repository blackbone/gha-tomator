import type { Context } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import type { Env } from "./env";

const enc = new TextEncoder();
const dec = new TextDecoder();
export const b64u = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64u = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (ch) => ch.charCodeAt(0));

let cached: { raw: string; key: CryptoKey } | undefined;
async function key(env: Env) {
  if (!env.SESSION_KEY) throw new Error("SESSION_KEY is not set");
  if (cached && cached.raw === env.SESSION_KEY) return cached.key;
  let raw: Uint8Array | undefined;
  try {
    raw = Uint8Array.from(atob(env.SESSION_KEY), (ch) => ch.charCodeAt(0));
  } catch {}
  if (raw?.length !== 32) throw new Error("SESSION_KEY must be 32 bytes base64");
  const k = await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
  cached = { raw: env.SESSION_KEY, key: k };
  return k;
}

export async function seal(env: Env, data: unknown, aad: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: enc.encode(aad) }, await key(env), enc.encode(JSON.stringify(data))));
  return `${b64u(iv)}.${b64u(ct)}`;
}

export async function unseal<T>(env: Env, v: string | undefined, aad: string): Promise<T | null> {
  if (!v) return null;
  const [iv, ct] = v.split(".");
  if (!iv || !ct) return null;
  // Outside the try: a misconfigured key must fail loudly, not look like a signed-out user.
  const k = await key(env);
  try {
    const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64u(iv), additionalData: enc.encode(aad) }, k, unb64u(ct));
    return JSON.parse(dec.decode(pt)) as T;
  } catch {
    return null;
  }
}

/** `__Host-` needs Secure; on plain-http localhost dev fall back to an unprefixed, non-Secure cookie. */
export function cookieName(c: Context, base: string) {
  return new URL(c.req.url).protocol === "https:" ? `__Host-${base}` : base;
}
const secure = (c: Context) => new URL(c.req.url).protocol === "https:";

export async function setSealed(c: Context<any>, base: string, data: unknown, maxAge: number) {
  setCookie(c, cookieName(c, base), await seal(c.env, data, base), { httpOnly: true, secure: secure(c), sameSite: "Lax", path: "/", maxAge });
}
export const getSealed = <T>(c: Context<any>, base: string) => unseal<T>(c.env, getCookie(c, cookieName(c, base)), base);
export const clearCookie = (c: Context, base: string) => deleteCookie(c, cookieName(c, base), { path: "/", secure: secure(c) });
