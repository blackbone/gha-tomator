import { z } from "zod";

export const DispatchBody = z.object({
  workflow: z.union([z.number().int(), z.string().regex(/^[\w.-]+\.ya?ml$/)]),
  ref: z.string().min(1).max(255),
  inputs: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).refine((o) => Object.keys(o).length <= 25, "max 25 inputs"),
});
export type DispatchBody = z.infer<typeof DispatchBody>;
export type DispatchResult = { workflow_run_id: number | null; run_url?: string; html_url?: string };

export const PublishBody = z.object({
  /** Target branch: `ci`, the default branch or `release` (the server checks). */
  branch: z.string().regex(/^[\w.\/-]{1,255}$/).default("ci"),
  files: z.array(z.object({ path: z.string(), content: z.string().max(512_000).nullable() })).min(1).max(50),
  baseHead: z.string().regex(/^[0-9a-f]{40}([0-9a-f]{24})?$/),
  mode: z.enum(["commit", "pr"]),
  message: z.string().min(1).max(5000),
});
export type PublishBody = z.input<typeof PublishBody>;
export type PublishResult = { mode: "commit"; oid: string; url: string } | { mode: "pr"; url: string; number: number; branch: string };

export type CiFile = { branch: string; path: string; text: string; oid: string };
/** `baseHead`: ci HEAD; `heads`: HEAD of every existing writable branch (ci, default, release). */
export type CiTree = { baseHead: string | null; defaultBranch: string; heads?: Record<string, string>; files: CiFile[]; layout: string | null; skipped: string[] };
