import { cn } from "@/lib/utils";

export type Tone = "ok" | "bad" | "warn" | "muted";
/** Map GitHub status/conclusion/state to a tone + label. */
export function statusOf(status?: string | null, conclusion?: string | null): { tone: Tone; label: string; active: boolean } {
  if (status && status !== "completed") {
    return { tone: "warn", label: status === "in_progress" ? "running" : status, active: true };
  }
  switch (conclusion) {
    case "success": return { tone: "ok", label: "success", active: false };
    case "failure": case "timed_out": case "startup_failure": case "error": return { tone: "bad", label: conclusion === "failure" ? "failed" : conclusion, active: false };
    case "cancelled": return { tone: "muted", label: "cancelled", active: false };
    case "skipped": case "neutral": case "stale": return { tone: "muted", label: conclusion, active: false };
    case "action_required": return { tone: "warn", label: "action required", active: false };
    case "pending": return { tone: "warn", label: "pending", active: true };
    default: return { tone: "muted", label: conclusion ?? status ?? "—", active: false };
  }
}
const toneCls: Record<Tone, string> = { ok: "text-ok", bad: "text-bad", warn: "text-warn", muted: "text-fg-subtle" };

export function StatusText({ status, conclusion, label, className }: { status?: string | null; conclusion?: string | null; label?: boolean; className?: string }) {
  const s = statusOf(status, conclusion);
  return (
    <span className={cn(toneCls[s.tone], "whitespace-nowrap", className)}>
      {s.active ? "◌" : s.tone === "muted" ? "○" : "●"}
      {label !== false && <> {s.label}</>}
    </span>
  );
}

export function StatusPill({ status, conclusion, extra }: { status?: string | null; conclusion?: string | null; extra?: string }) {
  const s = statusOf(status, conclusion);
  const c = { ok: "bg-ok/15 border-ok/60 text-ok", bad: "bg-bad/15 border-bad/60 text-bad", warn: "bg-warn/15 border-warn/60 text-warn", muted: "bg-muted border-border text-fg-muted" }[s.tone];
  return <span className={cn("border rounded-full px-2.5 py-0.5 text-xs whitespace-nowrap", c)}>{s.label}{extra && ` · ${extra}`}</span>;
}
