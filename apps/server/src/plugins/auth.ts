import type { FastifyReply, FastifyRequest } from "fastify";
import fp from "fastify-plugin";
import { SESSION_TTL_MS, TOKEN_PREFIX, type AccountService, type Actor, type UserRecord } from "@there-and-back/core";
import { SESSION_COOKIE, cookie, readCookie } from "../auth/cookies.js";

/** Single-user mode (the shared token, or nothing) or sign-in mode (OpenID Connect). */
export type AuthMode = "single-user" | "oidc";

/** How a request got in. */
export type AuthVia = "session" | "token" | "shared" | "open";

/**
 * The header the web app sends with every request. In sign-in mode a request
 * that changes something and comes in with the session cookie must carry it
 * (CSRF): a page on another site can make the browser send the cookie, but it
 * cannot add a custom header without a CORS preflight, which this server
 * never allows. Requests with a bearer token need none: a browser does not
 * add that header by itself.
 */
export const CSRF_HEADER = "x-requested-by";

declare module "fastify" {
  interface FastifyInstance {
    authMode: AuthMode;
    /** preHandler for protected routes: the shared token, a personal token or a session. */
    requireAuth: (req: FastifyRequest, reply: FastifyReply) => Promise<void>;
    /** Sign-in mode: a browser session only (managing personal tokens). Single-user mode: as requireAuth. */
    requireSession: (req: FastifyRequest, reply: FastifyReply) => Promise<void>;
    /** After requireAuth: instance settings are for admins in sign-in mode. */
    requireAdmin: (req: FastifyRequest, reply: FastifyReply) => Promise<void>;
  }
  interface FastifyRequest {
    /** The signed-in user (sign-in mode, after requireAuth); null otherwise. */
    user: UserRecord | null;
    authVia: AuthVia | null;
  }
}

export interface AuthOptions {
  /** The shared bearer token (API_AUTH_TOKEN), single-user mode only. Unset: everything is open. */
  token: string | undefined;
  /** Sign-in mode: the accounts, and whether cookies are Secure (APP_URL is https). */
  oidc?: { accounts: AccountService; secureCookies: boolean } | null;
}

const UNSAFE = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const unauthorized = (reply: FastifyReply) => reply.code(401).send({ error: "Unauthorized" });

function bearer(req: FastifyRequest): string | undefined {
  const header = req.headers.authorization;
  return header?.startsWith("Bearer ") ? header.slice("Bearer ".length).trim() : undefined;
}

/**
 * Who is calling. Single-user mode (decision 8): one shared bearer token for
 * the two people using the app, or an open API without one. Sign-in mode
 * (decision 51): a personal access token (`Authorization: Bearer tab_…`) or
 * the session cookie from signing in; the shared token is not accepted.
 * Routes opt in with `requireAuth`, so health and the API docs stay public.
 */
export const authPlugin = fp<AuthOptions>(async (fastify, opts) => {
  const mode: AuthMode = opts.oidc ? "oidc" : "single-user";
  fastify.decorate("authMode", mode);
  fastify.decorateRequest("user", null);
  fastify.decorateRequest("authVia", null);

  if (!opts.oidc && !opts.token) {
    fastify.log.warn("API_AUTH_TOKEN is not set: API routes are OPEN. Set it to require a bearer token.");
  }

  /** Sign-in mode: the user behind a personal token or the session cookie, or a reply already sent. */
  async function signedIn(req: FastifyRequest, reply: FastifyReply, allowToken: boolean): Promise<void> {
    const { accounts, secureCookies } = opts.oidc!;
    const token = bearer(req);
    if (token !== undefined) {
      if (!allowToken) {
        reply.code(403).send({ error: { code: "forbidden", message: "This needs a browser session; a personal token cannot be used here." } });
        return;
      }
      const user = token.startsWith(TOKEN_PREFIX) ? await accounts.resolveToken(token) : null;
      if (!user) return void unauthorized(reply);
      req.user = user;
      req.authVia = "token";
      return;
    }
    const value = readCookie(req.headers.cookie, SESSION_COOKIE);
    const session = value ? await accounts.resolveSession(value) : null;
    if (!session) return void unauthorized(reply);
    if (UNSAFE.has(req.method) && !req.headers[CSRF_HEADER]) {
      reply.code(403).send({
        error: { code: "forbidden", message: `A change made with the session cookie needs the ${CSRF_HEADER} header.` },
      });
      return;
    }
    req.user = session.user;
    req.authVia = "session";
    // The session slides: its cookie lives as long as the session does.
    reply.header("set-cookie", cookie(SESSION_COOKIE, value!, { maxAge: (session.expiresAt.getTime() - Date.now()) / 1000, secure: secureCookies }));
  }

  fastify.decorate("requireAuth", async (req: FastifyRequest, reply: FastifyReply) => {
    if (opts.oidc) return signedIn(req, reply, true);
    if (!opts.token) {
      req.authVia = "open";
      return;
    }
    if (bearer(req) === opts.token) {
      req.authVia = "shared";
      return;
    }
    unauthorized(reply);
  });

  fastify.decorate("requireSession", async (req: FastifyRequest, reply: FastifyReply) => {
    if (opts.oidc) return signedIn(req, reply, false);
    return fastify.requireAuth(req, reply);
  });

  fastify.decorate("requireAdmin", async (req: FastifyRequest, reply: FastifyReply) => {
    if (!opts.oidc) return;
    if (!req.user?.isAdmin) {
      reply.code(403).send({
        error: { code: "forbidden", message: "Only an admin of this app can change this. Ask whoever set it up." },
      });
    }
  });
});

/** How long a new session cookie lives, in seconds. */
export const SESSION_MAX_AGE = SESSION_TTL_MS / 1000;

/**
 * The actor for a request (decision 8, users since 51): the signed-in user
 * under their own name; in single-user mode the label the caller gives
 * (the web app's X-Actor), as before.
 */
export function actorFor(req: FastifyRequest, kind: Actor["kind"], singleUserLabel: () => string): Actor {
  if (req.user) {
    return { kind, label: kind === "person" ? req.user.displayName : singleUserLabel(), userId: req.user.id };
  }
  return { kind, label: singleUserLabel() };
}
