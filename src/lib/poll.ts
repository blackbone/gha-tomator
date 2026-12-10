import { useEffect, useState } from "react";
import { rateLimitedUntil } from "@/api/client";

/** refetchInterval factory: base ms ± 20% jitter, paused while rate-limited. */
export const every = (ms: number) => () => {
  const wait = rateLimitedUntil() - Date.now();
  return wait > 0 ? wait : Math.round(ms * (0.8 + Math.random() * 0.4));
};

export function useNow(tick = 1000) {
  const [now, set] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => set(Date.now()), tick);
    return () => clearInterval(t);
  }, [tick]);
  return now;
}
