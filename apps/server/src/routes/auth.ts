import type { FastifyInstance, FastifyReply } from "fastify";
import { AccountError, userView, type AccountService } from "@there-and-back/core";
import { SESSION_COOKIE, STATE_COOKIE, cookie, readCookie } from "../auth/cookies.js";
import { PENDING_TTL_MS, SignInError, type OidcClient } from "../auth/oidc.js";
import { CSRF_HEADER, SESSION_MAX_AGE } from "../plugins/auth.js";

export interface AuthRouteOptions {
  /** Sign-in mode only; null in single-user mode, where only /auth/me exists. */
  oidc: {
    client: OidcClient;
    accounts: AccountService;
    appUrl: string;
    adminGroup: string | undefined;
  } | null;
}

const escape = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** A small, calm page for when signing in does not work (no app shell around it). */
function page(reply: FastifyReply, status: number, title: string, text: string) {
  return reply
    .code(status)
    .header("content-type", "text/html; charset=utf-8")
    .header("cache-control", "no-store")
    .send(
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">` +
        `<title>${escape(title)} · There &amp; Back</title>` +
        `<style>body{font-family:system-ui,sans-serif;max-width:32rem;margin:15vh auto;padding:0 1.25rem;line-height:1.5;color:#222}` +
        `@media (prefers-color-scheme:dark){body{background:#151515;color:#e8e8e8}a{color:#9cc3ff}}h1{font-weight:500}</style></head>` +
        `<body><h1>${escape(title)}</h1><p>${escape(text)}</p><p><a href="/">Back to There &amp; Back</a></p></body></html>`,
    );
}

/**
 * Sign-in over HTTP (decision 51). Thin routes, not tools (like Settings →
 * AI): no LLM can sign someone in or make a token.
 *
 * - `GET /auth/me`: the mode and the signed-in user (or null). Public.
 * - `GET /auth/login?returnTo=/path`: starts the authorization code flow.
 * - `GET /auth/callback`: where the identity provider sends the browser back.
 * - `POST /auth/logout`: ends the session.
 * - `GET|POST /me/tokens`, `DELETE /me/tokens/:id`: personal access tokens,
 *   with the browser session only (a token cannot make tokens).
 */
export async function authRoutes(fastify: FastifyInstance, options: AuthRouteOptions): Promise<void> {
  const tags = ["auth"];
  const userSchema = {
    type: ["object", "null"],
    properties: {
      id: { type: "string" },
      username: { type: "string" },
      displayName: { type: "string" },
      email: { type: ["string", "null"] },
      isAdmin: { type: "boolean", description: "May change instance settings (Settings → AI)." },
    },
    required: ["id", "username", "displayName", "email", "isAdmin"],
  } as const;

  fastify.get(
    "/auth/me",
    {
      schema: {
        operationId: "auth_me",
        summary: "Who is signed in",
        description:
          'The mode ("oidc": people sign in; "single-user": the shared token) and the signed-in user, or null when nobody is (always null in single-user mode).',
        tags,
        response: {
          200: {
            type: "object",
            properties: { mode: { type: "string", enum: ["oidc", "single-user"] }, user: userSchema },
            required: ["mode", "user"],
          },
        },
      },
    },
    async (req) => {
      if (!options.oidc) return { mode: "single-user", user: null };
      const value = readCookie(req.headers.cookie, SESSION_COOKIE);
      const session = value ? await options.oidc.accounts.resolveSession(value) : null;
      return { mode: "oidc", user: session ? userView(session.user) : null };
    },
  );

  const oidc = options.oidc;
  if (!oidc) return;
  const secure = oidc.appUrl.startsWith("https:");
  const hide = { hide: true } as const;

  fastify.get("/auth/login", { schema: hide }, async (req, reply) => {
    let started: { url: string; state: string };
    try {
      started = await oidc.client.start(String((req.query as { returnTo?: unknown }).returnTo ?? "/"));
    } catch (err) {
      req.log.error({ err }, "OIDC discovery failed");
      return page(reply, 503, "Sign-in is not available", "The sign-in service could not be reached. Please try again in a moment.");
    }
    return reply
      .header("set-cookie", cookie(STATE_COOKIE, started.state, { maxAge: PENDING_TTL_MS / 1000, path: "/api/auth", secure }))
      .header("cache-control", "no-store")
      .redirect(started.url, 302);
  });

  fastify.get("/auth/callback", { schema: hide }, async (req, reply) => {
    // The started sign-in is used up either way.
    const clearState = cookie(STATE_COOKIE, "", { maxAge: 0, path: "/api/auth", secure });
    try {
      const url = new URL(req.url, oidc.appUrl);
      const { claims, returnTo } = await oidc.client.finish(url, readCookie(req.headers.cookie, STATE_COOKIE));
      const { user } = await oidc.accounts.signIn(claims, { adminGroup: oidc.adminGroup });
      const session = await oidc.accounts.createSession(user.id);
      return reply
        .header("set-cookie", [
          clearState,
          cookie(SESSION_COOKIE, session.cookie, { maxAge: SESSION_MAX_AGE, secure }),
        ])
        .header("cache-control", "no-store")
        .redirect(returnTo, 302);
    } catch (err) {
      reply.header("set-cookie", clearState);
      if (err instanceof SignInError) {
        if (err.kind === "no_access") return page(reply, 403, "No access", `${err.message} Ask whoever runs it to add you.`);
        return page(reply, 400, "Sign-in did not work", err.message);
      }
      if (err instanceof AccountError) return page(reply, 403, "No access", err.message);
      req.log.error({ err }, "sign-in failed");
      return page(reply, 500, "Sign-in did not work", "Something went wrong while signing you in. Please try again.");
    }
  });

  const errorSchema = {
    type: "object",
    properties: { error: { type: "object", properties: { code: { type: "string" }, message: { type: "string" } }, required: ["code", "message"] } },
    required: ["error"],
  } as const;
  fastify.post(
    "/auth/logout",
    {
      schema: {
        operationId: "auth_logout",
        summary: "Sign out",
        description: `Ends the browser session. Needs the ${CSRF_HEADER} header when the session cookie is sent.`,
        tags,
        response: { 204: { type: "null" }, 403: errorSchema },
      },
    },
    async (req, reply) => {
      const value = readCookie(req.headers.cookie, SESSION_COOKIE);
      if (value && !req.headers[CSRF_HEADER]) {
        return reply.code(403).send({ error: { code: "forbidden", message: `Signing out needs the ${CSRF_HEADER} header.` } });
      }
      if (value) await oidc.accounts.deleteSession(value);
      return reply.header("set-cookie", cookie(SESSION_COOKIE, "", { maxAge: 0, secure })).code(204).send();
    },
  );

  // --- Personal access tokens ------------------------------------------------

  const tokenSchema = {
    type: "object",
    properties: {
      id: { type: "string" },
      name: { type: "string" },
      createdAt: { type: "string", format: "date-time" },
      lastUsedAt: { type: ["string", "null"], format: "date-time" },
    },
    required: ["id", "name", "createdAt", "lastUsedAt"],
  } as const;
  const security = [{ cookieAuth: [] }];

  fastify.get(
    "/me/tokens",
    {
      preHandler: fastify.requireSession,
      schema: {
        operationId: "list_access_tokens",
        summary: "Your personal access tokens",
        description: "Name, when made and when last used (to the minute). Never the token itself.",
        tags,
        security,
        response: { 200: { type: "object", properties: { tokens: { type: "array", items: tokenSchema } }, required: ["tokens"] } },
      },
    },
    async (req) => ({ tokens: await oidc.accounts.listTokens(req.user!.id) }),
  );

  fastify.post(
    "/me/tokens",
    {
      preHandler: fastify.requireSession,
      schema: {
        operationId: "create_access_token",
        summary: "Make a personal access token",
        description:
          "For an MCP client or a script: it acts as you and sees only your trips. `secret` (tab_…) is shown this once; only its hash is kept. Send it as `Authorization: Bearer <secret>`.",
        tags,
        security,
        body: {
          type: "object",
          additionalProperties: false,
          properties: { name: { type: "string", minLength: 1, maxLength: 80, description: "What uses it, e.g. Claude Desktop." } },
          required: ["name"],
        },
        response: {
          201: { type: "object", properties: { token: tokenSchema, secret: { type: "string" } }, required: ["token", "secret"] },
          400: errorSchema,
        },
      },
    },
    async (req, reply) => {
      try {
        const made = await oidc.accounts.createToken(req.user!.id, (req.body as { name: string }).name);
        return reply.code(201).send(made);
      } catch (err) {
        if (err instanceof AccountError) return reply.code(400).send({ error: { code: "invalid_input", message: err.message } });
        throw err;
      }
    },
  );

  fastify.delete(
    "/me/tokens/:id",
    {
      preHandler: fastify.requireSession,
      schema: {
        operationId: "revoke_access_token",
        summary: "Revoke a personal access token",
        description: "It stops working at once.",
        tags,
        security,
        params: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
        response: { 204: { type: "null" }, 404: errorSchema },
      },
    },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      if (!(await oidc.accounts.revokeToken(req.user!.id, id))) {
        return reply.code(404).send({ error: { code: "not_found", message: "You have no token with this id." } });
      }
      return reply.code(204).send();
    },
  );
}
