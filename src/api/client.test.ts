import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { api, ApiError, resetEtags } from "./client";
import { PATCH_HEADER, type RunDetail, type Status } from "./types";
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

describe("api ETag store", () => {
  type Reply = { status: number; body?: unknown; etag?: string };
  let replies: (Reply | Error | (() => Promise<Reply>))[];
  const fetchMock = vi.fn(async (_path: string, _init: RequestInit) => {
    const next = replies.shift()!;
    if (next instanceof Error) throw next;
    const r = typeof next === "function" ? await next() : next;
    return new Response(r.status === 304 ? null : JSON.stringify(r.body ?? {}), { status: r.status, headers: { "content-type": "application/json", ...(r.etag ? { etag: r.etag } : {}) } });
  });
  const sent = (i: number) => fetchMock.mock.calls[i]![1].headers as Record<string, string>;
  const detail = (status: Status): RunDetail => ({ run: { id: 1, run_attempt: 1, status } as RunDetail["run"], jobs: [{ id: 7 } as RunDetail["jobs"][0]], artifacts: [] });
  const P = "/api/r/o/r/runs/1";

  beforeEach(() => {
    resetEtags();
    fetchMock.mockClear();
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("window", { dispatchEvent: vi.fn() });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("cold cache: one plain GET; warm: If-None-Match and the held body on 304", async () => {
    const d = detail("in_progress");
    replies = [{ status: 200, body: d, etag: '"e1"' }, { status: 304 }, { status: 304 }];
    expect(await api(P, { patch: true })).toEqual(d);
    expect(sent(0)["If-None-Match"]).toBeUndefined();
    expect(sent(0)[PATCH_HEADER]).toBeUndefined();
    const a = await api(P, { patch: true });
    const b = await api(P, { patch: true });
    expect(a).toEqual(d);
    expect(b).toBe(a);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(sent(1)["If-None-Match"]).toBe('"e1"');
    expect(sent(2)[PATCH_HEADER]).toBe("1");
  });

  it("mixed 200/304: merges the patch over the held body and keeps the unchanged parts", async () => {
    const d = detail("in_progress");
    replies = [{ status: 200, body: d, etag: '"e1"' }, { status: 200, body: { run: detail("completed").run }, etag: '"e2"' }, { status: 304 }];
    const first = await api<RunDetail>(P, { patch: true });
    const next = await api<RunDetail>(P, { patch: true });
    expect(next.run.status).toBe("completed");
    expect(next.jobs).toEqual(first.jobs);
    expect(next.artifacts).toEqual(first.artifacts);
    // The merged body is what the new ETag stands for.
    expect(await api<RunDetail>(P, { patch: true })).toBe(next);
    expect(sent(2)["If-None-Match"]).toBe('"e2"');
  });

  it("a full 200 replaces every part, also in patch mode", async () => {
    replies = [{ status: 200, body: detail("in_progress"), etag: '"e1"' }, { status: 200, body: { ...detail("queued"), jobs: [], artifacts: [] }, etag: '"e2"' }];
    await api(P, { patch: true });
    expect(await api<RunDetail>(P, { patch: true })).toEqual({ ...detail("queued"), jobs: [], artifacts: [] });
  });

  it("asks for a patch only when asked to", async () => {
    replies = [{ status: 200, body: { x: 1 }, etag: '"e"' }, { status: 200, body: { y: 2 }, etag: '"f"' }];
    await api("/api/x");
    expect(await api("/api/x")).toEqual({ y: 2 });
    expect(sent(1)["If-None-Match"]).toBe('"e"');
    expect(sent(1)[PATCH_HEADER]).toBeUndefined();
  });

  it("keeps one entry per page", async () => {
    replies = [{ status: 200, body: { p: 1 }, etag: '"p1"' }, { status: 200, body: { p: 2 }, etag: '"p2"' }, { status: 304 }, { status: 304 }];
    await api("/api/l?page=1");
    await api("/api/l?page=2");
    expect(await api("/api/l?page=2")).toEqual({ p: 2 });
    expect(await api("/api/l?page=1")).toEqual({ p: 1 });
    expect([sent(2)["If-None-Match"], sent(3)["If-None-Match"]]).toEqual(['"p2"', '"p1"']);
  });

  it("a 200 without an ETag drops the entry instead of pairing the old ETag with a newer body", async () => {
    replies = [{ status: 200, body: { v: 1 }, etag: '"e"' }, { status: 200, body: { v: 2 } }, { status: 200, body: { v: 3 } }];
    await api("/api/x");
    await api("/api/x");
    await api("/api/x");
    expect(sent(2)["If-None-Match"]).toBeUndefined();
  });

  it("drops the store on 401: the next user starts cold", async () => {
    replies = [{ status: 200, body: { me: "a" }, etag: '"a"' }, { status: 401, body: { error: "unauth" } }, { status: 200, body: { me: "b" }, etag: '"b"' }];
    await api("/api/me");
    expect(await api("/api/me").catch((e) => e)).toBeInstanceOf(ApiError);
    expect(window.dispatchEvent).toHaveBeenCalled();
    expect(await api("/api/me")).toEqual({ me: "b" });
    expect(sent(2)["If-None-Match"]).toBeUndefined();
  });

  it("a reply to a request sent before a reset does not refill the store", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    replies = [async () => (await gate, { status: 200, body: { me: "a" }, etag: '"a"' }), { status: 200, body: { me: "b" } }];
    const pending = api("/api/me");
    resetEtags();
    release();
    await pending;
    await api("/api/me");
    expect(sent(1)["If-None-Match"]).toBeUndefined();
  });

  it("keeps the store through a network error and a 429: revalidates after recovery", async () => {
    const d = detail("in_progress");
    replies = [{ status: 200, body: d, etag: '"e1"' }, new TypeError("Failed to fetch"), { status: 429, body: {} }, { status: 304 }];
    await api(P, { patch: true });
    await expect(api(P, { patch: true })).rejects.toThrow("Failed to fetch");
    expect(await api(P, { patch: true }).catch((e) => e)).toBeInstanceOf(ApiError);
    expect(await api(P, { patch: true })).toEqual(d);
    expect(sent(3)["If-None-Match"]).toBe('"e1"');
  });

  it("never sends If-None-Match or the patch header on writes", async () => {
    replies = [{ status: 200, body: {}, etag: '"e"' }, { status: 200, body: {} }];
    await api(P, { patch: true });
    await api(P, { method: "POST", body: {}, patch: true });
    expect(sent(1)["If-None-Match"]).toBeUndefined();
    expect(sent(1)[PATCH_HEADER]).toBeUndefined();
  });
});
