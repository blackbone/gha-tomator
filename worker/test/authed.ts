import { call, CSRF, sessionCookie } from "./helpers";

/** `call` as a signed-in user; non-GET requests also get the CSRF headers and a JSON content type. `headers` override any of them. */
export const authed = async (path: string, init: Omit<RequestInit, "headers"> & { headers?: Record<string, string> } = {}) =>
  call(path, { ...init, headers: { ...(init.method && init.method !== "GET" && { ...CSRF, "Content-Type": "application/json" }), Cookie: await sessionCookie(), ...init.headers } });
