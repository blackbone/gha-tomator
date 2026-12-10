import "@fontsource-variable/inter";
import "@fontsource-variable/jetbrains-mono";
import "./index.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { createBrowserRouter, Navigate, RouterProvider, useRouteError } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ApiError } from "@/api/client";
import { AuthGate } from "@/features/auth/auth";
import { Layout, Page } from "@/components/Layout";
import { Alert } from "@/components/ui";
import { Repos } from "@/features/repos/Repos";
import { Install } from "@/features/auth/Install";
import { Actions } from "@/features/actions/Actions";
import { RunCard } from "@/features/runs/RunCard";
import { Editor } from "@/features/editor/Editor";

if (localStorage.theme === "light") document.documentElement.classList.remove("dark");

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
      { path: ":owner/:repo/editor", element: <Editor /> },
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
