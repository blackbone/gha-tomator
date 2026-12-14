import { useEffect, useMemo, useState } from "react";
import { Link, useBlocker } from "react-router";
import type { CiTree, PublishBody, PublishResult } from "@shared/schemas";
import { api, ApiError } from "@/api/client";
import { ErrorText } from "@/components/ErrorText";
import { Alert, Button, Section } from "@/components/ui";
import { useMe } from "@/features/auth/auth";
import { cn, short } from "@/lib/utils";
import { validateWorkflow, validateWorkflowFull, type Issue, type IssueKind } from "@shared/yaml/validate";
import { Diff } from "./Diff";
import { CI, CI as CI_BRANCH, fileKey, LAYOUT_PATH } from "./model";
import { compareUrl, defaultMessage, outcomeOf, publishBody, rebaseAll, type Outcome } from "./publish-lib";
import { useEditor, type ChangedFile, type EditorStore } from "./store";

const CHECKS: [IssueKind, string][] = [
  ["parse", "YAML parses"],
  ["schema", "Workflow schema"],
  ["cycle", "needs has no cycles"],
  ["ref", "needs reference existing jobs"],
];

/** Issues of the changed workflows (null while validating); the schema parser is loaded on demand, the cheap checks stand in if it fails to load. */
function useValidation(changed: ChangedFile[]): Issue[] | null {
  const [state, setState] = useState<{ of: ChangedFile[]; issues: Issue[] } | null>(null);
  useEffect(() => {
    let live = true;
    const wfs = changed.filter((f): f is ChangedFile & { after: string } => f.path !== LAYOUT_PATH && f.after !== null);
    void Promise.all(wfs.map((f) => validateWorkflowFull(f.path, f.after).catch(() => validateWorkflow(f.path, f.after)))).then((r) => live && setState({ of: changed, issues: r.flat() }));
    return () => void (live = false);
  }, [changed]);
  return state?.of === changed ? state.issues : null;
}

type Busy = "write" | "rebase" | "reload";

/** Publish screen (`/:o/:r/editor/publish`): one section per branch with changes (spec §6.3 item 8), each written on its own. */
export function Publish({ store, owner, repo, base, canWrite }: { store: EditorStore; owner: string; repo: string; base: string; canWrite: boolean }) {
  const changed = useEditor(store, () => store.changedFiles());
  // sections stay while the screen is open, also after their branch was written
  const [branches, setBranches] = useState(() => [...new Set(changed.map((f) => f.branch))].sort((a, b) => Number(b === CI) - Number(a === CI) || a.localeCompare(b)));
  const now = new Set(changed.map((f) => f.branch));
  if (changed.some((f) => !branches.includes(f.branch))) setBranches([...branches, ...[...now].filter((b) => !branches.includes(b))]);
  const [busy, setBusy] = useState<{ branch: string; kind: Busy } | null>(null);
  // stay here while Write/Rebase/Reload runs (links and browser back): their result replaces the store texts, edits made on the graph meanwhile would be lost
  const blocker = useBlocker(!!busy);
  useEffect(() => {
    if (blocker.state === "blocked") blocker.reset();
  }, [blocker]);
  return (
    <main className="flex-1 flex flex-col min-h-0">
      <div className="flex flex-wrap items-center gap-3 px-4 py-2 border-b border-border-soft">
        {/* leaving while Write or Rebase runs would let their result overwrite edits made on the graph */}
        <Link to="." aria-disabled={!!busy || undefined} tabIndex={busy ? -1 : undefined} className={cn("text-[13px]", busy && "pointer-events-none opacity-50")}>
          ← Back to graph
        </Link>
        <h1 className="text-[15px] font-semibold m-0">Publish</h1>
        <span className="text-[12px] text-fg-muted">{branches.length ? `${branches.join(", ")}: each branch is written separately` : "no changes"}</span>
      </div>
      {branches.length ? (
        branches.map((b) => (
          <BranchPublish key={b} branch={b} store={store} owner={owner} repo={repo} base={base} canWrite={canWrite} busy={busy?.branch === b ? busy.kind : null} locked={!!busy && busy.branch !== b} setBusy={(k) => setBusy(k && { branch: b, kind: k })} />
        ))
      ) : (
        <p className="p-4 text-[13px] text-fg-muted m-0">No changes to publish.</p>
      )}
    </main>
  );
}

const EMPTY: ChangedFile[] = [];

function BranchPublish({ branch, store, owner, repo, base, canWrite, busy, locked, setBusy }: { branch: string; store: EditorStore; owner: string; repo: string; base: string; canWrite: boolean; busy: Busy | null; locked: boolean; setBusy: (b: Busy | null) => void }) {
  const CI = branch; // the copy below speaks of the section's branch
  const baseHead = useEditor(store, (s) => (branch === CI_BRANCH ? s.tree!.baseHead! : s.tree!.heads?.[branch]) ?? "");
  const restored = useEditor(store, (s) => s.restoredFromOlderBase && store.olderBranches().includes(branch));
  const all = useEditor(store, () => store.changedFiles());
  const changed = useMemo(() => {
    const out = all.filter((f) => f.branch === branch);
    return out.length ? out : EMPTY;
  }, [all, branch]);
  const login = useMe().data?.login;
  const issues = useValidation(changed);
  const [mode, setMode] = useState<PublishBody["mode"]>("commit");
  const [message, setMessage] = useState(() => (changed.length ? defaultMessage(changed) : ""));
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const allConflicts = useEditor(store, (s) => s.conflicts);
  const unresolved = useMemo(() => allConflicts.filter((c) => (c.branch ?? CI_BRANCH) === branch), [allConflicts, branch]);
  const [error, setError] = useState<unknown>(null);
  const only = new Set([branch]);

  const fetchTree = () => api<CiTree>(`${base}/ci-tree`);
  const fileAt = (path: string, ref: string) =>
    api<{ text: string }>(`${base}/file?${new URLSearchParams({ path, ref })}`).then((f) => f.text, (e) => (e instanceof ApiError && e.status === 404 ? null : Promise.reject(e)));

  async function run(kind: Busy, fn: () => Promise<void>) {
    setBusy(kind);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(null);
    }
  }

  const write = () =>
    run("write", async () => {
      setOutcome(null);
      const o = await api<PublishResult>(`${base}/publish`, { method: "POST", body: publishBody(changed, baseHead, mode, message, branch) }).then(
        (result) => outcomeOf({ result }),
        (error) => outcomeOf({ error }),
      );
      setOutcome(o.kind === "unknown" ? { ...o, mode } : o);
      if (o.kind !== "done") return;
      // drop the written edits first: a failed reload must not leave them to be published twice; other branches keep theirs
      store.rebase(store.getState().tree!, {}, [], [], only);
      store.rebase(await fetchTree(), {}, [], [], only);
    });

  const rebaseEdits = () =>
    run("rebase", async () => {
      const fresh = await fetchTree();
      const head = branch === CI_BRANCH ? fresh.baseHead : fresh.heads?.[branch];
      if (!head) throw new Error(`Branch ${CI} no longer exists.`);
      const from = store.editBase(branch);
      const older = from && from !== baseHead ? from : null;
      // an open conflict re-applies the edit from the text it was made on; restored edits were made on an older ci: from the files as they were there
      const files = await Promise.all(
        changed.map(async (f) => {
          const c = unresolved.find((c) => c.path === f.path);
          return c ? { ...f, before: c.base } : older && f.path !== LAYOUT_PATH ? { ...f, before: await fileAt(f.path, older) } : f;
        }),
      );
      const r = rebaseAll(files, fresh);
      store.rebase(r.tree, r.texts, r.conflicts, changed.filter((f) => f.after === null).map((f) => fileKey(f)), only);
      setOutcome(null);
    });

  // after a lost commit response: ci moved → treat as stale (our commit or someone else's); unmoved → nothing was written, Write can be retried.
  // Not offered for a PR: it never moves ci, so ci tells nothing about it (the banner links open pull requests instead).
  const reload = () =>
    run("reload", async () => {
      const fresh = await fetchTree();
      const head = (branch === CI_BRANCH ? fresh.baseHead : fresh.heads?.[branch]) ?? null;
      setOutcome(head !== baseHead ? { kind: "stale", head } : null);
    });

  const errors = issues?.length ?? 0;
  const stale = outcome?.kind === "stale";
  const blocked = !canWrite
    ? `Push permission on ${owner}/${repo} required`
    : outcome?.kind === "done"
      ? "Written"
      : !changed.length
      ? "No changes"
      : restored || stale
        ? "Rebase the edits first"
        : unresolved.length
          ? "Resolve the rebase conflicts first"
        : issues === null
          ? "Validating…"
          : errors
            ? "Fix the validation errors first"
            : !message.trim()
              ? "Commit message required"
              : null;
  const rebaseButton = (head: string | null) => (
    <Button size="sm" disabled={!!busy} onClick={rebaseEdits}>
      {busy === "rebase" ? "Rebasing…" : `Rebase edits onto ${head ? short(head, 7) : "the new HEAD"}`}
    </Button>
  );
  const link = (href: string, text: string) => <a href={href} target="_blank" rel="noreferrer">{text}</a>;

  return (
    <section aria-label={`Publish to ${CI}`} className="border-b border-border-soft">
      <div className="flex flex-wrap items-center gap-3 px-4 pt-3">
        <h2 className="text-[14px] font-semibold m-0">{`Publish to ${CI}`}</h2>
        <span className="mono text-[12px] text-fg-muted">
          {changed.map((f) => f.path).join(" · ") || "no changes"} · base <span title={baseHead}>{short(baseHead, 7)}</span>
        </span>
      </div>

      <div className="px-4 pt-3 flex flex-col gap-2 empty:hidden">
        {restored && !stale && (
          <Alert kind="warn">
            <div className="flex flex-wrap items-center gap-2">
              <span>
                These edits were restored from {CI} {short(store.editBase(branch), 7)}; {CI} is now at {short(baseHead, 7)}. Rebase them before writing.
              </span>
              {store.editBase(branch) && link(compareUrl(owner, repo, store.editBase(branch)!, baseHead), "New commits ↗")}
              {rebaseButton(baseHead)}
            </div>
          </Alert>
        )}
        {outcome?.kind === "stale" && (
          <Alert kind="warn">
            <div className="flex flex-wrap items-center gap-2">
              <span>
                Branch {CI} moved: {short(baseHead, 7)} → {outcome.head ? short(outcome.head, 7) : "?"}. Write rejected, edits kept.
              </span>
              {outcome.head && link(compareUrl(owner, repo, baseHead, outcome.head), "New commits ↗")}
              {rebaseButton(outcome.head)}
            </div>
          </Alert>
        )}
        {outcome?.kind === "protected" && (
          <Alert>
            <div className="flex flex-wrap items-center gap-2">
              <span>Direct push to {CI} refused: {outcome.message}</span>
              <Button size="sm" onClick={() => (setMode("pr"), setOutcome(null))}>Open a pull request instead</Button>
            </div>
          </Alert>
        )}
        {outcome?.kind === "unknown" && (
          <Alert kind="warn">
            <div className="flex flex-wrap items-center gap-2">
              <span>
                Network error: unknown whether the write went through. Edits kept;{" "}
                {outcome.mode === "pr" ? `a pull request doesn't move ${CI}, so check open pull requests before retrying.` : `reload ${CI} to check before retrying.`}
              </span>
              {outcome.mode === "pr" ? (
                link(`https://github.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls`, "Open pull requests ↗")
              ) : (
                <Button size="sm" disabled={!!busy} onClick={reload}>{busy === "reload" ? "Reloading…" : `Reload ${CI}`}</Button>
              )}
            </div>
          </Alert>
        )}
        {outcome?.kind === "error" && <Alert>{outcome.text} Edits kept; you can retry.</Alert>}
        {outcome?.kind === "done" && (
          <Alert kind="info">
            {outcome.result.mode === "commit"
              ? <>Committed {link(outcome.result.url, short(outcome.result.oid, 7))} to {CI}.</>
              : <>Opened {link(outcome.result.url, `pull request #${outcome.result.number}`)} from <span className="mono">{outcome.result.branch}</span> to {CI}.</>}
          </Alert>
        )}
        {!!error && <Alert><ErrorText error={error} /></Alert>}
        {unresolved.length > 0 && (
          <Alert kind="warn">
            Rebased with conflicts: your text was kept in these files and would overwrite the new {CI} changes in them. Fix them in the YAML tab, or keep your text.
            <ul className="m-0 mt-1 pl-5 mono text-[12px]">
              {unresolved.map((c) => (
                <li key={c.path}>{c.path}: {c.conflict === "deleted" ? `deleted in ${CI}, will be created again` : `${CI} changed the same lines`}</li>
              ))}
            </ul>
            <Button size="sm" className="mt-2" onClick={store.keepConflicts}>Keep my text</Button>
          </Alert>
        )}
      </div>

      <div className="flex-1 grid grid-cols-1 lg:grid-cols-[1fr_340px] gap-4 p-4 items-start">
        <div className="flex flex-col gap-3 min-w-0">
          {changed.length ? changed.map((f) => <Diff key={f.path} path={f.path} before={f.before} after={f.after} />) : <p className="text-[13px] text-fg-muted m-0">No changes left in {CI}.</p>}
        </div>
        <div className="flex flex-col gap-4">
          <Section title="Validation">
            <ul aria-label="Validation" className="m-0 p-3 list-none flex flex-col gap-1.5 text-[13px]">
              {CHECKS.map(([kind, label]) => {
                const bad = issues?.filter((i) => i.kind === kind) ?? [];
                return (
                  <li key={kind}>
                    <span className={cn("inline-block w-4", issues === null ? "text-fg-subtle" : bad.length ? "text-bad" : "text-ok")} aria-hidden>
                      {issues === null ? "…" : bad.length ? "✗" : "✓"}
                    </span>
                    {label}
                    {issues !== null && <span className="sr-only">{bad.length ? ": failed" : ": passed"}</span>}
                    {bad.map((i, k) => (
                      <div key={k} className="pl-4 mono text-[12px] text-bad">
                        {i.path}{i.line ? `:${i.line}` : ""}: {i.message}
                      </div>
                    ))}
                  </li>
                );
              })}
            </ul>
          </Section>
          <Section title="Where to write">
            <div className="p-3 flex flex-col gap-3 text-[13px]">
              <fieldset className="border-0 p-0 m-0 flex flex-col gap-2">
                <legend className="sr-only">Where to write</legend>
                <label className="flex items-start gap-2">
                  <input type="radio" name={`mode-${branch}`} checked={mode === "commit"} onChange={() => setMode("commit")} />
                  <span>Commit to {CI} <span className="block text-[12px] text-fg-muted">atomic, if HEAD = <span className="mono">{short(baseHead, 7)}</span></span></span>
                </label>
                <label className="flex items-start gap-2">
                  <input type="radio" name={`mode-${branch}`} checked={mode === "pr"} onChange={() => setMode("pr")} />
                  <span>Pull request to {CI} <span className="block text-[12px] text-fg-muted">branch <span className="mono">ci-edit/{login ?? "you"}-…</span></span></span>
                </label>
              </fieldset>
              <label className="flex flex-col gap-1 text-xs text-fg-muted">
                Commit message
                <textarea
                  rows={4}
                  maxLength={5000}
                  className="bg-bg border border-border text-fg rounded-md px-2.5 py-1.5 text-[13px] mono outline-none focus:border-accent resize-y"
                  value={message}
                  onChange={(e) => setMessage(e.target.value)}
                />
              </label>
              <div className="flex items-center gap-2">
                <Button variant="primary" disabled={!!blocked || !!busy || locked} title={blocked ?? undefined} onClick={write}>
                  {busy === "write" ? "Writing…" : "Write"}
                </Button>
                {login && <span className="text-[12px] text-fg-muted">as {login}</span>}
                {blocked && <span className="text-[12px] text-fg-subtle">{blocked}</span>}
              </div>
            </div>
          </Section>
        </div>
      </div>
    </section>
  );
}
