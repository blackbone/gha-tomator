import { describe, expect, it } from "vitest";
import { authed as get, mockGitHub } from "./helpers";
import { inputsOf, pickVersion, splitAction } from "../routes/actions";

const API = "https://api.github.com";

describe("action helpers", () => {
  it("splits uses", () => {
    expect(splitAction("actions/checkout@v4")).toEqual({ owner: "actions", repo: "checkout", path: "", ref: "v4" });
    expect(splitAction("github/codeql-action/init@v3")).toEqual({ owner: "github", repo: "codeql-action", path: "init", ref: "v3" });
    expect(splitAction("./local")).toBeNull();
    expect(splitAction("docker://alpine")).toBeNull();
    expect(splitAction("o/r/../x@v1")).toBeNull();
  });
  it("prefers the major tag of the latest release", () => {
    expect(pickVersion("v4.2.2", ["v4.2.2", "v4", "v3"])).toBe("v4");
    expect(pickVersion("1.3.0", ["1.3.0"])).toBe("1.3.0");
    expect(pickVersion(undefined, ["v2", "v1"])).toBe("v2");
  });
  it("reads inputs", () => {
    expect(inputsOf("name: X\ninputs:\n  token:\n    required: true\n  depth:\n    default: 1\n    description: ' d '\n").inputs).toEqual([
      { key: "token", required: true },
      { key: "depth", required: false, default: "1", description: "d" },
    ]);
    expect(inputsOf("{").inputs).toEqual([]);
  });
});

describe("GET /actions/info", () => {
  it("suggests a version and reads action.yml at it", async () => {
    const calls = mockGitHub({
      [`GET ${API}/repos/actions/setup-node/tags?per_page=100`]: () => Response.json([{ name: "v4.1.0" }, { name: "v4" }]),
      [`GET ${API}/repos/actions/setup-node/releases/latest`]: () => Response.json({ tag_name: "v4.1.0" }),
      [`GET ${API}/repos/actions/setup-node/contents/action.yml?ref=v4`]: () => new Response("name: Setup Node\ninputs:\n  node-version:\n    description: v\n"),
    });
    const b: any = await (await get("/api/actions/info?uses=actions/setup-node")).json();
    expect(b).toMatchObject({ repo: "actions/setup-node", ref: "v4", version: "v4", name: "Setup Node", inputs: [{ key: "node-version", required: false, description: "v" }] });
    expect(calls[2]!.headers.get("accept")).toBe("application/vnd.github.raw+json");
  });
  it("falls back to action.yaml in a sub path at the given ref", async () => {
    mockGitHub({
      [`GET ${API}/repos/o/r/tags?per_page=100`]: () => Response.json([]),
      [`GET ${API}/repos/o/r/releases/latest`]: () => Response.json({ message: "Not Found" }, { status: 404 }),
      [`GET ${API}/repos/o/r/contents/sub/action.yml?ref=main`]: () => Response.json({ message: "Not Found" }, { status: 404 }),
      [`GET ${API}/repos/o/r/contents/sub/action.yaml?ref=main`]: () => new Response("inputs:\n  a:\n    required: 'true'\n"),
    });
    const b: any = await (await get("/api/actions/info?uses=o/r/sub@main")).json();
    expect(b).toMatchObject({ ref: "main", version: "", inputs: [{ key: "a", required: true }] });
  });
  it("rejects a bad uses", async () => {
    expect((await get("/api/actions/info?uses=./x")).status).toBe(400);
  });
});

describe("GET /actions/search", () => {
  const MP = "https://github.com/marketplace?type=actions&query=setup%20node";
  it("maps Marketplace JSON results", async () => {
    const calls = mockGitHub({
      [`GET ${MP}`]: () =>
        Response.json({
          totalPages: 1,
          results: [
            { name: "Setup Node.js", description: "d", slug: "setup-node-js-environment", ownerLogin: "actions", stars: 5000, isVerifiedOwner: true, externalUsesPathPrefix: "actions/setup-node" },
            { name: "Sub", slug: "s", externalUsesPathPrefix: "o/r/sub@" },
            { name: "broken", slug: "b" },
          ],
        }),
    });
    const b: any = await (await get("/api/actions/search?q=setup node")).json();
    expect(calls[0]!.headers.get("accept")).toBe("application/json");
    expect(b.results).toEqual([
      { repo: "actions/setup-node", name: "Setup Node.js", description: "d", verified: true, stars: 5000, url: "https://github.com/marketplace/actions/setup-node-js-environment" },
      { repo: "o/r/sub", name: "Sub", description: "", verified: false, stars: null, url: "https://github.com/marketplace/actions/s" },
    ]);
  });
  it("502 when the page answers HTML", async () => {
    mockGitHub({ [`GET ${MP}`]: () => new Response("<html>", { headers: { "content-type": "text/html" } }) });
    expect((await get("/api/actions/search?q=setup node")).status).toBe(502);
  });
  it("short query: no call", async () => {
    const calls = mockGitHub({});
    expect(await (await get("/api/actions/search?q=a")).json()).toEqual({ results: [] });
    expect(calls).toHaveLength(0);
  });
});

describe("GET /uses", () => {
  const RAW = "application/vnd.github.raw+json";
  it("reads a reusable workflow file", async () => {
    const calls = mockGitHub({ [`GET ${API}/repos/o/r/contents/.github/workflows/b.yml?ref=v1`]: () => new Response("jobs: {}\n") });
    const r = await get("/api/uses?uses=o/r/.github/workflows/b.yml@v1");
    expect(await r.json()).toEqual({ kind: "workflow", path: ".github/workflows/b.yml", ref: "v1", text: "jobs: {}\n" });
    expect(calls[0]!.headers.get("accept")).toBe(RAW);
  });
  it("reads action.yml of an action", async () => {
    mockGitHub({ [`GET ${API}/repos/actions/checkout/contents/action.yml?ref=v4`]: () => new Response("runs:\n  using: node20\n") });
    expect(await (await get("/api/uses?uses=actions/checkout@v4")).json()).toEqual({ kind: "action", path: "action.yml", ref: "v4", text: "runs:\n  using: node20\n" });
  });
  it("falls back to action.yaml in a sub path", async () => {
    mockGitHub({
      [`GET ${API}/repos/o/r/contents/sub/action.yml?ref=main`]: () => Response.json({ message: "Not Found" }, { status: 404 }),
      [`GET ${API}/repos/o/r/contents/sub/action.yaml?ref=main`]: () => new Response("runs:\n  using: composite\n"),
    });
    expect(await (await get("/api/uses?uses=o/r/sub@main")).json()).toMatchObject({ kind: "action", path: "sub/action.yaml" });
  });
  it("requires a ref", async () => {
    const calls = mockGitHub({});
    expect((await get("/api/uses?uses=o/r")).status).toBe(400);
    expect((await get("/api/uses?uses=./x@v1")).status).toBe(400);
    expect(calls).toHaveLength(0);
  });
  it("passes 404 and 403 through", async () => {
    mockGitHub({
      [`GET ${API}/repos/o/r/contents/action.yml?ref=v1`]: () => Response.json({ message: "Not Found" }, { status: 404 }),
      [`GET ${API}/repos/o/r/contents/action.yaml?ref=v1`]: () => Response.json({ message: "Not Found" }, { status: 404 }),
      [`GET ${API}/repos/o/x/contents/.github/workflows/a.yml?ref=v1`]: () => Response.json({ message: "Forbidden" }, { status: 403 }),
    });
    expect((await get("/api/uses?uses=o/r@v1")).status).toBe(404);
    expect((await get("/api/uses?uses=o/x/.github/workflows/a.yml@v1")).status).toBe(403);
  });
});
