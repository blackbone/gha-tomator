import { useState, type ReactNode } from "react";
import { X } from "lucide-react";
import { Button, Input } from "@/components/ui";
import { cn } from "@/lib/utils";

export const caption = "text-[12px] text-fg-muted";
const area = "bg-bg border border-border text-fg rounded-md px-2.5 py-1.5 text-[12px] mono outline-none focus:border-accent resize-y w-full";

/** Text input that commits on blur/Enter when changed, Escape reverts. Remounts on an outside change of `value`. */
export function Txt({ value, onCommit, multiline, minRows = 2, className, ...p }: { value: string; onCommit: (v: string) => void; multiline?: boolean; minRows?: number; className?: string; placeholder?: string; disabled?: boolean; "aria-label"?: string; list?: string; title?: string }) {
  const commit = (el: HTMLInputElement | HTMLTextAreaElement) => {
    const v = multiline ? el.value : el.value.trim();
    if (v !== value) onCommit(v);
  };
  if (multiline)
    return <textarea key={value} defaultValue={value} rows={Math.min(8, Math.max(minRows, value.split("\n").length))} className={cn(area, className)} onBlur={(e) => commit(e.currentTarget)} {...p} />;
  return (
    <Input
      key={value}
      defaultValue={value}
      className={cn("mono text-[12px] min-w-0", className)}
      onBlur={(e) => commit(e.currentTarget)}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
        else if (e.key === "Escape") {
          e.currentTarget.value = value;
          e.currentTarget.blur();
        }
      }}
      {...p}
    />
  );
}

/** "true"/"false" → boolean, a plain number → number, else the string (GitHub stringifies `with`/`env` anyway). */
export const typed = (v: string): unknown => (v === "true" ? true : v === "false" ? false : /^-?\d+(\.\d+)?$/.test(v) && String(Number(v)) === v ? Number(v) : v);
export const show = (v: unknown) => (v === null || v === undefined ? "" : typeof v === "object" ? JSON.stringify(v) : String(v));

/** Key/value table (`with`, `env`): edit, remove, add. `hints`: known keys (e.g. inputs of the called workflow) with a required flag. */
export function KV({ label, value, onChange, disabled, hints }: { label: string; value: Record<string, unknown> | undefined; onChange: (v: Record<string, unknown>) => void; disabled?: boolean; hints?: { key: string; required: boolean; description?: string }[] }) {
  const v = value ?? {};
  const [key, setKey] = useState("");
  const missing = (hints ?? []).filter((h) => h.required && !(h.key in v));
  const listId = `kv-${label}`;
  const add = () => {
    const k = key.trim();
    if (!k || k in v) return;
    onChange({ ...v, [k]: "" });
    setKey("");
  };
  return (
    <div className="flex flex-col gap-1.5">
      <span className={caption}>{label}</span>
      {Object.entries(v).map(([k, x]) => (
        <div key={k} className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)_auto] gap-1 items-center">
          <span className="mono text-[12px] truncate" title={k}>{k}</span>
          <Txt aria-label={`${label} ${k}`} value={show(x)} disabled={disabled} onCommit={(n) => onChange({ ...v, [k]: typed(n) })} />
          <IconX label={`Remove ${label} ${k}`} disabled={disabled} onClick={() => onChange(Object.fromEntries(Object.entries(v).filter(([kk]) => kk !== k)))} />
        </div>
      ))}
      {!disabled && (
        <div className="flex gap-1">
          <Input aria-label={`New ${label} key`} placeholder="key" list={hints?.length ? listId : undefined} className="mono text-[12px] min-w-0 flex-1" value={key} onChange={(e) => setKey(e.target.value)} onKeyDown={(e) => e.key === "Enter" && add()} />
          <Button size="sm" onClick={add} disabled={!key.trim()}>Add</Button>
          {!!hints?.length && <datalist id={listId}>{hints.map((h) => <option key={h.key} value={h.key}>{h.description}</option>)}</datalist>}
        </div>
      )}
      {missing.length > 0 && <span className="text-[11px] text-warn">missing required: {missing.map((m) => m.key).join(", ")}</span>}
    </div>
  );
}

export function IconX({ label, onClick, disabled }: { label: string; onClick: () => void; disabled?: boolean }) {
  return (
    <button type="button" aria-label={label} title={label} disabled={disabled} onClick={onClick} className="rounded p-0.5 text-fg-muted hover:text-bad hover:bg-muted disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer">
      <X size={12} aria-hidden />
    </button>
  );
}

export function Small({ children, onClick, disabled, label }: { children: ReactNode; onClick: () => void; disabled?: boolean; label?: string }) {
  return (
    <button type="button" aria-label={label} title={label} disabled={disabled} onClick={onClick} className="rounded px-1 text-[11px] text-fg-muted hover:text-fg hover:bg-muted disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer">
      {children}
    </button>
  );
}

/** Move item `i` by `d` (±1) in a copy of `xs`. */
export const moved = <T,>(xs: T[], i: number, d: number) => {
  const out = [...xs];
  const j = i + d;
  if (j < 0 || j >= out.length) return out;
  [out[i], out[j]] = [out[j]!, out[i]!];
  return out;
};

/** Comment of a YAML item, edited as plain lines (written as `# …` above it). Hidden when the item can't carry one (`value` null). */
export function Comment({ value, onCommit, disabled, label = "comment" }: { value: string | null; onCommit: (v: string) => void; disabled?: boolean; label?: string }) {
  if (value === null) return null;
  return <Txt multiline minRows={1} aria-label={label} placeholder="# comment" className="text-fg-muted italic min-h-0 py-1" value={value} disabled={disabled} onCommit={(v) => onCommit(v.trim())} />;
}
