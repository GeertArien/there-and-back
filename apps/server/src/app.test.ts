import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "./app.js";
import { loadConfig } from "./config.js";

describe("server app", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp({
      config: { ...loadConfig({}), authToken: "test-token", isProduction: true },
    });
    // A stand-in for a real protected route, so the auth gate can be tested
    // before any exist.
    app.get("/api/protected", { preHandler: app.requireAuth }, async () => ({ ok: true }));
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  it("answers the health check without a token", async () => {
    const res = await app.inject({ method: "GET", url: "/api/health" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ status: "ok" });
    expect(res.json()).toHaveProperty("commit");
    expect(res.json()).toHaveProperty("buildDate");
    expect(res.json()).toHaveProperty("tag");
  });

  it("refuses a protected route without a token", async () => {
    const res = await app.inject({ method: "GET", url: "/api/protected" });
    expect(res.statusCode).toBe(401);
  });

  it("refuses a protected route with a wrong token", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/api/protected",
      headers: { authorization: "Bearer wrong" },
    });
    expect(res.statusCode).toBe(401);
  });

  it("allows a protected route with the right token", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/api/protected",
      headers: { authorization: "Bearer test-token" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true });
  });

  it("serves the OpenAPI document", async () => {
    const res = await app.inject({ method: "GET", url: "/docs/json" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      info: { title: "There & Back API" },
      components: { securitySchemes: { bearerAuth: { type: "http", scheme: "bearer" } } },
    });
  });
});

describe("server app without a token", () => {
  it("leaves protected routes open", async () => {
    const app = await buildApp({ config: { ...loadConfig({}), isProduction: true } });
    app.get("/api/protected", { preHandler: app.requireAuth }, async () => ({ ok: true }));
    const res = await app.inject({ method: "GET", url: "/api/protected" });
    expect(res.statusCode).toBe(200);
    await app.close();
  });
});
