import { Hono } from "hono";
import { parseDocument } from "yaml";
import type { HonoEnv } from "../env";
import { gh, GhError, graphql } from "../gh";
import { writeLimit } from "../guard";
import { PublishBody, type CiFile, type CiTree, type PublishResult } from "../../shared/schemas";

const CI = "ci";
const PATH_OK = /^\.github\/workflows\/[\w.-]+\.ya?ml$|^\.github\/ci-graph\.json$/;
const treeFrag = `... on Tree { entries { name path type object { ... on Blob { oid text isBinary } } } }`;

type Entry = { name: string; path: string; type: string; object?: { oid: string; text: string | null; isBinary: boolean } };
const files = (branch: string, t: { entries: Entry[] } | null): CiFile[] =>
  (t?.entries ?? []).filter((e) => e.type === "blob" && /\.ya?ml$/.test(e.name) && e.object?.text != null).map((e) => ({ branch, path: e.path, text: e.object!.text!, oid: e.object!.oid }));

/** Minimal server re-validation: YAML parses, `needs` refs exist and are acyclic. */
function serverValidate(path: string, text: string): string | null {
  if (path.endsWith(".json")) {
    try {
      JSON.parse(text);
      return null;
    } catch {
      return `${path}: invalid JSON`;
    }
  }
  const doc = parseDocument(text);
  if (doc.errors.length) return `${path}: ${doc.errors[0]!.message.split("\n")[0]}`;
  const jobs = (doc.toJSON() as any)?.jobs;
  if (!jobs || typeof jobs !== "object") return `${path}: no jobs`;
  const deps = new Map<string, string[]>(Object.entries<any>(jobs).map(([id, j]) => [id, j?.needs == null ? [] : ([] as string[]).concat(j.needs).map(String)]));
  for (const [id, ns] of deps) for (const n of ns) if (!deps.has(n)) return `${path}: job ${id} needs unknown ${n}`;
  const seen = new Map<string, number>();
  const dfs = (id: string): boolean => {
    if (seen.get(id) === 2) return false;
    if (seen.get(id) === 1) return true;
    seen.set(id, 1);
    if ((deps.get(id) ?? []).some(dfs)) return true;
    seen.set(id, 2);
    return false;
  };
  for (const id of deps.keys()) if (dfs(id)) return `${path}: needs cycle at ${id}`;
  return null;
}

const b64 = (s: string) => {
  const b = new TextEncoder().encode(s);
  let out = "";
  for (let i = 0; i < b.length; i += 0x8000) out += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(out);
};

async function commit(c: any, o: string, r: string, branch: string, head: string, body: PublishBody) {
  const [headline, ...rest] = body.message.split("\n");
  const res = await graphql<any>(
    c,
    `mutation($i:CreateCommitOnBranchInput!){createCommitOnBranch(input:$i){commit{oid url}}}`,
    {
      i: {
        branch: { repositoryNameWithOwner: `${o}/${r}`, branchName: branch },
        expectedHeadOid: head,
        message: { headline, body: rest.join("\n").trim() || undefined },
        fileChanges: {
          additions: body.files.filter((f) => f.content !== null).map((f) => ({ path: f.path, contents: b64(f.content!) })),
          deletions: body.files.filter((f) => f.content === null).map((f) => ({ path: f.path })),
        },
      },
    },
  );
  return res.createCommitOnBranch.commit as { oid: string; url: string };
}

export const ci = new Hono<HonoEnv>()
  .get("/ci-tree", async (c) => {
    const { o, r } = c.req.param() as { o: string; r: string };
    const d = await graphql<any>(
      c,
      `query($o:String!,$r:String!){repository(owner:$o,name:$r){
        defaultBranchRef{name target{oid} }
        ciRef: ref(qualifiedName:"refs/heads/${CI}"){target{oid}}
        ci: object(expression:"${CI}:.github/workflows"){${treeFrag}}
        layout: object(expression:"${CI}:.github/ci-graph.json"){... on Blob{text}}
        release: object(expression:"release:.github/workflows"){${treeFrag}}
        def: object(expression:"HEAD:.github/workflows"){${treeFrag}}
      }}`,
      { o, r },
    );
    const repo = d.repository;
    const def = repo.defaultBranchRef?.name ?? "master";
    const out: CiTree = {
      baseHead: repo.ciRef?.target?.oid ?? null,
      defaultBranch: def,
      layout: repo.layout?.text ?? null,
      files: [...files(CI, repo.ci), ...files(def, repo.def), ...(def === "release" ? [] : files("release", repo.release))],
    };
    return c.json(out);
  })
  .post("/publish", writeLimit, async (c) => {
    const { o, r } = c.req.param() as { o: string; r: string };
    const p = PublishBody.safeParse(await c.req.json().catch(() => null));
    if (!p.success) return c.json({ error: "bad request", issues: p.error.issues }, 400);
    const body = p.data;
    for (const f of body.files) {
      if (!PATH_OK.test(f.path)) return c.json({ error: "path not allowed", message: `${f.path}: only .github/workflows/*.yml and .github/ci-graph.json in ${CI}` }, 400);
      const err = f.content === null ? null : serverValidate(f.path, f.content);
      if (err) return c.json({ error: "invalid", message: err }, 422);
    }
    const login = c.get("session").login;
    try {
      if (body.mode === "commit") {
        const res = await commit(c, o, r, CI, body.baseHead, body);
        return c.json<PublishResult>({ mode: "commit", oid: res.oid, url: res.url });
      }
      const branch = `ci-edit/${login}-${new Date().toISOString().replace(/[-:]/g, "").replace(/\..+/, "")}`;
      await gh(c, `/repos/${o}/${r}/git/refs`, { method: "POST", body: JSON.stringify({ ref: `refs/heads/${branch}`, sha: body.baseHead }) });
      await commit(c, o, r, branch, body.baseHead, body);
      const [title, ...rest] = body.message.split("\n");
      const pr = await gh<any>(c, `/repos/${o}/${r}/pulls`, { method: "POST", body: JSON.stringify({ title, body: rest.join("\n").trim() || "Edited in githubkins.", head: branch, base: CI }) });
      return c.json<PublishResult>({ mode: "pr", url: pr.html_url, number: pr.number, branch });
    } catch (e) {
      if (!(e instanceof GhError)) throw e;
      const m = e.message.toLowerCase();
      if (m.includes("expected") && (m.includes("head") || m.includes("oid"))) {
        const ref = await gh<any>(c, `/repos/${o}/${r}/git/ref/heads/${CI}`).catch(() => null);
        return c.json({ error: "stale", message: `${CI} has moved since you loaded it.`, head: ref?.object?.sha ?? null }, 409);
      }
      if (m.includes("protected") || m.includes("rule") || m.includes("violat") || (e.status === 403 && body.mode === "commit")) return c.json({ error: "protected", message: e.message }, 409);
      throw e;
    }
  });
