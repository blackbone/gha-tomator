import type { CiFile } from "@shared/schemas";
import { CI, fileKey, fileName } from "./model";

const head = "px-3 pt-3 pb-1 text-[11px] uppercase tracking-wide text-fg-subtle";
const item = "w-full text-left px-3 py-1 mono text-[12px] truncate cursor-pointer hover:bg-panel flex items-center gap-1.5";

/** Files of the tree: editable `ci` workflows first, then the read-only entry points. Click = go to file. */
export function FileList({ files, changed, onGo }: { files: CiFile[]; changed: Set<string>; onGo: (fk: string) => void }) {
  const ci = files.filter((f) => f.branch === CI).sort((a, b) => a.path.localeCompare(b.path));
  const entry = files.filter((f) => f.branch !== CI).sort((a, b) => a.branch.localeCompare(b.branch) || a.path.localeCompare(b.path));
  return (
    <nav aria-label="Workflow files" className="flex flex-col pb-3">
      <div className={head}>{CI} · .github/workflows</div>
      {ci.map((f) => {
        const fk = fileKey(f);
        return (
          <button key={fk} className={item} title={f.path} onClick={() => onGo(fk)}>
            <span className="truncate">{fileName(f.path)}</span>
            {changed.has(fk) && (
              <>
                <span className="text-warn" aria-hidden>●</span>
                <span className="sr-only">modified</span>
              </>
            )}
          </button>
        );
      })}
      {!ci.length && <div className="px-3 py-1 text-[12px] text-fg-muted">no workflows</div>}
      <div className={head}>entry points · read-only</div>
      {entry.map((f) => (
        <button key={fileKey(f)} className={`${item} text-fg-muted`} title={`${f.branch}:${f.path}`} onClick={() => onGo(fileKey(f))}>
          {f.branch}: {fileName(f.path)}
        </button>
      ))}
    </nav>
  );
}
