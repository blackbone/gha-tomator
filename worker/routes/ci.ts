import { Hono } from "hono";
import type { HonoEnv } from "../env";
import { gh, GhError, graphql } from "../gh";
import { writeLimit } from "../guard";
import { b64, CI, classifyPublishError, prBranchName, serverValidate, validatePaths } from "../publish";
import { PublishBody, type CiTree, type PublishResult } from "../../shared/schemas";

const MAX_BLOB = 1_000_000;
const treeFrag = `... on Tree { entries { name path type object { ... on Blob { oid text isBinary isTruncated byteSize } } } }`;

type Entry = { name: string; path: string; type: string; object?: { oid: string; text: string | null; isBinary: boolean; isTruncated: boolean; byteSize: number } };
/** Workflow files of one branch; binary, truncated or >1 MB blobs go to `skipped` as `branch:path`. */
function collect(branch: string, t: { entries: Entry[] } | null, out: CiTree) {
  for (const e of t?.entries ?? []) {
    if (e.type !== "blob" || !/\.ya?ml$/.test(e.name) || !e.object) continue;
    const b = e.object;
    if (b.isBinary || b.isTruncated || b.byteSize > MAX_BLOB || b.text == null) out.skipped.push(`${branch}:${e.path}`);
    else out.files.push({ branch, path: e.path, text: b.text, oid: b.oid });
  }
}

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
        layout: object(expression:"${CI}:.github/ci-graph.json"){... on Blob{text isTruncated}}
        release: object(expression:"release:.github/workflows"){${treeFrag}}
        def: object(expression:"HEAD:.github/workflows"){${treeFrag}}
      }}`,
      { o, r },
    );
    const repo = d.repository;
    const def = repo.defaultBranchRef?.name ?? "master";
    const layoutOk = repo.layout && !repo.layout.isTruncated;
    const out: CiTree = { baseHead: repo.ciRef?.target?.oid ?? null, defaultBranch: def, layout: layoutOk ? repo.layout.text : null, files: [], skipped: repo.layout && !layoutOk ? [`${CI}:.github/ci-graph.json`] : [] };
    collect(CI, repo.ci, out);
    // The default branch may itself be `ci` or `release`: list each branch once.
    if (def !== CI) collect(def, repo.def, out);
    if (def !== "release") collect("release", repo.release, out);
    return c.json(out);
  })
  .post("/publish", writeLimit, async (c) => {
    const { o, r } = c.req.param() as { o: string; r: string };
    const p = PublishBody.safeParse(await c.req.json().catch(() => null));
    if (!p.success) return c.json({ error: "bad request", issues: p.error.issues }, 400);
    const body = p.data;
    const bad = validatePaths(body.files.map((f) => f.path));
    if (bad) return c.json({ error: "path not allowed", message: bad }, 400);
    for (const f of body.files) {
      const err = f.content === null ? null : serverValidate(f.path, f.content);
      if (err) return c.json({ error: "invalid", message: err }, 422);
    }
    const login = c.get("session").login;
    try {
      if (body.mode === "commit") {
        const res = await commit(c, o, r, CI, body.baseHead, body);
        return c.json<PublishResult>({ mode: "commit", oid: res.oid, url: res.url });
      }
      const createRef = (branch: string) => gh(c, `/repos/${o}/${r}/git/refs`, { method: "POST", body: JSON.stringify({ ref: `refs/heads/${branch}`, sha: body.baseHead }) }).then(() => branch);
      const name = prBranchName(login, new Date());
      // 422 "Reference already exists": two publishes in the same second; retry once with a suffix.
      const branch = await createRef(name).catch((e) => (e instanceof GhError && e.status === 422 && /already exists/i.test(e.message) ? createRef(`${name}-2`) : Promise.reject(e)));
      try {
        await commit(c, o, r, branch, body.baseHead, body);
      } catch (e) {
        await gh(c, `/repos/${o}/${r}/git/refs/heads/${branch}`, { method: "DELETE" }).catch(() => {}); // best effort: don't leave an empty ci-edit branch
        throw e;
      }
      const [title, ...rest] = body.message.split("\n");
      const pr = await gh<any>(c, `/repos/${o}/${r}/pulls`, { method: "POST", body: JSON.stringify({ title, body: rest.join("\n").trim() || "Edited in githubkins.", head: branch, base: CI }) });
      return c.json<PublishResult>({ mode: "pr", url: pr.html_url, number: pr.number, branch });
    } catch (e) {
      if (!(e instanceof GhError)) throw e;
      const kind = classifyPublishError(e);
      if (kind === "stale") {
        const ref = await gh<any>(c, `/repos/${o}/${r}/git/ref/heads/${CI}`).catch(() => null);
        return c.json({ error: "stale", message: `${CI} has moved since you loaded it.`, head: ref?.object?.sha ?? null }, 409);
      }
      if (kind === "protected") return c.json({ error: "protected", message: e.message }, 409);
      // GraphQL reports FORBIDDEN in a 200 body (wrapped as 422 by graphql()); surface it as GitHub's 403 with its reason.
      if (kind === "forbidden" && e.status !== 403) throw new GhError(403, e.body);
      throw e;
    }
  });
