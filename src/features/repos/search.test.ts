import { describe, expect, it } from "vitest";
import type { QueryState } from "@tanstack/react-query";
import type { RepoItem } from "@/api/types";
import { noMatches, type ReposData } from "./search";
import { loaded, matches, type RepoPage } from "./tools";

const repo = (full_name: string) => ({ full_name }) as RepoItem;
const state = (pages: RepoPage[], status: QueryState["status"] = "success") =>
  ({ status, data: { pages, pageParams: pages.map((_, i) => i + 1) } }) as QueryState<ReposData>;

describe("matches", () => {
  it("matches owner/name case-insensitively against a lowercased filter", () => {
    expect(matches(repo("Acme/Web-App"), "acme/web")).toBe(true);
    expect(matches(repo("acme/api"), "web")).toBe(false);
  });
});

describe("loaded", () => {
  it("counts repos across pages", () => expect(loaded([{ total: 3, repos: [repo("a/a"), repo("a/b")] }, { total: 3, repos: [repo("a/c")] }])).toBe(3));
});

describe("noMatches", () => {
  const full = state([{ total: 1, repos: [repo("acme/api")] }]);
  it("is true only for a nonblank filter over complete lists without a match", () => {
    expect(noMatches([full, state([{ total: 0, repos: [] }])], "zzz")).toBe(true);
    expect(noMatches([full], "api")).toBe(false);
    expect(noMatches([full], "")).toBe(false);
    expect(noMatches([], "zzz")).toBe(false);
  });
  it("is false while any list is missing, pending, failed or has pages left", () => {
    expect(noMatches([full, undefined], "zzz")).toBe(false);
    expect(noMatches([full, state([], "pending")], "zzz")).toBe(false);
    expect(noMatches([full, state([{ total: 1, repos: [repo("b/x")] }], "error")], "zzz")).toBe(false);
    expect(noMatches([state([{ total: 101, repos: [repo("acme/api")] }])], "zzz")).toBe(false);
  });
  it("is false when a page reports partial SSO access", () => {
    expect(noMatches([state([{ total: 1, repos: [repo("acme/api")], sso_partial: ["acme"] }])], "zzz")).toBe(false);
  });
});
