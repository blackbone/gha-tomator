import "@fontsource-variable/inter";
import "@fontsource-variable/jetbrains-mono";
import "./index.css";
import { lazy, StrictMode, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { createBrowserRouter, Navigate, RouterProvider, useRouteError } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ApiError } from "@/api/client";
import { AuthGate } from "@/features/auth/auth";
import { Layout, Page } from "@/components/Layout";
import { Alert, Empty } from "@/components/ui";
import { Repos } from "@/features/repos/Repos";
import { Install } from "@/features/auth/Install";
import { Actions } from "@/features/actions/Actions";
import { RunCard } from "@/features/runs/RunCard";
import { registerTools } from "@/lib/webmcp";
import { SIGN_IN_DESCRIPTION } from "@shared/signIn";

// Lazy: keeps @xyflow/react and the editor out of the main chunk (checked by scripts/check-main-chunk.mjs).
const Editor = lazy(() => import("@/features/editor/Editor").then((m) => ({ default: m.Editor })));

if (localStorage.theme === "light") document.documentElement.classList.remove("dark");

// Public and outside AuthGate, so agents find it before /api/me answers; it never starts sign-in.
registerTools([
  {
    name: "get_panel_help",
    description: "Explains what the gha-tomator panel does, how a user signs in and where workflows and runs are. Public; reads no account data.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    outputSchema: {
      type: "object",
      properties: { about: { type: "string" }, signIn: { type: "string" }, navigation: { type: "string" }, tools: { type: "string" } },
      required: ["about", "signIn", "navigation", "tools"],
    },
    execute: async () => ({
      about: `gha-tomator: ${SIGN_IN_DESCRIPTION} It lists workflow runs, starts manual (workflow_dispatch) runs and edits workflows as a graph.`,
      signIn: "The user clicks \"Sign in with GitHub\" and approves on GitHub; agents cannot sign in for them. If the GitHub App is not installed, /install links to its install page.",
      navigation: "After sign-in, / lists repositories. /{owner}/{repo}/actions lists workflows and runs, filterable by workflow, branch, event, status and commit SHA; Run workflow starts a manual run. /{owner}/{repo}/runs/{id} shows a run with jobs and logs. /{owner}/{repo}/editor is the DAG: View draws the workflow graph with the last run state; Edit changes workflows locally until the user publishes.",
      tools: "Signed in, the current screen adds tools: search_repositories and open_actions on the repository list; list_workflows, list_runs and open_run on Actions. The commit SHA filter, Run workflow, New workflow and Add job forms can be filled, but only the user submits them.",
    }),
  },
]);

const qc = new QueryClient({
  defaultOptions: {
    queries: {
      refetchIntervalInBackground: false,
      refetchOnWindowFocus: true,
      refetchOnReconnect: true,
      retry: (n, e) => !(e instanceof ApiError && [401, 403, 404, 422, 429].includes(e.status)) && n < 2,
    },
  },
});

function RouteError() {
  const e = useRouteError() as Error;
  return <Page><Alert>{e?.message ?? "Something went wrong"}</Alert></Page>;
}

const router = createBrowserRouter([
  {
    element: <AuthGate><Layout /></AuthGate>,
    errorElement: <RouteError />,
    children: [
      { index: true, element: <Repos /> },
      { path: "install", element: <Install /> },
      { path: ":owner/:repo", element: <Navigate to="actions" replace /> },
      { path: ":owner/:repo/actions", element: <Actions /> },
      { path: ":owner/:repo/checks", element: <Navigate to="../actions" replace relative="path" /> },
      { path: ":owner/:repo/builds", element: <Navigate to="../actions" replace relative="path" /> },
      { path: ":owner/:repo/runs/:id", element: <RunCard /> },
      {
        // one element for the graph and `publish`: both screens share the editor store, which lives in Editor
        path: ":owner/:repo/editor",
        element: <Suspense fallback={<Page><Empty>Loading editor…</Empty></Page>}><Editor /></Suspense>,
        children: [{ path: "publish", element: null }],
      },
    ],
  },
]);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={qc}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  </StrictMode>,
);
