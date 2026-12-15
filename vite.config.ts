import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { cloudflare } from "@cloudflare/vite-plugin";
import { fileURLToPath } from "node:url";
import { versionPlugin } from "./scripts/preview";

const sitemap: Plugin = {
  name: "sitemap",
  applyToEnvironment: (env) => env.name === "client",
  generateBundle: {
    order: "post",
    handler(_, bundle) {
      const origin = "https://gha-tomator.uprt.dev";
      // Only published HTML entries are public. Repository routes live behind AuthGate.
      const urls = Object.keys(bundle)
        .filter((file) => file.endsWith(".html") && !file.endsWith("/404.html") && file !== "404.html")
        .map((file) => {
          const path = file.replace(/(^|\/)index\.html$/, "$1").replace(/\.html$/, "");
          const loc = path.split("/").map(encodeURIComponent).join("/").replaceAll("'", "&apos;");
          return `  <url><loc>${origin}/${loc}</loc></url>`;
        });
      this.emitFile({
        type: "asset", fileName: "sitemap.xml",
        source: `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.join("\n")}
</urlset>
`,
      });
      this.emitFile({ type: "asset", fileName: "robots.txt", source: `Sitemap: ${origin}/sitemap.xml\n` });
    },
  },
};

export default defineConfig({
  plugins: [react(), tailwindcss(), cloudflare(), versionPlugin(process.env.WORKERS_CI_COMMIT_SHA), sitemap],
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)), "@shared": fileURLToPath(new URL("./shared", import.meta.url)) } },
});
