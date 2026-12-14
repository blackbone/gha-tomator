import { env } from "cloudflare:workers";
import { vi } from "vitest";
import app from "../index";
import type { Env, Session } from "../env";
import { seal } from "../session";

/** Bindings from wrangler.jsonc plus the test values in vitest.workers.config.ts. */
export const testEnv = env as unknown as Env;
/** https, so cookies get the `__Host-` prefix as in production. */
export const ORIGIN = "https://gk.test";
export const TOKEN = "ghu_test_access_token_123";
export const CSRF = { Origin: ORIGIN, "X-Requested-With": "gha-tomator" };

const allow = { limit: async () => ({ success: true }) } as unknown as RateLimit;
/** Runs the Worker's app with always-allow rate limiters (the real ones would trip across tests); `bindings` override single bindings. */
export const call = (path: string, init: RequestInit = {}, bindings: Partial<Env> = {}) =>
  app.request(`${ORIGIN}${path}`, init, { ...testEnv, RL_API: allow, RL_AUTH: allow, RL_WRITE: allow, ...bindings });

export const sessionCookie = async (s: Partial<Session> = {}) =>
  `__Host-s=${await seal(testEnv, { tok: TOKEN, exp: Math.floor(Date.now() / 1000) + 3600, uid: 1, login: "octo", ...s }, "s")}`;

/** `call` as a signed-in user; non-GET requests also get the CSRF headers and a JSON content type. `headers` override any of them. */
export const authed = async (path: string, init: Omit<RequestInit, "headers"> & { headers?: Record<string, string> } = {}) =>
  call(path, { ...init, headers: { ...(init.method && init.method !== "GET" && { ...CSRF, "Content-Type": "application/json" }), Cookie: await sessionCookie(), ...init.headers } });

/** The full Set-Cookie line for `name`, if the response sets it. */
export const setCookie = (r: Response, name: string) => r.headers.getSetCookie().find((c) => c.startsWith(`${name}=`));
export const cookieValue = (line: string | undefined) => line?.slice(line.indexOf("=") + 1).split(";")[0];

export const refuse = { limit: async () => ({ success: false }) } as unknown as RateLimit;

/** Mocks outbound fetch by `METHOD url`; unknown requests throw, so a test never touches the network. */
export function mockGitHub(routes: Record<string, (r: Request) => Response | Promise<Response>>) {
  const calls: Request[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const r = new Request(input, init);
    calls.push(r.clone());
    const h = routes[`${r.method} ${r.url}`];
    if (!h) throw new Error(`unmocked fetch ${r.method} ${r.url}`);
    return h(r);
  });
  return calls;
}
