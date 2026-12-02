import type { FastifyReply, FastifyRequest } from "fastify";
import fp from "fastify-plugin";

declare module "fastify" {
  interface FastifyInstance {
    /** preHandler for protected routes: requires the shared bearer token. */
    requireAuth: (req: FastifyRequest, reply: FastifyReply) => Promise<void>;
  }
}

export interface AuthOptions {
  /** The shared bearer token (API_AUTH_TOKEN). Unset: everything is open. */
  token: string | undefined;
}

/**
 * One shared bearer token for the two people using the app. Routes opt in
 * with the `requireAuth` preHandler, so health and the API docs stay public.
 * Without a token the API is open, which keeps local development simple; the
 * warning makes sure nobody runs it like that on a network by accident.
 */
export const authPlugin = fp<AuthOptions>(async (fastify, opts) => {
  if (!opts.token) {
    fastify.log.warn(
      "API_AUTH_TOKEN is not set: API routes are OPEN. Set it to require a bearer token.",
    );
  }

  fastify.decorate("requireAuth", async (req: FastifyRequest, reply: FastifyReply) => {
    if (!opts.token) return;
    const header = req.headers.authorization;
    const provided = header?.startsWith("Bearer ") ? header.slice("Bearer ".length) : undefined;
    if (provided === opts.token) return;
    reply.code(401).send({ error: "Unauthorized" });
  });
});
