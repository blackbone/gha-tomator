import { useSyncExternalStore } from "react";
import { onlineManager, type UseQueryResult } from "@tanstack/react-query";
import { rateLimitedUntil, useNow } from "@/lib/poll";

const isOnline = () => onlineManager.isOnline();

/** "updated N s ago · auto X s", yellow when stale (older than 3 intervals) or the last refresh failed; notes offline or rate-limit pauses. */
export function Freshness({ q, intervalS }: { q: Pick<UseQueryResult, "dataUpdatedAt" | "isError" | "isFetching" | "errorUpdatedAt">; intervalS?: number }) {
  const now = useNow();
  const online = useSyncExternalStore(onlineManager.subscribe.bind(onlineManager), isOnline);
  if (!q.dataUpdatedAt) return null;
  const age = Math.round((now - q.dataUpdatedAt) / 1000);
  const stale = q.errorUpdatedAt > q.dataUpdatedAt || (intervalS !== undefined && age > intervalS * 3);
  const rl = Math.ceil((rateLimitedUntil() - now) / 1000);
  return (
    <span className={stale ? "text-xs text-warn" : "text-xs text-fg-muted"}>
      {stale && "● stale · "}updated {age} s ago{intervalS ? ` · auto ${intervalS} s` : ""}
      {!online ? " · offline · paused" : rl > 0 && ` · paused ${rl} s (rate limit)`}
    </span>
  );
}
