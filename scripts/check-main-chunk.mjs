// After `vite build`: fail when @xyflow/react lands in the chunks index.html loads eagerly (the editor route must stay lazy).
import { readFileSync } from "node:fs";

const dir = new URL("../dist/client/", import.meta.url);
const html = readFileSync(new URL("index.html", dir), "utf8");
const eager = [...html.matchAll(/(?:src|href)="\/(assets\/[^"]+\.js)"/g)].map((m) => m[1]);
if (!eager.length) throw new Error("no entry chunk found in dist/client/index.html");
// package name or its CSS class prefix, which survives minification
const bad = eager.filter((f) => /@xyflow|react-flow__/.test(readFileSync(new URL(f, dir), "utf8")));
if (bad.length) {
  console.error(`@xyflow/react is in the main chunk(s): ${bad.join(", ")}`);
  process.exit(1);
}
console.log(`main chunk ok: ${eager.length} eager chunk(s) without @xyflow`);
