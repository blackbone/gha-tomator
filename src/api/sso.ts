/** Parses GitHub's `X-GitHub-SSO` header: `required; url=<authorize url>` or `partial-results; organizations=<id>,<id>`. */
export function parseSso(h: string | null | undefined): { url?: string; orgs?: string[] } {
  const url = h?.match(/\burl=([^;\s]+)/)?.[1];
  const orgs = h?.match(/\borganizations=([^;\s]+)/)?.[1]?.split(",").filter(Boolean);
  return { ...(url && { url }), ...(orgs?.length && { orgs }) };
}

/** Where a user starts a SAML SSO session for an org when GitHub gave no authorize URL. */
export const orgSsoUrl = (login: string) => `https://github.com/orgs/${encodeURIComponent(login)}/sso`;
