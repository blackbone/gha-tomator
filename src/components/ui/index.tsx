import { cva, type VariantProps } from "class-variance-authority";
import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode, SelectHTMLAttributes } from "react";
import { cn } from "@/lib/utils";

const button = cva("inline-flex items-center justify-center gap-2 rounded-md border text-[13px] font-medium whitespace-nowrap disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer", {
  variants: {
    variant: {
      default: "bg-panel border-border text-fg hover:bg-muted",
      primary: "bg-[#238636] border-[#2ea043] text-white hover:bg-[#2ea043]",
      ghost: "border-transparent text-fg-muted hover:bg-muted hover:text-fg",
      danger: "bg-panel border-border text-bad hover:bg-muted",
    },
    size: { sm: "h-7 px-2.5", md: "h-8 px-3", icon: "h-8 w-8" },
  },
  defaultVariants: { variant: "default", size: "md" },
});
export function Button({ className, variant, size, ...p }: ButtonHTMLAttributes<HTMLButtonElement> & VariantProps<typeof button>) {
  return <button className={cn(button({ variant, size }), className)} {...p} />;
}
export const buttonClass = button;

const field = "bg-bg border border-border text-fg rounded-md px-2.5 py-1.5 text-[13px] outline-none focus:border-accent";
export function Input({ className, ...p }: InputHTMLAttributes<HTMLInputElement>) {
  return <input className={cn(field, className)} {...p} />;
}
export function Select({ className, ...p }: SelectHTMLAttributes<HTMLSelectElement>) {
  return <select className={cn(field, "pr-7", className)} {...p} />;
}
export function Label({ children, htmlFor, hint }: { children: ReactNode; htmlFor?: string; hint?: ReactNode }) {
  return (
    <label htmlFor={htmlFor} className="flex flex-col gap-0.5 text-xs text-fg-muted">
      <span>{children}</span>
      {hint && <span className="text-fg-subtle">{hint}</span>}
    </label>
  );
}

export function Section({ title, right, children, className }: { title?: ReactNode; right?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={cn("border border-border rounded-lg overflow-hidden min-w-0", className)}>
      {title && (
        <div className="px-4 py-2.5 border-b border-border bg-panel flex items-center gap-3">
          <div className="font-semibold">{title}</div>
          <div className="flex-1" />
          {right}
        </div>
      )}
      {children}
    </section>
  );
}

export function Pill({ children, className }: { children: ReactNode; className?: string }) {
  return <span className={cn("text-xs border border-border rounded-full px-2 py-px text-fg-muted", className)}>{children}</span>;
}

export function Alert({ kind = "bad", children }: { kind?: "bad" | "warn" | "info"; children: ReactNode }) {
  const c = kind === "bad" ? "border-bad/50 text-bad" : kind === "warn" ? "border-warn/50 text-warn" : "border-accent/50 text-fg";
  return <div className={cn("border rounded-md px-3 py-2 text-[13px] bg-panel", c)}>{children}</div>;
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="px-4 py-6 text-[13px] text-fg-muted">{children}</div>;
}
