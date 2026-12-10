import { NavLink, Link, Outlet, useParams } from "react-router";
import { ChevronDown, Moon, Sun } from "lucide-react";
import { useState } from "react";
import { useMe, signOut } from "@/features/auth/auth";
import { Button } from "@/components/ui";
import { cn } from "@/lib/utils";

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

export function Layout() {
  const { owner, repo } = useParams();
  const me = useMe().data;
  const tab = ({ isActive }: { isActive: boolean }) => cn("px-3 py-1.5 rounded-md hover:no-underline", isActive ? "bg-muted text-fg" : "text-fg-muted hover:text-fg");
  return (
    <div className="min-h-screen flex flex-col">
      <header className="flex flex-wrap items-center gap-4 px-4 sm:px-6 py-2.5 border-b border-border-soft bg-bg-inset">
        <Link to="/" className="text-[15px] font-semibold text-fg hover:no-underline">githubkins</Link>
        {owner && repo && (
          <>
            <Link to="/" className="flex items-center gap-2 bg-panel border border-border text-fg rounded-md px-2.5 py-1.5 hover:no-underline">
              <span className="mono text-[13px]">{owner} / {repo}</span>
              <ChevronDown className="w-3 h-3 text-fg-muted" />
            </Link>
            <nav className="flex gap-1 flex-wrap">
              <NavLink to={`/${owner}/${repo}/checks`} className={tab}>Checks</NavLink>
              <NavLink to={`/${owner}/${repo}/builds`} className={tab}>Builds</NavLink>
              <NavLink to={`/${owner}/${repo}/editor`} className={tab}>CI editor</NavLink>
            </nav>
          </>
        )}
        <div className="flex-1" />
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
