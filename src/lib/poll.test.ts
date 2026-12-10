import { afterEach, describe, expect, it, vi } from "vitest";
import { every, rateLimited, rateLimitedUntil, rateOk } from "./poll";

// Each 429 arrives once the previous pause has elapsed; returns the new pause length in seconds.
const pause = (ra?: number) => {
  const now = Math.max(rateLimitedUntil(), 1);
  rateLimited(ra, now);
  return (rateLimitedUntil() - now) / 1000;
};

describe("rate-limit backoff", () => {
  afterEach(rateOk);

  it("doubles from 60 s and caps at 15 min", () => {
    expect(Array.from({ length: 7 }, () => pause())).toEqual([60, 120, 240, 480, 900, 900, 900]);
  });

  it("resets after a success", () => {
    pause(); pause();
    rateOk();
    expect(pause()).toBe(60);
  });

  it("Retry-After takes precedence and leaves the schedule alone", () => {
    pause();
    expect(pause(7)).toBe(7);
    expect(pause()).toBe(120);
  });

  it("concurrent 429s within one pause escalate once", () => {
    const now = Math.max(rateLimitedUntil(), 1);
    rateLimited(undefined, now);
    rateLimited(undefined, now + 10);
    rateLimited(undefined, now + 20);
    expect(rateLimitedUntil() - now).toBe(60_000);
    expect(pause()).toBe(120);
  });
});

describe("every", () => {
  afterEach(() => vi.restoreAllMocks());

  it("jitters within ±20%", () => {
    vi.spyOn(Math, "random").mockReturnValueOnce(0).mockReturnValueOnce(0.999999);
    expect(every(10_000)()).toBe(8000);
    expect(every(10_000)()).toBe(12_000);
  });

  it("waits out the rate-limit pause", () => {
    vi.spyOn(Date, "now").mockReturnValue(1000);
    rateLimited(30, 1000);
    expect(every(10_000)()).toBe(30_000);
    rateOk();
  });
});
