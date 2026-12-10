import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";
export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  // workflow-parser imports its schema JSON without an import attribute; inline it so Vite handles the JSON as in the app build.
  test: { include: ["src/**/*.test.{ts,tsx}", "shared/**/*.test.ts", "worker/**/*.test.ts"], server: { deps: { inline: ["@actions/workflow-parser"] } } },
});
