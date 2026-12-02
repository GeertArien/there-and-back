/** Server configuration, read once from the environment (see .env.example). */
export interface ServerConfig {
  port: number;
  host: string;
  /** The shared bearer token. Unset: the API is open (local development). */
  authToken: string | undefined;
  /** Where the built web app lives; unset means apps/web/dist. */
  webDistPath: string | undefined;
  isProduction: boolean;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  return {
    port: Number(env.PORT ?? 3000),
    host: env.HOST ?? "0.0.0.0",
    // An empty value (compose passes "" when the variable is unset) means unset.
    authToken: env.API_AUTH_TOKEN || undefined,
    webDistPath: env.WEB_DIST_PATH || undefined,
    isProduction: env.NODE_ENV === "production",
  };
}
