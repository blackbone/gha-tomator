import { Hono } from "hono";
import { parse } from "yaml";
import type { HonoEnv } from "../env";
import { gh, ghFetch, ghError } from "../gh";
import { botHeaders } from "../web-bot-auth";
import { splitAction } from "../../shared/uses";
import type { ActionHit, ActionInfo, UsesSource } from "../../src/api/types";

export { splitAction };

/** Major tag (`v4`) when the repo has one for the latest release (`v4.2.2`), else the release tag itself. */
export function pickVersion(latest: string | undefined, tags: string[]) {
  if (!latest) return tags[0] ?? "";
  const major = /^(v?\d+)\./.exec(latest)?.[1];
  return major && tags.includes(major) ? major : latest;
}

/** `inputs:` of an action.yml as a list; bad YAML gives none. */
export function inputsOf(text: string): Pick<ActionInfo, "name" | "description" | "inputs"> {
  let y: any;
  try {
    y = parse(text);
  } catch {
    return { inputs: [] };
  }
  const ins = y?.inputs && typeof y.inputs === "object" ? y.inputs : {};
  return {
    name: typeof y?.name === "string" ? y.name : undefined,
    description: typeof y?.description === "string" ? y.description : undefined,
    inputs: Object.entries<any>(ins).map(([key, v]) => ({
      key,
      required: v?.required === true || v?.required === "true",
      ...(v?.default !== undefined && v?.default !== null && { default: String(v.default) }),
      ...(typeof v?.description === "string" && { description: v.description.trim() }),
    })),
  };
}

/** One Marketplace result → hit; `externalUsesPathPrefix` is what goes before `@` in `uses:` (`owner/repo[/path]`). */
export function toHit(x: any): ActionHit | null {
  const repo = typeof x?.externalUsesPathPrefix === "string" ? x.externalUsesPathPrefix.replace(/@.*$/, "").replace(/\/+$/, "") : "";
  if (!splitAction(repo)) return null;
  return { repo, name: String(x.name ?? repo), description: String(x.description ?? ""), verified: !!x.isVerifiedOwner, stars: typeof x.stars === "number" ? x.stars : null, url: `https://github.com/marketplace/actions/${x.slug}` };
}

export const actions = new Hono<HonoEnv>()
  /**
   * GitHub Marketplace search. No public API: the Marketplace page answers JSON (`{results, totalPages}`) to
   * `Accept: application/json`. Unofficial, so a change on GitHub's side shows up as a 502 in the search box only.
   */
  .get("/actions/search", async (c) => {
    const q = (c.req.query("q") ?? "").trim().slice(0, 100);
    if (q.length < 2) return c.json({ results: [] });
    const url = new URL(`https://github.com/marketplace?type=actions&query=${encodeURIComponent(q)}`);
    const r = await fetch(url, { headers: { Accept: "application/json", "User-Agent": "gha-tomator", ...await botHeaders(c, url) }, redirect: "manual" });
    const j: any = r.ok && r.headers.get("content-type")?.includes("json") ? await r.json().catch(() => null) : null;
    if (!Array.isArray(j?.results)) return c.json({ error: "marketplace", message: `Marketplace search failed (${r.status})` }, 502);
    return c.json({ results: j.results.map(toHit).filter(Boolean) });
  })
  /** Version suggestion, tags and inputs of an action, for `uses` steps. `?uses=owner/repo[/path][@ref]`. */
  .get("/actions/info", async (c) => {
    const a = splitAction(c.req.query("uses") ?? "");
    if (!a) return c.json({ error: "bad uses", message: "expected owner/repo[/path][@ref]" }, 400);
    const base = `/repos/${a.owner}/${a.repo}`;
    const [tags, rel] = await Promise.all([
      gh<{ name: string }[]>(c, `${base}/tags?per_page=100`),
      ghFetch(c, `${base}/releases/latest`).then(async (r) => (r.ok ? ((await r.json()) as { tag_name: string }).tag_name : undefined)),
    ]);
    const names = tags.map((t) => t.name);
    const version = pickVersion(rel, names);
    const ref = a.ref || version;
    let meta: ReturnType<typeof inputsOf> = { inputs: [] };
    for (const f of ["action.yml", "action.yaml"]) {
      const r = await ghFetch(c, `${base}/contents/${a.path ? `${a.path}/` : ""}${f}${ref ? `?ref=${encodeURIComponent(ref)}` : ""}`, { headers: { Accept: "application/vnd.github.raw+json" } });
      if (r.ok) {
        meta = inputsOf(await r.text());
        break;
      }
      if (r.status !== 404) throw await ghError(r);
    }
    const out: ActionInfo = { repo: `${a.owner}/${a.repo}`, path: a.path, ref, version, tags: names.slice(0, 30), ...meta };
    return c.json(out);
  })
  /**
   * Source of an external `uses` for the read-only graph (spec §6.3 item 11): a `.github/workflows/*.y(a)ml` path is
   * that file, anything else is `{path}/action.yml`, then `action.yaml`. `?uses=owner/repo[/path]@ref`, ref required.
   */
  .get("/uses", async (c) => {
    const a = splitAction(c.req.query("uses") ?? "");
    if (!a?.ref) return c.json({ error: "bad uses", message: "expected owner/repo[/path]@ref" }, 400);
    const workflow = /^\.github\/workflows\/[^/]+\.ya?ml$/.test(a.path);
    const files = workflow ? [a.path] : ["action.yml", "action.yaml"].map((f) => (a.path ? `${a.path}/${f}` : f));
    let r: Response | undefined, path = "";
    for (path of files) {
      r = await ghFetch(c, `/repos/${a.owner}/${a.repo}/contents/${path}?ref=${encodeURIComponent(a.ref)}`, { headers: { Accept: "application/vnd.github.raw+json" } });
      if (r.status !== 404) break;
    }
    if (!r!.ok) throw await ghError(r!);
    const out: UsesSource = { kind: workflow ? "workflow" : "action", path, ref: a.ref, text: await r!.text() };
    return c.json(out);
  });
