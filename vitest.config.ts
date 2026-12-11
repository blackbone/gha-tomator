import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";
export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)), "@shared": fileURLToPath(new URL("./shared", import.meta.url)) } },
  test: {
    projects: [
      // workflow-parser imports its schema JSON without an import attribute; inline it so Vite handles the JSON as in the app build.
      // worker/**: main's node-side Worker tests (worker/gh.test.ts etc.); worker/test/ runs in the workers project.
      { extends: true, test: { name: "node", include: ["src/**/*.test.{ts,tsx}", "shared/**/*.test.ts", "worker/**/*.test.ts", "e2e/**/*.test.ts"], exclude: ["worker/test/**"], server: { deps: { inline: ["@actions/workflow-parser"] } } } },
      "./vitest.workers.config.ts",
    ],
  },
});
