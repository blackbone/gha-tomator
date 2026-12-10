import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";
export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  test: {
    projects: [
      // workflow-parser imports its schema JSON without an import attribute; inline it so Vite handles the JSON as in the app build.
      { extends: true, test: { name: "node", include: ["src/**/*.test.ts", "shared/**/*.test.ts", "worker/**/*.test.ts"], exclude: ["worker/test/**"], server: { deps: { inline: ["@actions/workflow-parser"] } } } },
      "./vitest.workers.config.ts",
    ],
  },
});
