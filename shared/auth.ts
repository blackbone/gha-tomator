/** `/?error=<code>` values the Worker sends after a failed `/auth/callback`. */
export const SIGN_IN_ERRORS = ["state", "denied", "exchange", "user"] as const;
export type SignInError = (typeof SIGN_IN_ERRORS)[number];

/** Same-origin path or "/": blocks `//host` and `/\host`, which browsers treat as another origin. */
export const safeBack = (b?: string | null) => (b && b.startsWith("/") && !b.startsWith("//") && !b.startsWith("/\\") ? b : "/");

/** Where a failed sign-in lands: the sign-in screen with the code, keeping the page to return to. */
export const signInErrorUrl = (code: SignInError, back?: string | null) => {
  const b = safeBack(back);
  return `/?${new URLSearchParams(b === "/" ? { error: code } : { error: code, back: b })}`;
};
