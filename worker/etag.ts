/** Composite ETag: the upstream ETags of several GitHub calls, packed into one opaque quoted value. */
const MAX = 1024;
/** RFC 9110 entity-tag: anything else would make Headers.set throw upstream. */
const TAG = /^(?:W\/)?"[\x21\x23-\x7e]*"$/;
const RE = /^(?:W\/)?"([A-Za-z0-9+/]+=*)"$/; // Cloudflare may weaken the ETag when it compresses, so accept W/

/** Undefined when a part has no ETag or the result would exceed 1 KB: the response then goes out without one. */
export function encodeEtag(parts: (string | null | undefined)[]): string | undefined {
  if (!parts.every((p) => p)) return undefined;
  const v = `"${btoa(JSON.stringify(parts))}"`;
  return v.length <= MAX ? v : undefined;
}

/** The upstream ETags, or undefined for anything that is not a composite of exactly `n` parts. */
export function decodeEtag(header: string | undefined, n: number): string[] | undefined {
  const m = header && header.length <= MAX ? RE.exec(header.trim()) : null;
  if (!m) return undefined;
  try {
    const parts: unknown = JSON.parse(atob(m[1]!));
    return Array.isArray(parts) && parts.length === n && parts.every((p) => typeof p === "string" && TAG.test(p)) ? (parts as string[]) : undefined;
  } catch {
    return undefined;
  }
}
