import type { Context } from "hono";
import type { HonoEnv } from "./env";
import { rand, s256 } from "./auth";

const directory = "http-message-signatures-directory";

async function signer(secret?: string) {
  if (!secret) return null;
  let key: CryptoKey;
  try {
    const der = Uint8Array.from(atob(secret), (c) => c.charCodeAt(0));
    key = await crypto.subtle.importKey("pkcs8", der, "Ed25519", true, ["sign"]);
  } catch {
    return null;
  }
  // RFC 7638 thumbprints use only the public members in lexicographic order.
  const { x } = await crypto.subtle.exportKey("jwk", key) as JsonWebKey;
  const jwk = { crv: "Ed25519", kty: "OKP", x };
  const kid = await s256(JSON.stringify(jwk));

  async function sign(tag: string, components: Record<string, string>) {
    const created = Math.floor(Date.now() / 1000);
    const params = `(${Object.keys(components).join(" ")});alg="ed25519";keyid="${kid}";nonce="${rand()}";tag="${tag}";created=${created};expires=${created + 60}`;
    const lines = Object.entries(components).map(([name, value]) => `${name}: ${value}`);
    lines.push(`"@signature-params": ${params}`);
    const sig = await crypto.subtle.sign("Ed25519", key, new TextEncoder().encode(lines.join("\n")));
    return { "Signature-Input": `sig1=${params}`, Signature: `sig1=:${btoa(String.fromCharCode(...new Uint8Array(sig)))}:` };
  }
  return { jwk: { ...jwk, kid }, sign };
}

export async function signatureDirectory(c: Context<HonoEnv>) {
  const bot = await signer(c.env.WEB_BOT_AUTH_KEY);
  if (!bot) return c.json({ error: "signing unavailable" }, 503, { "Cache-Control": "no-store" });
  const headers = await bot.sign(directory, { '"@authority";req': new URL(c.req.url).host });
  return c.json({ keys: [bot.jwk] }, 200, { ...headers, "Content-Type": `application/${directory}+json`, "Cache-Control": "no-store" });
}

export async function botHeaders(c: Context<HonoEnv>, url: URL) {
  const origin = new URL(c.req.url).origin;
  if (!origin.startsWith("https://") || !c.env.WEB_BOT_AUTH_KEY) return {};
  const bot = await signer(c.env.WEB_BOT_AUTH_KEY);
  if (!bot) throw new Error("Invalid Web Bot Auth signing key");
  const agent = `"${origin}"`;
  const headers = await bot.sign("web-bot-auth", {
    '"@authority"': url.host,
    '"@method"': "GET",
    '"@path"': url.pathname,
    '"@query"': url.search,
    '"signature-agent"': agent,
  });
  return { ...headers, "Signature-Agent": agent };
}
