import { parseRepo, type IssueRepo } from "@there-and-back/core";

/** Server configuration, read once from the environment (see .env.example). */
export interface ServerConfig {
  port: number;
  host: string;
  /**
   * The shared bearer token, single-user mode only. Unset: the API is open
   * (local development). Not accepted in sign-in mode.
   */
  authToken: string | undefined;
  /** Sign-in with OpenID Connect (decision 51); null means single-user mode. */
  oidc: OidcConfig | null;
  /** Where the built web app lives; unset means apps/web/dist. */
  webDistPath: string | undefined;
  isProduction: boolean;
  /**
   * FEATURE_REQUESTS_REPO (decision 54): the GitHub repository the assistant
   * files feature requests in, through a tool server's issue tools. Null: off.
   */
  featureRequestsRepo: IssueRepo | null;
}

export interface OidcConfig {
  /** OIDC_ISSUER_URL: the identity provider (Authelia), found by discovery. */
  issuerUrl: string;
  clientId: string;
  clientSecret: string;
  /** APP_URL without a trailing slash: the redirect URI is `${appUrl}/api/auth/callback`. */
  appUrl: string;
  /** OIDC_ALLOWED_GROUP: only people in this group may sign in. */
  allowedGroup: string | undefined;
  /** OIDC_ADMIN_GROUP: people in this group may change instance settings. Unset: the first user. */
  adminGroup: string | undefined;
}

/** A setting that is missing or wrong; the message names the variable. */
export class ConfigError extends Error {
  override name = "ConfigError";
}

/** An empty value (compose passes "" when the variable is unset) means unset. */
const value = (v: string | undefined) => (v && v.trim() ? v.trim() : undefined);

function oidcFrom(env: NodeJS.ProcessEnv): OidcConfig | null {
  const issuerUrl = value(env.OIDC_ISSUER_URL);
  if (!issuerUrl) return null;
  const need = (name: string) => {
    const v = value(env[name]);
    if (!v) throw new ConfigError(`${name} is required when OIDC_ISSUER_URL is set (sign-in mode).`);
    return v;
  };
  const appUrl = need("APP_URL").replace(/\/+$/, "");
  for (const [name, url] of [
    ["OIDC_ISSUER_URL", issuerUrl],
    ["APP_URL", appUrl],
  ] as const) {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      throw new ConfigError(`${name} is not a URL: ${url}`);
    }
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") throw new ConfigError(`${name} must be an http(s) URL.`);
  }
  return {
    issuerUrl,
    clientId: need("OIDC_CLIENT_ID"),
    clientSecret: need("OIDC_CLIENT_SECRET"),
    appUrl,
    allowedGroup: value(env.OIDC_ALLOWED_GROUP),
    adminGroup: value(env.OIDC_ADMIN_GROUP),
  };
}

function featureRequestsRepoFrom(env: NodeJS.ProcessEnv): IssueRepo | null {
  const raw = value(env.FEATURE_REQUESTS_REPO);
  if (!raw) return null;
  const repo = parseRepo(raw);
  if (!repo) throw new ConfigError(`FEATURE_REQUESTS_REPO must be a GitHub repository as owner/name, e.g. octo-org/there-and-back; got: ${raw}`);
  return repo;
}

/** Throws a ConfigError for an incomplete sign-in setup or a malformed FEATURE_REQUESTS_REPO. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  return {
    port: Number(env.PORT ?? 3000),
    host: env.HOST ?? "0.0.0.0",
    authToken: env.API_AUTH_TOKEN || undefined,
    oidc: oidcFrom(env),
    webDistPath: env.WEB_DIST_PATH || undefined,
    isProduction: env.NODE_ENV === "production",
    featureRequestsRepo: featureRequestsRepoFrom(env),
  };
}

/** The start-up line about sign-in, like the geo and AI lines: no secrets. */
export function describeAuth(config: ServerConfig): string {
  if (config.oidc) {
    const host = new URL(config.oidc.issuerUrl).host;
    const groups = [
      config.oidc.allowedGroup ? `allowed group ${config.oidc.allowedGroup}` : null,
      config.oidc.adminGroup ? `admin group ${config.oidc.adminGroup}` : "admin: first user",
    ].filter(Boolean);
    const ignored = config.authToken ? "; API_AUTH_TOKEN is set but not accepted in this mode" : "";
    return `auth: oidc (${host}; ${groups.join(", ")})${ignored}`;
  }
  return config.authToken ? "auth: shared token" : "auth: open (API_AUTH_TOKEN is not set)";
}

/** The start-up line about feature requests: on (and where to) or off. */
export function describeFeatureRequests(config: ServerConfig): string {
  const repo = config.featureRequestsRepo;
  return repo ? `feature requests: ${repo.owner}/${repo.repo}` : "feature requests: off";
}
