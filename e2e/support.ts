import { createHmac } from "node:crypto";
import type { APIRequestContext } from "@playwright/test";

/** Test accounts and org of the acceptance suite (e2e/README.md); unset → the suite is skipped. */
export const users = {
  a: { login: process.env.E2E_USER_A, password: process.env.E2E_PASSWORD_A, totp: process.env.E2E_TOTP_A },
  b: { login: process.env.E2E_USER_B, password: process.env.E2E_PASSWORD_B, totp: process.env.E2E_TOTP_B },
};
export type User = keyof typeof users;
export const org = process.env.E2E_ORG ?? "";
export const configured = !!org && Object.values(users).every((u) => u.login && u.password && u.totp);
export const notConfigured = "E2E_ORG and E2E_USER_/E2E_PASSWORD_/E2E_TOTP_ A and B are not set";
export const stateOf = (u: User) => `e2e/.auth/${u}.json`;

/** Fixture repos in the test org: who may do what is set up on GitHub, see e2e/README.md. */
export const repos = { a: "e2e-a", b: "e2e-b", shared: "e2e-shared", readonly: "e2e-readonly" } as const;
export const api = (repo: string, path = "") => `/api/r/${org}/${repo}${path}`;

/** RFC 6238 TOTP (SHA-1, 30 s, 6 digits) from a base32 secret, as GitHub's 2FA expects. */
export function totp(secret: string, now = Date.now()) {
  const bits = [...secret.replace(/[\s=]/g, "").toUpperCase()].map((ch) => "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(ch).toString(2).padStart(5, "0")).join("");
  const key = Buffer.from(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(now / 30_000)));
  const h = createHmac("sha1", key).update(counter).digest();
  const o = h[h.length - 1]! & 0xf;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

/** A mutation as the SPA sends it: the Worker's CSRF guard wants our Origin and X-Requested-With. */
export const post = (request: APIRequestContext, baseURL: string, path: string, data: unknown) =>
  request.post(path, { data, headers: { Origin: new URL(baseURL).origin, "X-Requested-With": "githubkins" } });
