import { Plus } from "lucide-react";
import type { CiFile } from "@shared/schemas";
import { cn } from "@/lib/utils";
import { CI, fileKey, fileName } from "./model";

const head = "px-3 pt-3 pb-1 text-[11px] uppercase tracking-wide text-fg-subtle flex items-center gap-1";
const item = "w-full text-left px-3 py-1 mono text-[12px] truncate cursor-pointer hover:bg-panel flex items-center gap-1.5";
const hint = "px-3 py-1 text-[12px] text-fg-muted leading-snug";

/**
 * Files of the tree by branch (spec §6.4): `ci` reusable workflows first, then each entry branch.
 * Each writable section has "+" (new workflow); changed files get a dot, new ones "new", deleted ones are struck through with "restore".
 */
export function FileList({
  files,
  changed,
  deleted = new Set(),
  isNew = () => false,
  branches = [CI],
  writable = new Set([CI]),
  defaultBranch,
  canWrite = false,
  onGo,
  onAdd,
  onRestore,
}: {
  files: CiFile[];
  changed: Set<string>;
  deleted?: Set<string>;
  isNew?: (fk: string) => boolean;
  branches?: string[];
  writable?: Set<string>;
  defaultBranch?: string;
  canWrite?: boolean;
  onGo: (fk: string) => void;
  onAdd?: (branch: string) => void;
  onRestore?: (fk: string) => void;
}) {
  const all = [...new Set([...branches, ...files.map((f) => f.branch)])].sort((a, b) => Number(b === CI) - Number(a === CI) || Number(b === defaultBranch) - Number(a === defaultBranch) || a.localeCompare(b));
  return (
    <nav aria-label="Workflow files" className="flex flex-col pb-3">
      {all.map((b) => {
        const list = files.filter((f) => f.branch === b).sort((x, y) => x.path.localeCompare(y.path));
        const rw = writable.has(b);
        return (
          <div key={b} className="flex flex-col">
            <div className={head}>
              <span className="truncate">{b === CI ? `${CI} · .github/workflows` : `${b} · entry points${rw ? "" : " · read-only"}`}</span>
              {rw && canWrite && onAdd && (
                <button type="button" aria-label={`New workflow in ${b}`} title={`New workflow in ${b}`} className="ml-auto rounded p-0.5 hover:bg-muted hover:text-fg cursor-pointer" onClick={() => onAdd(b)}>
                  <Plus size={12} aria-hidden />
                </button>
              )}
            </div>
            {list.map((f) => {
              const fk = fileKey(f);
              const gone = deleted.has(fk);
              return (
                <div key={fk} className="flex items-center">
                  <button className={cn(item, b !== CI && "text-fg-muted", gone && "line-through opacity-60")} title={`${f.branch}:${f.path}`} onClick={() => onGo(fk)}>
                    <span className="truncate">{fileName(f.path)}</span>
                    {isNew(fk) && <span className="text-ok text-[10px] no-underline">new</span>}
                    {changed.has(fk) && !isNew(fk) && !gone && (
                      <>
                        <span className="text-warn" aria-hidden>●</span>
                        <span className="sr-only">modified</span>
                      </>
                    )}
                    {gone && <span className="sr-only">deleted</span>}
                  </button>
                  {gone && onRestore && (
                    <button type="button" className="mr-2 text-[11px] text-accent hover:underline cursor-pointer" onClick={() => onRestore(fk)}>restore</button>
                  )}
                </div>
              );
            })}
            {!list.length &&
              (b === CI ? (
                <div className={hint}>{rw && canWrite ? "No reusable workflows yet. Add one to define jobs that entry points call." : "no workflows"}</div>
              ) : (
                <div className={hint}>No entry points: nothing runs on push or manually.{rw && canWrite && " Add one that calls a ci workflow."}</div>
              ))}
          </div>
        );
      })}
    </nav>
  );
}
