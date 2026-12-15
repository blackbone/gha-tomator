import { expect, it } from "vitest";
import { call, mockGitHub, ORIGIN, sessionCookie } from "./helpers";

const directory = "/.well-known/http-message-signatures-directory";
const encode = (s: string) => new TextEncoder().encode(s);
const base64 = (bytes: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(bytes)));

it("publishes only the public key and signs the directory and Marketplace search with it", async () => {
  const pair = await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"]) as CryptoKeyPair;
  const env = { WEB_BOT_AUTH_KEY: base64(await crypto.subtle.exportKey("pkcs8", pair.privateKey) as ArrayBuffer) };
  const res = await call(directory, {}, env);
  expect(res.status).toBe(200);
  expect(res.headers.get("content-type")).toBe("application/http-message-signatures-directory+json");
  const { x } = await crypto.subtle.exportKey("jwk", pair.publicKey) as JsonWebKey;
  const jwk = { crv: "Ed25519", kty: "OKP", x };
  const kid = base64(await crypto.subtle.digest("SHA-256", encode(JSON.stringify(jwk)))).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
  expect(await res.json()).toEqual({ keys: [{ ...jwk, kid }] });

  async function verify(headers: Headers, tag: string, components: string, lines: string) {
    const input = headers.get("signature-input")!;
    expect(input.startsWith(`sig1=(${components});`)).toBe(true);
    expect(input).toContain(`;tag="${tag}"`);
    expect(input).toContain(`;keyid="${kid}"`);
    const created = Number(/;created=(\d+)/.exec(input)?.[1]);
    expect(Math.abs(Math.floor(Date.now() / 1000) - created)).toBeLessThan(5);
    expect(input).toContain(`;expires=${created + 60}`);
    const sig = /^sig1=:(.+):$/.exec(headers.get("signature")!)![1]!;
    const data = encode(`${lines}\n"@signature-params": ${input.slice(5)}`);
    expect(await crypto.subtle.verify("Ed25519", pair.publicKey, Uint8Array.from(atob(sig), c => c.charCodeAt(0)), data)).toBe(true);
  }
  await verify(res.headers, "http-message-signatures-directory", '"@authority";req', '"@authority";req: gk.test');

  const calls = mockGitHub({ "GET https://github.com/marketplace?type=actions&query=setup%20node": () => Response.json({ results: [] }) });
  const search = await call("/api/actions/search?q=setup%20node", { headers: { Cookie: await sessionCookie() } }, env);
  expect(search.status).toBe(200);
  const headers = calls[0]!.headers;
  expect(calls[0]!.redirect).toBe("manual");
  expect(headers.get("signature-agent")).toBe(`"${ORIGIN}"`);
  expect(headers.has("authorization")).toBe(false);
  await verify(headers, "web-bot-auth", '"@authority" "@method" "@path" "@query" "signature-agent"',
    `"@authority": github.com\n"@method": GET\n"@path": /marketplace\n"@query": ?type=actions&query=setup%20node\n"signature-agent": "${ORIGIN}"`);
});

it("keeps Marketplace search unsigned without a key", async () => {
  const calls = mockGitHub({ "GET https://github.com/marketplace?type=actions&query=node": () => Response.json({ results: [] }) });
  const res = await call("/api/actions/search?q=node", { headers: { Cookie: await sessionCookie() } }, { WEB_BOT_AUTH_KEY: undefined });
  expect(res.status).toBe(200);
  expect(calls[0]!.headers.has("signature-agent")).toBe(false);
  expect(calls[0]!.headers.has("signature")).toBe(false);
});

it.each([undefined, "invalid secret"])("returns no identity for a missing or invalid signing key", async (WEB_BOT_AUTH_KEY) => {
  const res = await call(directory, {}, { WEB_BOT_AUTH_KEY });
  expect(res.status).toBe(503);
  expect(res.headers.has("signature")).toBe(false);
  expect(await res.text()).not.toContain("invalid secret");
});
