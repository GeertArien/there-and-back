import { Store } from "./store";

/**
 * How this server knows who is using it (decision 51): "single-user" (a
 * shared token and the name typed on this device, as before) or "oidc"
 * (people sign in; the server knows their name). "unknown" until
 * `/api/auth/me` has answered.
 */
export type AuthMode = "unknown" | "single-user" | "oidc";

export interface AuthUser {
  id: string;
  username: string;
  displayName: string;
  email: string | null;
  /** May change instance settings (Settings → AI). */
  isAdmin: boolean;
}

export interface AuthState {
  mode: AuthMode;
  /** The signed-in user; null when nobody is, and always in single-user mode. */
  user: AuthUser | null;
}

/** The header the server requires on changes made with the session cookie (CSRF). */
export const CSRF_HEADER = "X-Requested-By";
export const CSRF_VALUE = "there-and-back";

export class AuthStore extends Store<AuthState> {
  #loading: Promise<void> | null = null;

  constructor(initial: AuthState = { mode: "unknown", user: null }) {
    super(initial);
  }

  /**
   * Asks the server who is signed in. A server that cannot say (an older
   * one, or a network failure) is treated as single-user, which is how the
   * app always worked: its own requests then report what is wrong.
   */
  load(fetchFn: typeof fetch = (...args) => fetch(...args)): Promise<void> {
    this.#loading ??= (async () => {
      try {
        const response = await fetchFn("/api/auth/me", { headers: { [CSRF_HEADER]: CSRF_VALUE } });
        if (!response.ok) throw new Error(String(response.status));
        const me = (await response.json()) as { mode: "oidc" | "single-user"; user: AuthUser | null };
        this.setState({ mode: me.mode === "oidc" ? "oidc" : "single-user", user: me.user ?? null });
      } catch {
        if (this.state.mode === "unknown") this.setState({ mode: "single-user", user: null });
      } finally {
        this.#loading = null;
      }
    })();
    return this.#loading;
  }

  /** After signing out: the sign-in page shows. */
  signedOut(): void {
    this.setState({ user: null });
  }
}

export const authStore = new AuthStore();

/** Sends the browser to the server's sign-in, coming back to where it is now. */
export function signIn(location: Pick<Location, "pathname" | "search" | "assign"> = window.location): void {
  location.assign(`/api/auth/login?returnTo=${encodeURIComponent(location.pathname + location.search)}`);
}
