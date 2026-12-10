/** `/?error=<code>` values the Worker sends after a failed `/auth/callback`. */
export const SIGN_IN_ERRORS = ["state", "denied", "exchange", "user"] as const;
export type SignInError = (typeof SIGN_IN_ERRORS)[number];

/** Same-origin path or "/": blocks `//host`, `/\host` and control chars (browsers strip tab/newline, turning `/\t/host` into `//host`). */
export const safeBack = (b?: string | null) => (b && /^\/(?![/\\])/.test(b) && !/[\x00-\x1f\x7f]/.test(b) ? b : "/");

/** Where a failed sign-in lands: the sign-in screen with the code, keeping the page to return to. */
export const signInErrorUrl = (code: SignInError, back?: string | null) => {
  const b = safeBack(back);
  return `/?${new URLSearchParams(b === "/" ? { error: code } : { error: code, back: b })}`;
};
