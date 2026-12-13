// CI: write url=<PREVIEW_URL> to $GITHUB_OUTPUT only when the preview serves PREVIEW_SHA; otherwise the preview run is skipped with a notice.
import { appendFileSync } from "node:fs";
import { confirmedPreview } from "./preview.ts";

const { PREVIEW_URL, PREVIEW_SHA = "", GITHUB_OUTPUT } = process.env;
const url = await confirmedPreview(PREVIEW_URL, PREVIEW_SHA);
if (url) appendFileSync(GITHUB_OUTPUT, `url=${url}\n`);
else console.log(PREVIEW_URL ? `::warning::${PREVIEW_URL} does not serve ${PREVIEW_SHA} yet; skipping the preview run` : "::notice::PREVIEW_URL is unset; skipping the preview run");
