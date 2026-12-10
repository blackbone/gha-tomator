import { useEffect, useState } from "react";

const BASE = 60_000, CAP = 15 * 60_000;
let pausedUntil = 0, strikes = 0;

/** Epoch ms until which polling waits after a 429. */
export const rateLimitedUntil = () => pausedUntil;

/** On 429: pause for `Retry-After` seconds, else exponential backoff 60 s, 120 s, … capped at 15 min. */
export function rateLimited(retryAfterS?: number, now = Date.now()) {
  if (retryAfterS) pausedUntil = now + retryAfterS * 1000;
  // Concurrent 429s from one rate-limit event land inside the current pause: escalate once per event.
  else if (now >= pausedUntil) pausedUntil = now + Math.min(BASE * 2 ** strikes++, CAP);
}

/** A success after the pause has elapsed resets the schedule; an in-flight success landing mid-pause must not undo it. */
export const rateOk = (now = Date.now()) => void (now >= pausedUntil && (strikes = 0));

/** Freshness suffix: offline wins over the rate-limit countdown. */
export function pauseNote(online: boolean, until: number, now: number) {
  if (!online) return " · offline · paused";
  const s = Math.ceil((until - now) / 1000);
  return s > 0 ? ` · paused ${s} s (rate limit)` : "";
}

/** refetchInterval factory: base ms ± 20% jitter, paused while rate-limited. */
export const every = (ms: number) => () => {
  const wait = pausedUntil - Date.now();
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
