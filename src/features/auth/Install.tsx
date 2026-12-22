import { useQuery } from "@tanstack/react-query";
import { useEffect } from "react";
import { useNavigate } from "react-router";
import { api, errorText } from "@/api/client";
import type { Installation } from "@/api/types";
import { Page } from "@/components/Layout";
import { Alert, Button } from "@/components/ui";
import { GithubIcon, useMe } from "./auth";

export const installUrl = (slug: string | null | undefined) => (slug ? `https://github.com/apps/${slug}/installations/new` : "https://github.com/settings/installations");

export const useInstallations = (opts?: { refetchOnMount?: boolean; enabled?: boolean }) => useQuery({ queryKey: ["installations"], queryFn: () => api<{ total: number; installations: Installation[]; sso_partial?: string[] }>("/api/installations"), ...opts });

/** `/install`: no installation visible to the user yet. Returns to `/` as soon as one shows up. */
export function Install() {
  const me = useMe().data!;
  // Repos just loaded the list before redirecting here; focus and "Check again" still refetch.
  const q = useInstallations({ refetchOnMount: false });
  const navigate = useNavigate();
  const found = !!q.data?.installations.length;
  useEffect(() => {
    if (found) navigate("/", { replace: true });
  }, [found, navigate]);
  return (
    <Page>
      <div className="border border-border rounded-xl bg-panel p-8 flex flex-col sm:flex-row gap-6 items-center sm:items-start max-w-lg mx-auto mt-10">
        <img src="/tomator/tomator-install.webp" alt="" width={96} height={96} className="w-24 h-24 shrink-0" />
        <div className="flex flex-col gap-4 items-start min-w-0">
          <h1 className="text-xl font-semibold m-0">App not installed</h1>
          <p className="text-fg-muted text-[13px] m-0">Install the gha-tomator GitHub App on your account or organization and pick the repositories it may access. Your own repository permissions still apply.</p>
          {q.isError && <Alert>{errorText(q.error)}</Alert>}
          <div className="flex flex-wrap gap-2">
            <a href={installUrl(me.appSlug)} target="_blank" rel="noreferrer"><Button variant="primary"><GithubIcon className="w-4 h-4" /> Install on GitHub ↗</Button></a>
            <Button onClick={() => q.refetch()} disabled={q.isFetching}>{q.isFetching ? "Checking…" : "Check again"}</Button>
          </div>
        </div>
      </div>
    </Page>
  );
}
