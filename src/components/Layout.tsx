import { NavLink, Link, Outlet, useParams } from "react-router";
import { ChevronDown, Moon, Sun } from "lucide-react";
import { useState } from "react";
import { useMe, signOut } from "@/features/auth/auth";
import { Button, Select } from "@/components/ui";
import { useBranches, useBranchParam } from "@/features/repo";
import { cn } from "@/lib/utils";
import { McpSetup } from "@/components/McpSetup";

function ThemeToggle() {
  const [dark, setDark] = useState(document.documentElement.classList.contains("dark"));
  return (
    <Button
      variant="default"
      size="icon"
      aria-label={dark ? "Light theme" : "Dark theme"}
      onClick={() => {
        document.documentElement.classList.toggle("dark", !dark);
        localStorage.theme = dark ? "light" : "dark";
        setDark(!dark);
      }}
    >
      {dark ? <Sun className="w-4 h-4 text-fg-muted" /> : <Moon className="w-4 h-4 text-fg-muted" />}
    </Button>
  );
}

/** "All branches" or one branch: the repo screens' shared selection (DAG View reads it, Actions filters by it). */
function BranchSelect() {
  const branches = useBranches();
  const [branch, setBranch] = useBranchParam();
  return (
    <Select aria-label="Branch" className="min-w-36" value={branch} onChange={(e) => setBranch(e.target.value)}>
      <option value="">All branches</option>
      {branch && !branches.data?.some((b) => b.name === branch) && <option>{branch}</option>}
      {(branches.data ?? []).map((b) => <option key={b.name}>{b.name}</option>)}
    </Select>
  );
}

export function Layout() {
  const { owner, repo } = useParams();
  const me = useMe().data;
  const [branch] = useBranchParam();
  // tabs keep the branch selection
  const qs = branch ? `?${new URLSearchParams({ branch })}` : "";
  const tab = ({ isActive }: { isActive: boolean }) => cn("px-3 py-1.5 rounded-md hover:no-underline", isActive ? "bg-muted text-fg" : "text-fg-muted hover:text-fg");
  return (
    <div className="min-h-screen flex flex-col">
      <header className="flex flex-wrap items-center gap-4 px-4 sm:px-6 py-2.5 border-b border-border-soft bg-bg-inset">
        <Link to="/" aria-label="gha-tomator" className="flex items-center gap-2 text-[15px] font-semibold text-fg hover:no-underline">
          <img src="/tomator/tomator.webp" alt="" width={28} height={28} className="w-7 h-7 shrink-0" />
          <span aria-hidden="true" className="hidden sm:inline">gha-tomator</span>
        </Link>
        {owner && repo && (
          <>
            <Link to="/" className="flex items-center gap-2 bg-panel border border-border text-fg rounded-md px-2.5 py-1.5 hover:no-underline">
              <span className="mono text-[13px]">{owner} / {repo}</span>
              <ChevronDown className="w-3 h-3 text-fg-muted" />
            </Link>
            <BranchSelect />
            <nav className="flex gap-1 flex-wrap">
              <NavLink to={`/${owner}/${repo}/editor${qs}`} className={tab}>DAG</NavLink>
              <NavLink to={`/${owner}/${repo}/actions${qs}`} className={tab}>Actions</NavLink>
            </nav>
          </>
        )}
        <div className="flex-1" />
        <McpSetup />
        <a href="https://github.com/blackbone/gha-tomator" target="_blank" rel="noreferrer" aria-label="Source on GitHub" title="Source on GitHub" className="text-fg-muted hover:text-fg">
          <svg viewBox="0 0 16 16" className="w-4 h-4" fill="currentColor" aria-hidden="true"><path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8"/></svg>
        </a>
        <ThemeToggle />
        {me && (
          <div className="flex items-center gap-3">
            <img src={me.avatar_url} alt={me.login} title={me.login} className="w-7 h-7 rounded-full" />
            <button onClick={signOut} className="text-[13px] text-fg-muted hover:text-fg cursor-pointer">Sign out</button>
          </div>
        )}
      </header>
      <Outlet />
    </div>
  );
}

export function Page({ children, wide }: { children: React.ReactNode; wide?: boolean }) {
  return <main className={cn("w-full mx-auto p-4 sm:p-6 flex flex-col gap-5", wide ? "max-w-[1280px]" : "max-w-[960px]")}>{children}</main>;
}
