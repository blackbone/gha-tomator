import type { GhError } from "./gh";
import type { CiTree, PublishBody } from "../shared/schemas";
import { validateWorkflowFull } from "../shared/yaml/validate";

export const CI = "ci";
const PATH_OK = /^\.github\/workflows\/[\w.-]+\.ya?ml$|^\.github\/ci-graph\.json$/;

/** Allowlist + no duplicate paths. Returns the first problem or null. */
export function validatePaths(paths: string[]): string | null {
  const seen = new Set<string>();
  for (const p of paths) {
    if (!PATH_OK.test(p)) return `${p}: only .github/workflows/*.yml and .github/ci-graph.json in ${CI}`;
    if (seen.has(p)) return `${p}: duplicate path`;
    seen.add(p);
  }
  return null;
}

/** Server re-validation before a write (spec §7.1): JSON parses; workflows pass the Actions schema, `needs` refs exist and are acyclic. */
export async function serverValidate(path: string, text: string): Promise<string | null> {
  if (path.endsWith(".json")) {
    try {
      JSON.parse(text);
      return null;
    } catch {
      return `${path}: invalid JSON`;
    }
  }
  const i = (await validateWorkflowFull(path, text))[0];
  return i ? `${path}${i.line ? `:${i.line}` : ""}: ${i.message}` : null;
}

/** `ci-edit/<login>-<YYYYMMDDTHHMMSS>` (UTC). */
export const prBranchName = (login: string, date: Date) => `ci-edit/${login}-${date.toISOString().replace(/[-:]/g, "").replace(/\..+/, "")}`;
/** Matches exactly the names `prBranchName` gives `login` (plus the `-2` collision suffix); GitHub logins are [A-Za-z0-9-], no regex escaping needed. */
export const prBranchRe = (login: string) => new RegExp(`^ci-edit/${login}-\\d{8}T\\d{6}(-2)?$`);

/** Git blob id of UTF-8 text: hash("blob <byte length>\0" + bytes); SHA-1 or SHA-256 for SHA-256 repositories. */
export async function blobSha(text: string, alg: "SHA-1" | "SHA-256" = "SHA-1") {
  const b = new TextEncoder().encode(text);
  const h = new TextEncoder().encode(`blob ${b.length}\0`);
  const buf = new Uint8Array(h.length + b.length);
  buf.set(h);
  buf.set(b, h.length);
  return [...new Uint8Array(await crypto.subtle.digest(alg, buf))].map((x) => x.toString(16).padStart(2, "0")).join("");
}

/** A REST commit (`GET /repos/:o/:r/commits/:sha`), only the fields `isSamePublish` reads. */
export type RestCommit = { parents: { sha: string }[]; files?: { filename: string; status: string; sha: string | null }[] };

/** Hash algorithm of a Git object id by its length; anything else (unknown format) never matches. */
const oidAlg = (oid: string | null) => (!oid || !/^[0-9a-f]+$/.test(oid) ? undefined : oid.length === 40 ? "SHA-1" : oid.length === 64 ? "SHA-256" : undefined);

/** True when `commit` is exactly `files` applied on `baseHead`, i.e. the publish already went through (retry after a lost response). */
export async function isSamePublish(commit: RestCommit, baseHead: string, files: PublishBody["files"]): Promise<boolean> {
  if (commit.parents.length !== 1 || commit.parents[0]!.sha !== baseHead || commit.files?.length !== files.length) return false;
  const byPath = new Map(commit.files.map((f) => [f.filename, f]));
  const same = await Promise.all(
    files.map(async (f) => {
      const g = byPath.get(f.path);
      if (!g) return false;
      if (f.content === null) return g.status === "removed";
      const alg = oidAlg(g.sha);
      return g.status !== "removed" && !!alg && g.sha === (await blobSha(f.content, alg));
    }),
  );
  return same.every(Boolean);
}

export type PublishError = "stale" | "protected" | "forbidden" | "other";

/**
 * Error messages GitHub documents/returns for `createCommitOnBranch` and the REST write endpoints:
 * https://docs.github.com/en/graphql/reference/mutations#createcommitonbranch ("expectedHeadOid … if it doesn't match, the mutation fails"),
 * https://docs.github.com/en/rest/git/refs#create-a-reference (422), https://docs.github.com/en/rest/pulls/pulls#create-a-pull-request (403/422),
 * https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/about-rulesets.
 */
const STALE = /expected branch to point to|expectedheadoid|is at .* but expected/i;
const PROTECTED = /protected branch|protected ref|repository rule violations?|rule violations? found|changes must be made through a pull request|required status check/i;
const FORBIDDEN = /resource not accessible|without `?workflows`? permission|must have (admin|push|write)|permission to push|write access/i;

export function classifyPublishError(e: GhError): PublishError {
  const errs = (e.body as { errors?: { type?: string; message?: string }[] } | null)?.errors ?? [];
  const text = [e.message, ...errs.map((x) => x.message ?? "")].join("\n");
  const types = errs.map((x) => x.type);
  if (types.includes("STALE_DATA") || STALE.test(text)) return "stale";
  if (PROTECTED.test(text)) return "protected";
  if (e.status === 403 || types.includes("FORBIDDEN") || FORBIDDEN.test(text)) return "forbidden";
  return "other";
}

/** UTF-8 safe base64 (btoa alone only takes Latin-1). */
export const b64 = (s: string) => {
  const b = new TextEncoder().encode(s);
  let out = "";
  for (let i = 0; i < b.length; i += 0x8000) out += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(out);
};

const MAX_BLOB = 1_000_000;
type GqlBlob = { oid: string; text: string | null; isBinary: boolean; isTruncated: boolean; byteSize: number };
type Tree = { entries: { name: string; path: string; type: string; object?: GqlBlob | null }[] } | null;
/** Shape of the `/ci-tree` GraphQL `repository` result. */
export type CiTreeRepo = { defaultBranchRef: { name: string } | null; ciRef: { target: { oid: string } } | null; ci: Tree; layout: GqlBlob | null; release: Tree; def: Tree };

const usable = (b: GqlBlob) => !b.isBinary && !b.isTruncated && b.byteSize <= MAX_BLOB && b.text != null;

/** CiTree from the GraphQL result; binary, truncated or >1 MB blobs go to `skipped` as `branch:path`. */
export function buildCiTree(repo: CiTreeRepo): CiTree {
  const def = repo.defaultBranchRef?.name ?? "master";
  const out: CiTree = { baseHead: repo.ciRef?.target.oid ?? null, defaultBranch: def, layout: null, files: [], skipped: [] };
  const collect = (branch: string, t: Tree) => {
    for (const e of t?.entries ?? []) {
      if (e.type !== "blob" || !/\.ya?ml$/.test(e.name) || !e.object) continue;
      if (usable(e.object)) out.files.push({ branch, path: e.path, text: e.object.text!, oid: e.object.oid });
      else out.skipped.push(`${branch}:${e.path}`);
    }
  };
  if (repo.layout) {
    if (usable(repo.layout)) out.layout = repo.layout.text;
    else out.skipped.push(`${CI}:.github/ci-graph.json`);
  }
  collect(CI, repo.ci);
  // The default branch may itself be `ci` or `release`: list each branch once.
  if (def !== CI) collect(def, repo.def);
  if (def !== "release") collect("release", repo.release);
  return out;
}
