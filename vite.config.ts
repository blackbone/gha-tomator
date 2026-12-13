import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { cloudflare } from "@cloudflare/vite-plugin";
import { fileURLToPath } from "node:url";

// Workers Builds sets WORKERS_CI_COMMIT_SHA; /version.txt lets CI confirm which commit a preview serves.
const sha = process.env.WORKERS_CI_COMMIT_SHA;
const version: Plugin = {
  name: "version",
  applyToEnvironment: (env) => env.name === "client",
  generateBundle() {
    if (sha) this.emitFile({ type: "asset", fileName: "version.txt", source: sha });
  },
};

export default defineConfig({
  plugins: [react(), tailwindcss(), cloudflare(), version],
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)), "@shared": fileURLToPath(new URL("./shared", import.meta.url)) } },
});
