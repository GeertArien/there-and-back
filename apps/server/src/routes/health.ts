import type { FastifyInstance } from "fastify";
import { versionFromEnv } from "../version.js";

/**
 * Public liveness check for Docker and CI. It also names the running build,
 * so after an update you can see whether the new version started without
 * needing the token. Commit, date and tag are not secret.
 */
export async function healthRoutes(fastify: FastifyInstance): Promise<void> {
  const version = versionFromEnv();
  fastify.get(
    "/health",
    {
      schema: {
        description: "Liveness check and the running build (null values in a local build).",
        tags: ["system"],
        response: {
          200: {
            type: "object",
            properties: {
              status: { type: "string" },
              commit: { type: ["string", "null"] },
              buildDate: { type: ["string", "null"] },
              tag: { type: ["string", "null"] },
            },
            required: ["status", "commit", "buildDate", "tag"],
          },
        },
      },
    },
    async () => ({ status: "ok", ...version }),
  );
}
