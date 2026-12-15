import { Hono } from "hono";
import type { HonoEnv } from "./env";
import { auth } from "./auth";
import { serveAsset } from "./markdown";
import { csrf, repoParams, session } from "./guard";
import { onGhError } from "./gh";
import { read, repo } from "./routes/read";
import { write } from "./routes/write";
import { ci } from "./routes/ci";
import { actions } from "./routes/actions";
import { oauth, wellKnown } from "./oauth";
import { skills } from "./skills";
import { mcp, serverCard } from "./mcp";
import { cors } from "hono/cors";
import { aiCatalog, apiCatalog, discovery } from "./discovery";
import { searchRoute } from "./search";
import { claim } from "./claim";

const api = new Hono<HonoEnv>()
  .use(async (c, next) => {
    await next();
    c.header("Cache-Control", "private, no-store");
  })
  .use(session)
  .on(["POST", "PUT", "PATCH", "DELETE"], "*", csrf)
  .route("/", read)
  .route("/", actions)
  .use("/r/:o/:r/*", repoParams)
  .route("/r/:o/:r", repo)
  .route("/r/:o/:r", write)
  .route("/r/:o/:r", ci)
  // A sub-app's notFound is ignored once mounted via app.route; catch-all keeps unknown /api/* off the SPA fallback.
  .all("*", (c) => c.json({ error: "not found" }, 404));

const app: Hono<HonoEnv> = new Hono<HonoEnv>()
  .use(async (c, next) => {
    await next();
    // Keep the static asset policy: Vite injects a refresh script and the SPA embeds fonts.
    if (c.var.staticAsset) return;
    // Pages that set their own (OAuth consent) keep it.
    if (!c.res.headers.has("Content-Security-Policy")) c.header("Content-Security-Policy", "default-src 'self'; img-src 'self' https://avatars.githubusercontent.com data:; style-src 'self' 'unsafe-inline'; connect-src 'self'");
    c.header("X-Content-Type-Options", "nosniff");
    // Pages that must not leak even a same-origin referrer (manual code handoff) set their own.
    if (!c.res.headers.has("Referrer-Policy")) c.header("Referrer-Policy", "same-origin");
  })
  .route("/auth", auth)
  // Public discovery GETs answer before the session middleware in `api`.
  .route("/api", discovery)
  .route("/api", api)
  .route("/.well-known", wellKnown)
  .route("/.well-known/agent-skills", skills)
  .get("/.well-known/api-catalog", apiCatalog)
  .get("/.well-known/ai-catalog.json", aiCatalog)
  .get("/.well-known/mcp/server-card.json", serverCard)
  .get("/.well-known/search", searchRoute)
  .route("/oauth", oauth)
  .route("/agent", claim)
  .use("/mcp", cors({ origin: "*", allowHeaders: ["Authorization", "Content-Type", "Mcp-Protocol-Version", "Mcp-Session-Id"], exposeHeaders: ["WWW-Authenticate", "Mcp-Session-Id"] }))
  // Tools call /api in-process with the caller's bearer token.
  .post("/mcp", (c) =>
    mcp(c, async (path, init = {}) =>
      app.request(
        new URL(`/api${path}`, c.req.url).toString(),
        { method: init.method ?? "GET", headers: { Authorization: c.req.header("authorization")!, ...(init.body !== undefined && { "Content-Type": "application/json" }) }, body: init.body === undefined ? undefined : JSON.stringify(init.body) },
        c.env,
      ),
    ),
  )
  .all("/mcp", (c) => c.body(null, 405, { Allow: "POST" }))
  .all("*", (c) => {
    c.set("staticAsset", true);
    return serveAsset(c.req.raw, c.env.ASSETS);
  });

app.onError(onGhError);
export default app;
