/** `url` when the Worker there was built from `sha` (its /version.txt), else undefined: a lagging or unreachable preview never stands in for the commit. */
export async function confirmedPreview(url: string | undefined, sha: string, get: typeof fetch = fetch): Promise<string | undefined> {
  if (!url || !sha) return undefined;
  try {
    const r = await get(new URL("/version.txt", url), { cache: "no-store", signal: AbortSignal.timeout(10_000) });
    return r.ok && (await r.text()).trim() === sha ? url : undefined;
  } catch {
    return undefined;
  }
}

/** Vite plugin writing `sha` to the client build's /version.txt, which `confirmedPreview` reads; no SHA, no file. Typed structurally so the app tsconfig needn't load vite's Node types. */
export function versionPlugin(sha: string | undefined) {
  return {
    name: "version",
    applyToEnvironment: (env: { name: string }) => env.name === "client",
    generateBundle(this: { emitFile(file: { type: "asset"; fileName: string; source: string }): string }) {
      if (sha) this.emitFile({ type: "asset", fileName: "version.txt", source: sha });
    },
  };
}
