import { useEffect } from "react";
import { statusOf } from "@/components/status";
import tomator from "@/assets/favicon/tomator.svg?url";
import queued from "@/assets/favicon/queued.svg?url";
import running from "@/assets/favicon/running.svg?url";
import spin from "@/assets/favicon/running-spin.svg?url";
import success from "@/assets/favicon/success.svg?url";
import failure from "@/assets/favicon/failure.svg?url";

export type Fav = "default" | "queued" | "running" | "success" | "failure";

/** Run status → tab icon (spec §6.2): timeouts count as failures, other conclusions keep the default mark. */
export function favOf(status?: string | null, conclusion?: string | null): Fav {
  if (status === "in_progress") return "running";
  const s = statusOf(status, conclusion);
  return s.active ? "queued" : s.tone === "ok" ? "success" : s.tone === "bad" ? "failure" : "default";
}

const urls = { default: tomator, queued, running, success, failure };

export function setFavicon(f: Fav) {
  const link = document.querySelector<HTMLLinkElement>("link[rel~='icon']") ?? document.head.appendChild(Object.assign(document.createElement("link"), { rel: "icon" }));
  // The spinner's first frame is the static symbol, so browsers that don't animate SVG favicons still show it.
  const url = f === "running" && !matchMedia("(prefers-reduced-motion: reduce)").matches ? spin : urls[f];
  if (link.getAttribute("href") !== url) link.href = url;
}

/** Shows `f` while mounted; back to Tomator on unmount (navigation away, sign-out). */
export function useFavicon(f: Fav) {
  useEffect(() => {
    setFavicon(f);
    return () => setFavicon("default");
  }, [f]);
}
