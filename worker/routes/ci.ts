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

type Pr = { number: number; url: string };
/** A branch under `ci-edit/<login>-` with its tip commit and its open PR to `ci`, if any. */
type EditRef = {
  name: string;
  target: { oid: string; message?: string; parents?: { nodes: { oid: string }[] }; author?: { user: { databaseId: number | null } | null } | null };
  associatedPullRequests: { nodes: Pr[] };
};
type EditRefs = { repository: { refs: { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: EditRef[] } } };

/** Every branch named like the login's PR branches, all pages: the tip and the open PR come in the same query, so there is no per-branch or per-PR call. */
async function editRefs(c: any, o: string, r: string, login: string) {
  const re = prBranchRe(login);
  const out: EditRef[] = [];
  for (let after: string | null = null; ; ) {
    const d: EditRefs = await graphql<EditRefs>(
      c,
      `query($o:String!,$r:String!,$q:String!,$after:String){repository(owner:$o,name:$r){refs(refPrefix:"refs/heads/",query:$q,first:100,after:$after){pageInfo{hasNextPage endCursor} nodes{name target{oid ... on Commit{message parents(first:2){nodes{oid}} author{user{databaseId}}}} associatedPullRequests(states:OPEN,baseRefName:"${CI}",first:1){nodes{number url}}}}}}`,
      { o, r, q: `ci-edit/${login}-`, after },
    );
    const { nodes, pageInfo } = d.repository.refs;
    out.push(...nodes.filter((n) => re.test(n.name)));
    if (!pageInfo.hasNextPage) return out;
    after = pageInfo.endCursor;
  }
}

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
      // baseHead doesn't move after a PR, so a manual retry resumes the publish it already started instead of repeating it (spec 7.3: safe retries).
      const [title, ...rest] = body.message.split("\n");
      const { uid, login } = c.get("session");
      const refs = await editRefs(c, o, r, login);
      // Done part = a tip commit by this user, on baseHead, with this title and exactly these files (file list from REST: only for tips that got this far).
      let done: string | undefined;
      for (const b of refs) {
        const t = b.target;
        if (t.author?.user?.databaseId !== uid || t.parents?.nodes.length !== 1 || t.parents.nodes[0]!.oid !== body.baseHead || t.message?.split("\n")[0]!.trim() !== title!.trim()) continue;
        if (!(await isSamePublish(await gh<RestCommit>(c, `/repos/${o}/${r}/commits/${t.oid}`), body.baseHead, body.files))) continue;
        const pr = b.associatedPullRequests.nodes[0];
        if (pr) return c.json<PublishResult>({ mode: "pr", url: pr.url, number: pr.number, branch: b.name });
        done ??= b.name; // committed, the PR is missing: only the PR is left to open
      }
      const start = async () => {
        const createRef = (name: string): Promise<string> => gh(c, `/repos/${o}/${r}/git/refs`, { method: "POST", body: JSON.stringify({ ref: `refs/heads/${name}`, sha: body.baseHead }) }).then(() => name);
        const name = prBranchName(login, new Date());
        // A branch of ours still on baseHead is a publish that stopped before its commit: reuse it rather than leave it behind.
        // New name taken, 422 "Reference already exists": two publishes in the same second; retry once with a suffix.
        const reuse = refs.find((b) => b.target.oid === body.baseHead);
        const branch = reuse ? reuse.name : await createRef(name).catch((e) => (e instanceof GhError && e.status === 422 && /already exists/i.test(e.message) ? createRef(`${name}-2`) : Promise.reject(e)));
        // A failed commit may still have landed (timeout), so the branch is never deleted: the next retry finds it above.
        await commit(c, o, r, branch, body.baseHead, body);
        return branch;
      };
      const branch = done ?? (await start());
      const pulls = `/repos/${o}/${r}/pulls`;
      const pr = await gh<{ html_url: string; number: number }>(c, pulls, { method: "POST", body: JSON.stringify({ title, body: rest.join("\n").trim() || "Edited in githubkins.", head: branch, base: CI }) }).catch(async (e) => {
        // 422 "A pull request already exists": a concurrent retry opened it first; answer with that one.
        const open = e instanceof GhError && e.status === 422 ? await gh<{ html_url: string; number: number }[]>(c, `${pulls}?state=open&base=${CI}&head=${o}:${branch}`) : [];
        if (!open[0]) throw e;
        return open[0];
      });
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
