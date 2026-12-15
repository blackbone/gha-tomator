import { safeBack, type SignInError } from "./auth";

export const SIGN_IN_DESCRIPTION = "Checks, manual builds and the CI graph for your GitHub repositories.";
export const SIGN_IN_NOTICE = "Uses a GitHub App user token. It stays on the server, in an encrypted cookie, for at most 8 h.";

const MESSAGES: Record<SignInError, string> = {
  denied: "You cancelled on GitHub. Nothing was saved.",
  state: "The sign-in link expired (it's valid for 10 minutes) or was opened in another browser. Nothing was saved.",
  exchange: "GitHub didn't accept the sign-in. Nothing was saved.",
  user: "Signed in on GitHub, but your profile couldn't be loaded. Nothing was saved.",
};

/** Message for `/?error=<code>`; null when there is no error, a generic text for an unknown code. */
export const signInErrorText = (code: string | null) => (code === null ? null : Object.hasOwn(MESSAGES, code) ? MESSAGES[code as SignInError] : "Sign-in failed. Nothing was saved.");

/** `/auth/login` that returns here after sign-in; on the error screen, to the page the failed attempt started from. */
export function loginHref({ pathname, search }: { pathname: string; search: string }) {
  const q = new URLSearchParams(search);
  const back = q.has("error") ? safeBack(q.get("back")) : pathname + search;
  return `/auth/login?back=${encodeURIComponent(back)}`;
}
