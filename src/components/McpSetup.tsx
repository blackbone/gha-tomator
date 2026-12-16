import { Check, Copy, Plug } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui";

function Copyable({ text }: { text: string }) {
  const [ok, setOk] = useState(false);
  return (
    <div className="flex items-start gap-1 bg-bg border border-border rounded-md pl-2.5 pr-1 py-1">
      <pre className="mono text-xs text-fg flex-1 whitespace-pre-wrap break-all py-0.5">{text}</pre>
      <button
        aria-label="Copy"
        title="Copy"
        className="p-1 text-fg-muted hover:text-fg cursor-pointer"
        onClick={() => navigator.clipboard.writeText(text).then(() => { setOk(true); setTimeout(() => setOk(false), 1200); })}
      >
        {ok ? <Check className="w-3.5 h-3.5 text-ok" /> : <Copy className="w-3.5 h-3.5" />}
      </button>
    </div>
  );
}

/** Top-bar popover: how to add this panel's remote MCP server (/mcp, OAuth) to Claude and Codex. */
export function McpSetup() {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const url = `${location.origin}/mcp`;
  useEffect(() => {
    if (!open) return;
    const out = (e: MouseEvent) => ref.current?.contains(e.target as Node) || setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", out);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", out); document.removeEventListener("keydown", esc); };
  }, [open]);
  const h = "text-xs font-semibold text-fg mt-1";
  const note = "text-xs text-fg-muted";
  return (
    <div ref={ref} className="relative">
      <Button size="sm" aria-expanded={open} onClick={() => setOpen(!open)} title="Use gha-tomator as an MCP server">
        <Plug className="w-3.5 h-3.5 text-fg-muted" />MCP
      </Button>
      {open && (
        <div role="dialog" aria-label="MCP setup" className="absolute right-0 top-full mt-2 z-50 w-[min(440px,calc(100vw-2rem))] bg-panel border border-border rounded-lg shadow-xl p-3 flex flex-col gap-1.5">
          <div className={note}>Remote MCP server (Streamable HTTP, sign-in with GitHub via OAuth):</div>
          <Copyable text={url} />
          <div className={h}>Claude Code</div>
          <Copyable text={`claude mcp add --transport http gha-tomator ${url}`} />
          <div className={note}>Then run <span className="mono">/mcp</span> in Claude Code to sign in.</div>
          <div className={h}>Claude (claude.ai / desktop)</div>
          <div className={note}>Settings → Connectors → Add custom connector, paste the URL above.</div>
          <div className={h}>Codex</div>
          <Copyable text={`codex mcp add gha-tomator --url ${url}\ncodex mcp login gha-tomator`} />
          <div className={note}>or in <span className="mono">~/.codex/config.toml</span>:</div>
          <Copyable text={`[mcp_servers.gha-tomator]\nurl = "${url}"`} />
        </div>
      )}
    </div>
  );
}
