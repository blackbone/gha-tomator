import { describe, expect, it } from "vitest";
import type { Installation, RepoItem } from "@/api/types";
import { orderInstallations, orderRepos } from "./order";

const inst = (login: string) => ({ id: login.length, account: { login } }) as Installation;
const repo = (name: string, pushed_at: string, archived = false) => ({ name, pushed_at, archived }) as RepoItem;

describe("orderInstallations", () => {
  it("puts the personal account first, then others alphabetically", () => {
    const out = orderInstallations([inst("zeta"), inst("alpha"), inst("me"), inst("Beta")], "me");
    expect(out.map((i) => i.account.login)).toEqual(["me", "alpha", "Beta", "zeta"]);
  });
  it("sorts alphabetically without a personal installation and does not mutate input", () => {
    const input = [inst("b"), inst("a")];
    expect(orderInstallations(input, "me").map((i) => i.account.login)).toEqual(["a", "b"]);
    expect(input.map((i) => i.account.login)).toEqual(["b", "a"]);
  });
});

describe("orderRepos", () => {
  it("puts archived repos last, each part newest push first", () => {
    const out = orderRepos([repo("old", "2026-01-01T00:00:00Z"), repo("arch-new", "2026-06-01T00:00:00Z", true), repo("new", "2026-05-01T00:00:00Z"), repo("arch-old", "2025-01-01T00:00:00Z", true)]);
    expect(out.map((r) => r.name)).toEqual(["new", "old", "arch-new", "arch-old"]);
  });
  it("puts never-pushed repos after pushed ones", () => {
    const out = orderRepos([repo("none", null as unknown as string), repo("pushed", "2026-01-01T00:00:00Z")]);
    expect(out.map((r) => r.name)).toEqual(["pushed", "none"]);
  });
});
