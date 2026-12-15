import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { api, ApiError } from "@/api/client";
import type { Me } from "@/api/types";
import { buttonClass } from "@/components/ui";
import { cn } from "@/lib/utils";
import { loginHref, signInErrorText, SIGN_IN_DESCRIPTION, SIGN_IN_NOTICE } from "@shared/signIn";

export function useMe() {
  return useQuery({ queryKey: ["me"], queryFn: () => api<Me>("/api/me"), retry: (n, e) => !(e instanceof ApiError && e.status === 401) && n < 2, staleTime: 10 * 60_000 });
}

export function GithubIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" className={className} fill="currentColor" aria-hidden="true">
      <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z" />
    </svg>
  );
}

export function SignIn({ expired }: { expired?: boolean }) {
  const error = expired ? null : signInErrorText(new URLSearchParams(location.search).get("error"));
  return (
    <div className="min-h-screen grid place-items-center p-6">
      {/* The 88 px mark straddles the card's top edge, above the title, in every sign-in state (spec §6.0). */}
      <div className="relative mt-11 w-full max-w-sm border border-border rounded-xl bg-panel px-8 pb-8 pt-14 flex flex-col gap-5 text-center">
        <img src="/tomator/tomator.webp" alt="" width={88} height={88} className="absolute -top-11 left-1/2 -translate-x-1/2 w-22 h-22" />
        {error ? (
          <div role="alert" className="flex flex-col gap-3">
            <h1 className="text-xl font-semibold m-0">Sign-in didn't complete</h1>
            <p className="text-fg-muted text-[13px] m-0">{error}</p>
          </div>
        ) : (
          <>
            <div className="text-xl font-semibold">gha-tomator</div>
            <p className="text-fg-muted text-[13px]">
              {expired ? "Your session has expired. Sign in again to continue; unsaved editor changes are kept in this tab." : SIGN_IN_DESCRIPTION}
            </p>
          </>
        )}
        <a href={loginHref(location)} className={cn(buttonClass({ variant: "primary" }), "h-10 hover:no-underline")}>
          <GithubIcon className="w-4 h-4" /> {error ? "Try again" : "Sign in with GitHub"}
        </a>
        {error ? <a href="/" className="text-[13px]">Back to start</a> : <p className="text-xs text-fg-subtle">{SIGN_IN_NOTICE}</p>}
      </div>
    </div>
  );
}

/** Initial session check: a blinking Tomator (static with reduced motion) announced as "Loading…". */
export function SessionCheck() {
  return (
    <div role="status" className="min-h-screen grid place-items-center p-6">
      <img src="/tomator/tomator.webp" alt="" width={88} height={88} className="tomator-blink w-22 h-22" />
      <span className="sr-only">Loading…</span>
    </div>
  );
}

/** Gate: renders children only when signed in. 401 anywhere → sign-in screen. */
export function AuthGate({ children }: { children: React.ReactNode }) {
  const me = useMe();
  const qc = useQueryClient();
  const [expired, setExpired] = useState(false);
  useEffect(() => {
    const on = () => {
      if (!qc.getQueryData(["me"])) return; // never signed in: plain sign-in screen
      setExpired(true);
      qc.clear(); // the next user of this tab must not see this one's runs and repos
    };
    window.addEventListener("gk:unauth", on);
    return () => window.removeEventListener("gk:unauth", on);
  }, [qc]);
  if (me.isPending && !expired) return <SessionCheck />;
  if (expired || (me.error instanceof ApiError && me.error.status === 401) || !me.data) return <SignIn expired={expired} />;
  return <>{children}</>;
}

export async function signOut() {
  await api("/auth/logout", { method: "POST" }).catch(() => {});
  location.href = "/";
}
