import { Hono } from "hono";
import type { HonoEnv } from "../env";
import { gh, GhError, graphql } from "../gh";
import { writeLimit } from "../guard";
import { b64, buildCiTree, CI, classifyPublishError, isSamePublish, prBranchName, prBranchRe, type RestCommit, serverValidate, validatePaths } from "../publish";
import { PublishBody, type PublishResult } from "../../shared/schemas";

const blobFrag = `... on Blob { oid text isBinary isTruncated byteSize }`;
const treeFrag = `... on Tree { entries { name path type object { ${blobFrag} } } }`;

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

type OpenPr = { number: number; url: string; title: string; headRefName: string; headRefOid: string; isCrossRepository: boolean };

export const ci = new Hono<HonoEnv>()
  .get("/ci-tree", async (c) => {
    const { o, r } = c.req.param() as { o: string; r: string };
    const d = await graphql<any>(
      c,
      `query($o:String!,$r:String!){repository(owner:$o,name:$r){
        defaultBranchRef{name}
        ciRef: ref(qualifiedName:"refs/heads/${CI}"){target{oid}}
        ci: object(expression:"${CI}:.github/workflows"){${treeFrag}}
        layout: object(expression:"${CI}:.github/ci-graph.json"){${blobFrag}}
        release: object(expression:"release:.github/workflows"){${treeFrag}}
        def: object(expression:"HEAD:.github/workflows"){${treeFrag}}
      }}`,
      { o, r },
    );
    return c.json(buildCiTree(d.repository));
  })
  .post("/publish", writeLimit, async (c) => {
    const { o, r } = c.req.param() as { o: string; r: string };
    const p = PublishBody.safeParse(await c.req.json().catch(() => null));
    if (!p.success) return c.json({ error: "bad request", issues: p.error.issues }, 400);
    const body = p.data;
    const bad = validatePaths(body.files.map((f) => f.path));
    if (bad) return c.json({ error: "path not allowed", message: bad }, 400);
    // Sequential with early exit: schema parsing is sync CPU work, and a bad file stops the rest.
    for (const f of body.files) {
      const err = f.content === null ? null : await serverValidate(f.path, f.content);
      if (err) return c.json({ error: "invalid", message: err }, 422);
    }
    const login = c.get("session").login;
    const ciHead = () => gh<{ object: { sha: string } }>(c, `/repos/${o}/${r}/git/ref/heads/${CI}`).then((x) => x.object.sha);
    const stale = (head: string | null) => c.json({ error: "stale", message: `${CI} has moved since you loaded it.`, head }, 409);
    try {
      if (body.mode === "commit") {
        const res = await commit(c, o, r, CI, body.baseHead, body);
        return c.json<PublishResult>({ mode: "commit", oid: res.oid, url: res.url });
      }
      // The PR must be based on `ci` (spec 7.1): a baseHead that is not the current ci HEAD is stale.
      const head = await ciHead();
      if (head !== body.baseHead) return stale(head);
      // baseHead doesn't move after a PR, so a retry after a lost response must find the PR it already opened (spec 7.3: safe retries).
      const [title, ...rest] = body.message.split("\n");
      // shortcut: only the newest 100 open PRs to ci are checked, page through them if repos keep more open.
      const d = await graphql<{ repository: { pullRequests: { nodes: OpenPr[] } } }>(
        c,
        `query($o:String!,$r:String!){repository(owner:$o,name:$r){pullRequests(states:OPEN,baseRefName:"${CI}",first:100,orderBy:{field:CREATED_AT,direction:DESC}){nodes{number url title headRefName headRefOid isCrossRepository}}}}`,
        { o, r },
      );
      const re = prBranchRe(login);
      const mine = d.repository.pullRequests.nodes.filter((p) => !p.isCrossRepository && re.test(p.headRefName) && p.title.trim() === title!.trim());
      for (const p of mine) {
        if (await isSamePublish(await gh<RestCommit>(c, `/repos/${o}/${r}/commits/${p.headRefOid}`), body.baseHead, body.files))
          return c.json<PublishResult>({ mode: "pr", url: p.url, number: p.number, branch: p.headRefName });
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
      const pr = await gh<any>(c, `/repos/${o}/${r}/pulls`, { method: "POST", body: JSON.stringify({ title, body: rest.join("\n").trim() || "Edited in gha-tomator.", head: branch, base: CI }) });
      return c.json<PublishResult>({ mode: "pr", url: pr.html_url, number: pr.number, branch });
    } catch (e) {
      if (!(e instanceof GhError)) throw e;
      const kind = classifyPublishError(e);
      if (kind === "stale") return stale(await ciHead().catch(() => null));
      // Only a direct commit to ci is answered with "protected" (the SPA then offers a PR); in PR mode a PR would fail the same way.
      if (kind === "protected" && body.mode === "commit") return c.json({ error: "protected", message: e.message }, 409);
      // GraphQL reports FORBIDDEN in a 200 body (wrapped as 422 by graphql()); surface it as GitHub's 403 with its reason.
      if (kind === "forbidden" && e.status !== 403) throw new GhError(403, e.body);
      throw e;
    }
  });
