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

/** Any successful response resets the backoff schedule. */
export const rateOk = () => void (strikes = 0);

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
