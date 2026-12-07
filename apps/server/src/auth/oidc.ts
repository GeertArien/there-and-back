// Signing in with OpenID Connect (decision 51), with panva's openid-client:
// discovery, the authorization code flow with PKCE, state and nonce, and
// the userinfo endpoint (Authelia leaves profile and group claims out of
// the ID token by default, so they are read from userinfo too).
import * as client from "openid-client";
import type { SignInClaims } from "@there-and-back/core";
import type { OidcConfig } from "../config.js";

export const SCOPES = "openid profile email groups";
/** How long a started sign-in may take before it is forgotten. */
export const PENDING_TTL_MS = 10 * 60 * 1000;
const PENDING_MAX = 500;

interface Pending {
  verifier: string;
  nonce: string;
  returnTo: string;
  expires: number;
}

/** Why a sign-in did not complete; `message` is for people and never holds a secret. */
export class SignInError extends Error {
  override name = "SignInError";
  constructor(
    readonly kind: "expired" | "provider" | "failed" | "no_access",
    message: string,
  ) {
    super(message);
  }
}

/** A path on this app to go back to after signing in; anything else is "/". */
export function safeReturnTo(value: unknown): string {
  if (typeof value !== "string" || !value.startsWith("/") || value.startsWith("//") || value.includes("\\")) return "/";
  return value.slice(0, 2000);
}

function stringClaim(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/** The groups claim as a list, whether the provider sends an array or one string. */
export function groupsOf(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((g): g is string => typeof g === "string");
  if (typeof value === "string") return [value];
  return [];
}

export class OidcClient {
  private configuration: Promise<client.Configuration> | null = null;
  /** Sign-ins under way, by state. In memory: a restart in between means "try again". */
  private readonly pending = new Map<string, Pending>();
  readonly redirectUri: string;

  constructor(
    private readonly config: OidcConfig,
    private readonly log: { warn: (msg: string) => void } = console,
  ) {
    this.redirectUri = `${config.appUrl}/api/auth/callback`;
  }

  /**
   * Discovery, once; a failure is not kept, so the next sign-in tries again
   * (the server starts even while the identity provider is down).
   */
  private discover(): Promise<client.Configuration> {
    if (!this.configuration) {
      const issuer = new URL(this.config.issuerUrl);
      const insecure = issuer.protocol === "http:";
      if (insecure) this.log.warn(`OIDC_ISSUER_URL uses plain http (${issuer.host}); use https outside of tests.`);
      this.configuration = client
        // client_secret_basic: the method Authelia expects unless told otherwise.
        .discovery(
          issuer,
          this.config.clientId,
          undefined,
          client.ClientSecretBasic(this.config.clientSecret),
          insecure ? { execute: [client.allowInsecureRequests] } : undefined,
        )
        .catch((err: unknown) => {
          this.configuration = null;
          throw err;
        });
    }
    return this.configuration;
  }

  /** Starts a sign-in: the provider's authorization URL and the state to bind to the browser. */
  async start(returnTo: string): Promise<{ url: string; state: string }> {
    const config = await this.discover();
    this.sweep();
    const verifier = client.randomPKCECodeVerifier();
    const state = client.randomState();
    const nonce = client.randomNonce();
    this.pending.set(state, { verifier, nonce, returnTo: safeReturnTo(returnTo), expires: Date.now() + PENDING_TTL_MS });
    const url = client.buildAuthorizationUrl(config, {
      redirect_uri: this.redirectUri,
      scope: SCOPES,
      state,
      nonce,
      code_challenge: await client.calculatePKCECodeChallenge(verifier),
      code_challenge_method: "S256",
    });
    return { url: url.href, state };
  }

  /**
   * Finishes a sign-in from the callback URL. `boundState` is the state from
   * the browser's cookie: it must be the one in the URL, so a sign-in
   * started in one browser cannot be completed in another (login CSRF).
   * Checks state, nonce, PKCE and the ID token (openid-client), then reads
   * userinfo and the allowed group.
   */
  async finish(callbackUrl: URL, boundState: string | undefined): Promise<{ claims: SignInClaims; returnTo: string }> {
    const state = callbackUrl.searchParams.get("state");
    const providerError = callbackUrl.searchParams.get("error");
    const pending = state ? this.pending.get(state) : undefined;
    if (state) this.pending.delete(state);
    if (providerError) {
      const description = callbackUrl.searchParams.get("error_description");
      throw new SignInError("provider", `The sign-in service answered: ${description ?? providerError}.`);
    }
    if (!state || !pending || state !== boundState || pending.expires < Date.now()) {
      throw new SignInError("expired", "This sign-in has expired or was started in another browser. Please start again.");
    }

    const config = await this.discover();
    let claims: Record<string, unknown>;
    try {
      const tokens = await client.authorizationCodeGrant(config, callbackUrl, {
        pkceCodeVerifier: pending.verifier,
        expectedState: state,
        expectedNonce: pending.nonce,
        idTokenExpected: true,
      });
      const idClaims = tokens.claims();
      if (!idClaims) throw new Error("No ID token.");
      claims = { ...idClaims };
      if (config.serverMetadata().userinfo_endpoint) {
        const info = await client.fetchUserInfo(config, tokens.access_token, idClaims.sub);
        claims = { ...claims, ...info };
      }
    } catch (err) {
      // The reason goes to the log; a person sees one plain sentence.
      this.log.warn(`OIDC sign-in failed: ${(err as Error).message}`);
      throw new SignInError("failed", "Signing in did not work. Please try again.");
    }

    const subject = stringClaim(claims.sub)!;
    const username = stringClaim(claims.preferred_username) ?? subject;
    const groups = groupsOf(claims.groups);
    if (this.config.allowedGroup && !groups.includes(this.config.allowedGroup)) {
      throw new SignInError("no_access", `Your account (${username}) does not have access to this app.`);
    }
    return {
      returnTo: pending.returnTo,
      claims: {
        issuer: config.serverMetadata().issuer,
        subject,
        username,
        displayName: stringClaim(claims.name) ?? username,
        email: stringClaim(claims.email),
        groups,
      },
    };
  }

  private sweep(): void {
    const now = Date.now();
    for (const [state, p] of this.pending) if (p.expires < now) this.pending.delete(state);
    // A flood of unfinished sign-ins must not grow memory without end.
    while (this.pending.size >= PENDING_MAX) this.pending.delete(this.pending.keys().next().value!);
  }
}
