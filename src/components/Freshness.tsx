import { useSyncExternalStore } from "react";
import { onlineManager, type UseQueryResult } from "@tanstack/react-query";
import { pauseNote, rateLimitedUntil, useNow } from "@/lib/poll";

const isOnline = () => onlineManager.isOnline();

/** "updated N s ago · auto X s", yellow when stale (older than 3 intervals) or the last refresh failed; notes offline or rate-limit pauses. */
export function Freshness({ q, intervalS }: { q: Pick<UseQueryResult, "dataUpdatedAt" | "isError" | "isFetching" | "errorUpdatedAt">; intervalS?: number }) {
  const now = useNow();
  const online = useSyncExternalStore(onlineManager.subscribe, isOnline);
  if (!q.dataUpdatedAt) return null;
  const age = Math.round((now - q.dataUpdatedAt) / 1000);
  const stale = q.errorUpdatedAt > q.dataUpdatedAt || (intervalS !== undefined && age > intervalS * 3);
  return (
    <span className={stale ? "text-xs text-warn" : "text-xs text-fg-muted"}>
      {stale && "● stale · "}updated {age} s ago{intervalS ? ` · auto ${intervalS} s` : ""}
      {pauseNote(online, rateLimitedUntil(), now)}
    </span>
  );
}
