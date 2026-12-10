import { defineConfig } from "vitest/config";
import { cloudflareTest } from "@cloudflare/vitest-plugin";

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        // Test-only values: a fixed 32-byte key and dummy App credentials.
        bindings: { SESSION_KEY: "BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc=", GITHUB_CLIENT_ID: "test-client-id", GITHUB_CLIENT_SECRET: "test-client-secret" },
        // Backstop: tests mock fetch per case; anything that slips through never reaches the network.
        outboundService: (req) => new Response(`unmocked ${req.url}`, { status: 502 }),
      },
    }),
  ],
  test: { name: "workers", include: ["worker/test/**/*.test.ts"], restoreMocks: true },
});
