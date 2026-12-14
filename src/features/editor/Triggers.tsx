import { useState } from "react";
import { Button, Input, Select } from "@/components/ui";
import { caption, Comment, IconX, moved, show, Small, Txt, typed } from "./widgets";

/** Read / write the comment above `["on", …path]`; absent when comments aren't editable here. */
export type Comments = { get: (path: (string | number)[]) => string | null; set: (path: (string | number)[], v: string) => void };

type Obj = Record<string, unknown>;
const isObj = (x: unknown): x is Obj => !!x && typeof x === "object" && !Array.isArray(x);

/** `on:` in map form: `push` → {push: null}, [push, pull_request] → {push: null, pull_request: null}. */
export function normalizeOn(on: unknown): Obj {
  if (typeof on === "string") return { [on]: null };
  if (Array.isArray(on)) return Object.fromEntries(on.filter((x) => typeof x === "string").map((x) => [x, null]));
  return isObj(on) ? on : {};
}

export const EVENTS = ["push", "pull_request", "workflow_dispatch", "workflow_call", "schedule"] as const;
type Ev = (typeof EVENTS)[number];
const FILTERS: Partial<Record<Ev, string[]>> = { push: ["branches", "tags", "paths"], pull_request: ["branches", "paths", "types"] };
const HINT: Record<string, string> = { branches: "main, release/*", tags: "v*", paths: "src/**", types: "opened, synchronize" };
export const DISPATCH_TYPES = ["string", "boolean", "choice", "number", "environment"];
export const CALL_TYPES = ["string", "boolean", "number"];

/** Event config with `key` set (undefined/empty removes it); an empty config becomes null (`push:`). */
function setKey(cfg: unknown, key: string, v: unknown): Obj | null {
  const o = { ...(isObj(cfg) ? cfg : {}) };
  if (v === undefined || (Array.isArray(v) && !v.length) || (isObj(v) && !Object.keys(v).length)) delete o[key];
  else o[key] = v;
  return Object.keys(o).length ? o : null;
}
const list = (s: string) => s.split(",").map((x) => x.trim()).filter(Boolean);
const listOf = (v: unknown) => (Array.isArray(v) ? v.map(String).join(", ") : typeof v === "string" ? v : "");

/** Dispatch inputs not referenced in `run-name` (spec §3: past runs show their parameters only through it). */
export function runNameMissing(on: unknown, runName?: string): string[] {
  const d = normalizeOn(on).workflow_dispatch;
  const inputs = isObj(d) && isObj(d.inputs) ? Object.keys(d.inputs) : [];
  return inputs.filter((k) => !new RegExp(`inputs\\.${k.replace(/[-]/g, "\\-")}\\b`).test(runName ?? ""));
}

/** Triggers panel of a workflow file (spec §6.4): a toggle per common event with its settings, other events read-only. */
export function Triggers({ on, onChange, disabled, comments }: { on: unknown; onChange: (on: Obj) => void; disabled?: boolean; comments?: Comments }) {
  const o = normalizeOn(on);
  const others = Object.keys(o).filter((k) => !(EVENTS as readonly string[]).includes(k));
  const set = (ev: string, cfg: unknown) => onChange({ ...o, [ev]: cfg });
  const toggle = (ev: Ev, onOff: boolean) => {
    if (!onOff) return onChange(Object.fromEntries(Object.entries(o).filter(([k]) => k !== ev)));
    set(ev, ev === "schedule" ? [{ cron: "0 3 * * *" }] : null);
  };
  return (
    <div className="flex flex-col gap-2">
      <span className={caption}>Triggers (on)</span>
      {EVENTS.map((ev) => {
        const active = ev in o;
        const cfg = o[ev];
        return (
          <div key={ev} className="border border-border-soft rounded-md px-2 py-1.5 flex flex-col gap-1.5">
            <label className="flex items-center gap-2 text-[12px] mono">
              <input type="checkbox" checked={active} disabled={disabled} onChange={(e) => toggle(ev, e.target.checked)} />
              {ev}
            </label>
            {active && comments && <Comment label={`${ev} comment`} value={comments.get(["on", ev])} disabled={disabled} onCommit={(v) => comments.set(["on", ev], v)} />}
            {active && FILTERS[ev]?.map((k) => (
              <div key={k} className="grid grid-cols-[64px_1fr] items-center gap-1">
                <span className="text-[11px] text-fg-subtle">{k}</span>
                <Txt aria-label={`${ev} ${k}`} placeholder={HINT[k]} value={listOf(isObj(cfg) ? cfg[k] : undefined)} disabled={disabled} onCommit={(v) => set(ev, setKey(cfg, k, list(v)))} />
              </div>
            ))}
            {active && ev === "schedule" && (
              <Txt
                multiline
                aria-label="cron (one per line)"
                value={(Array.isArray(cfg) ? cfg : []).map((x) => (isObj(x) ? show(x.cron) : "")).join("\n")}
                disabled={disabled}
                onCommit={(v) => set(ev, v.split("\n").map((x) => x.trim()).filter(Boolean).map((cron) => ({ cron })))}
              />
            )}
            {active && (ev === "workflow_dispatch" || ev === "workflow_call") && (
              <Inputs ev={ev} comments={comments} types={ev === "workflow_call" ? CALL_TYPES : DISPATCH_TYPES} value={isObj(cfg) && isObj(cfg.inputs) ? cfg.inputs : {}} disabled={disabled} onChange={(inputs) => set(ev, setKey(cfg, "inputs", inputs))} max={ev === "workflow_dispatch" ? 25 : undefined} />
            )}
          </div>
        );
      })}
      {others.length > 0 && <span className="text-[11px] text-fg-subtle">Other events: <span className="mono">{others.join(", ")}</span> (edit in the YAML tab)</span>}
    </div>
  );
}

/** Inputs table of `workflow_dispatch` / `workflow_call`: name, type, required, default, description, options (choice); add, delete, reorder. */
function Inputs({ ev, comments, value, onChange, types, disabled, max }: { ev: string; comments?: Comments; value: Obj; onChange: (v: Obj) => void; types: string[]; disabled?: boolean; max?: number }) {
  const [name, setName] = useState("");
  const rows = Object.entries(value);
  const put = (entries: [string, unknown][]) => onChange(Object.fromEntries(entries));
  const upd = (k: string, key: string, v: unknown) => put(rows.map(([kk, c]) => [kk, kk === k ? (setKey(c, key, v) ?? {}) : c]));
  const add = () => {
    const n = name.trim();
    if (!/^[A-Za-z_][\w-]*$/.test(n) || n in value) return;
    put([...rows, [n, { type: "string" }]]);
    setName("");
  };
  return (
    <div className="flex flex-col gap-1.5 pl-1">
      <span className="text-[11px] text-fg-subtle">inputs</span>
      {rows.map(([k, c], i) => {
        const cfg = isObj(c) ? c : {};
        const type = show(cfg.type) || "string";
        return (
          <div key={k} className="border border-border-soft rounded px-1.5 py-1 flex flex-col gap-1">
            <div className="flex items-center gap-1">
              <span className="mono text-[12px] font-semibold truncate flex-1" title={k}>{k}</span>
              <Small label={`Move ${k} up`} disabled={disabled || !i} onClick={() => put(moved(rows, i, -1))}>↑</Small>
              <Small label={`Move ${k} down`} disabled={disabled || i === rows.length - 1} onClick={() => put(moved(rows, i, 1))}>↓</Small>
              <IconX label={`Remove input ${k}`} disabled={disabled} onClick={() => put(rows.filter(([kk]) => kk !== k))} />
            </div>
            {comments && <Comment label={`${k} comment`} value={comments.get(["on", ev, "inputs", k])} disabled={disabled} onCommit={(v) => comments.set(["on", ev, "inputs", k], v)} />}
            <div className="flex items-center gap-1.5">
              <Select aria-label={`${k} type`} className="text-[12px] py-0.5" value={type} disabled={disabled} onChange={(e) => upd(k, "type", e.target.value)}>
                {[...new Set([...types, type])].map((t) => <option key={t}>{t}</option>)}
              </Select>
              <label className="flex items-center gap-1 text-[11px] text-fg-muted">
                <input type="checkbox" checked={cfg.required === true} disabled={disabled} onChange={(e) => upd(k, "required", e.target.checked || undefined)} />
                required
              </label>
            </div>
            <Txt aria-label={`${k} default`} placeholder="default" value={show(cfg.default)} disabled={disabled} onCommit={(v) => upd(k, "default", v === "" ? undefined : type === "string" || type === "choice" ? v : typed(v))} />
            <Txt aria-label={`${k} description`} placeholder="description" value={show(cfg.description)} disabled={disabled} onCommit={(v) => upd(k, "description", v || undefined)} />
            {type === "choice" && <Txt aria-label={`${k} options`} placeholder="options: a, b, c" value={listOf(cfg.options)} disabled={disabled} onCommit={(v) => upd(k, "options", list(v))} />}
          </div>
        );
      })}
      {!disabled && (max === undefined || rows.length < max) && (
        <div className="flex gap-1">
          <Input aria-label="New input name" placeholder="input name" className="mono text-[12px] min-w-0 flex-1" value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === "Enter" && add()} />
          <Button size="sm" onClick={add} disabled={!/^[A-Za-z_][\w-]*$/.test(name.trim()) || name.trim() in value}>Add</Button>
        </div>
      )}
    </div>
  );
}
