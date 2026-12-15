import { Hono } from "hono";
import type { HonoEnv } from "./env";
import { auth } from "./auth";
import { csrf, repoParams, session } from "./guard";
import { onGhError } from "./gh";
import { read, repo } from "./routes/read";
import { write } from "./routes/write";
import { ci } from "./routes/ci";
import { actions } from "./routes/actions";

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

const app = new Hono<HonoEnv>()
  .use(async (c, next) => {
    await next();
    c.header("Content-Security-Policy", "default-src 'self'; img-src 'self' https://avatars.githubusercontent.com data:; style-src 'self' 'unsafe-inline'; connect-src 'self'");
    c.header("X-Content-Type-Options", "nosniff");
    c.header("Referrer-Policy", "same-origin");
  })
  .route("/auth", auth)
  .route("/api", api)
  .all("*", (c) => c.env.ASSETS.fetch(c.req.raw));

app.onError(onGhError);
export default app;
