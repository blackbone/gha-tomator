import { ApiError, errorText } from "@/api/client";

export const ssoUrlOf = (e: unknown) => (e instanceof ApiError ? e.ssoUrl : undefined);

/** errorText plus GitHub's SAML SSO authorize link when the error carries one. */
export function ErrorText({ error }: { error: unknown }) {
  const url = ssoUrlOf(error);
  return (
    <>
      {errorText(error)}
      {url && <> · <a href={url} target="_blank" rel="noreferrer">Authorize ↗</a></>}
    </>
  );
}
