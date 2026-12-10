import type { UseQueryResult } from "@tanstack/react-query";
import { useNow } from "@/lib/poll";
import { rateLimitedUntil } from "@/api/client";

/** "updated N s ago · auto X s", yellow when stale (older than 3 intervals) or the last refresh failed. */
export function Freshness({ q, intervalS }: { q: Pick<UseQueryResult, "dataUpdatedAt" | "isError" | "isFetching" | "errorUpdatedAt">; intervalS?: number }) {
  const now = useNow();
  if (!q.dataUpdatedAt) return null;
  const age = Math.round((now - q.dataUpdatedAt) / 1000);
  const stale = q.errorUpdatedAt > q.dataUpdatedAt || (intervalS !== undefined && age > intervalS * 3);
  const rl = Math.ceil((rateLimitedUntil() - now) / 1000);
  return (
    <span className={stale ? "text-xs text-warn" : "text-xs text-fg-muted"}>
      {stale && "● stale · "}updated {age} s ago{intervalS ? ` · auto ${intervalS} s` : ""}
      {rl > 0 && ` · paused ${rl} s (rate limit)`}
    </span>
  );
}
