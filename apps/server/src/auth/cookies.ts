// The two cookies of sign-in mode, read and written by hand: a cookie
// plugin would be a dependency for a dozen lines.

/** The browser session after signing in (an opaque random value). */
export const SESSION_COOKIE = "tab_session";
/** Binds a sign-in that is under way to the browser that started it. */
export const STATE_COOKIE = "tab_oidc_state";

/** The value of one cookie in a Cookie header, or undefined. */
export function readCookie(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() !== name) continue;
    const raw = part.slice(eq + 1).trim();
    try {
      return decodeURIComponent(raw);
    } catch {
      return raw;
    }
  }
  return undefined;
}

export interface CookieOptions {
  /** Seconds; 0 deletes the cookie. */
  maxAge: number;
  path?: string;
  /** Only over https: set when APP_URL is https. */
  secure: boolean;
}

/**
 * A Set-Cookie value: httpOnly (no script reads it) and SameSite=Lax (not
 * sent with cross-site POSTs, but still with the top-level redirect back
 * from the identity provider).
 */
export function cookie(name: string, value: string, options: CookieOptions): string {
  return [
    `${name}=${encodeURIComponent(value)}`,
    `Path=${options.path ?? "/"}`,
    `Max-Age=${Math.max(0, Math.floor(options.maxAge))}`,
    "HttpOnly",
    "SameSite=Lax",
    ...(options.secure ? ["Secure"] : []),
  ].join("; ");
}
