import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { api, ApiError } from "./client";
import { rateLimitedUntil } from "@/lib/poll";

const res = (status: number, headers: Record<string, string> = {}) =>
  new Response(status === 304 ? null : "{}", { status, headers: { "content-type": "application/json", ...headers } });
let t = 1_000_000;
const respond = async (status: number, headers?: Record<string, string>) => {
  vi.setSystemTime(t);
  vi.stubGlobal("fetch", vi.fn(async () => res(status, headers)));
  return api("/a").catch((e: unknown) => e);
};
/** Pause the next 429 without Retry-After sets, in seconds; the clock then skips past that pause. */
const backoff = async () => {
  expect(await respond(429)).toBeInstanceOf(ApiError);
  const s = (rateLimitedUntil() - t) / 1000;
  t = rateLimitedUntil();
  return s;
};

describe("api rate-limit wiring", () => {
  beforeAll(() => vi.useFakeTimers({ toFake: ["Date"] }));
  afterAll(() => (vi.useRealTimers(), vi.unstubAllGlobals()));

  it("pauses for Retry-After on a 429", async () => {
    expect(await respond(429, { "retry-after": "7" })).toBeInstanceOf(ApiError);
    expect(rateLimitedUntil()).toBe(t + 7000);
    t += 7000;
  });

  it("backs off exponentially on a 429 without Retry-After", async () => {
    expect([await backoff(), await backoff(), await backoff()]).toEqual([60, 120, 240]);
  });

  it("resets the schedule after a 200", async () => {
    await respond(200, { etag: '"e"' });
    expect(await backoff()).toBe(60);
  });

  it("resets the schedule after a 304", async () => {
    await backoff();
    expect(await respond(304)).toEqual({});
    expect(await backoff()).toBe(60);
  });
});
