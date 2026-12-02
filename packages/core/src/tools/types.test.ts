import { describe, expect, it } from "vitest";
import { z } from "zod";
import { GeoUnavailableError } from "../geo/types.js";
import type { Services } from "../services/types.js";
import { runTool, ToolError, type ToolContext, type ToolDef } from "./types.js";

// These tests never reach a service.
const ctx: ToolContext = { services: {} as Services, actor: { kind: "person", label: "Test" } };

function tool(run: ToolDef["run"]): ToolDef {
  return {
    name: "echo",
    title: "Echo",
    description: "Returns its input.",
    input: z.object({ text: z.string().min(1) }),
    mutates: false,
    rest: { method: "POST", path: "/echo" },
    run,
  };
}

describe("runTool", () => {
  it("runs the tool with the parsed input and the context", async () => {
    const seen: unknown[] = [];
    const echo = tool(async (c, input) => {
      seen.push(c.actor.label);
      return input;
    });
    // Unknown keys are stripped by the schema before the tool sees them.
    const outcome = await runTool([echo], "echo", { text: "hi", extra: 1 }, ctx);
    expect(outcome).toEqual({ ok: true, result: { text: "hi" } });
    expect(seen).toEqual(["Test"]);
  });

  it("answers not_found for an unknown tool", async () => {
    const outcome = await runTool([tool(async () => null)], "nope", {}, ctx);
    expect(outcome).toMatchObject({ ok: false, error: { code: "not_found" } });
  });

  it("answers invalid_input with the zod issues, without running the tool", async () => {
    let ran = false;
    const echo = tool(async () => {
      ran = true;
    });
    const outcome = await runTool([echo], "echo", { text: "" }, ctx);
    expect(ran).toBe(false);
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.error.code).toBe("invalid_input");
    expect(outcome.error.details).toEqual([
      expect.objectContaining({ path: ["text"], code: "too_small" }),
    ]);
  });

  it("passes a ToolError's code, message and details through", async () => {
    const echo = tool(async () => {
      throw new ToolError("conflict", "A later change touched this itinerary.", { changeId: "c1" });
    });
    const outcome = await runTool([echo], "echo", { text: "x" }, ctx);
    expect(outcome).toEqual({
      ok: false,
      error: { code: "conflict", message: "A later change touched this itinerary.", details: { changeId: "c1" } },
    });
  });

  it("leaves details out when a ToolError has none", async () => {
    const echo = tool(async () => {
      throw new ToolError("not_found", "No such stop.");
    });
    const outcome = await runTool([echo], "echo", { text: "x" }, ctx);
    expect(outcome).toEqual({ ok: false, error: { code: "not_found", message: "No such stop." } });
  });

  it("maps GeoUnavailableError to unavailable", async () => {
    const echo = tool(async () => {
      throw new GeoUnavailableError("No routing provider is configured.");
    });
    const outcome = await runTool([echo], "echo", { text: "x" }, ctx);
    expect(outcome).toEqual({
      ok: false,
      error: { code: "unavailable", message: "No routing provider is configured." },
    });
  });

  it("hides anything else behind a generic internal error", async () => {
    const echo = tool(async () => {
      throw new Error("SQLITE_BUSY at /app/secret/path.ts:12");
    });
    const outcome = await runTool([echo], "echo", { text: "x" }, ctx);
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.error.code).toBe("internal");
    expect(outcome.error.message).not.toMatch(/SQLITE|secret|\.ts/);
    expect(outcome.error).not.toHaveProperty("details");
  });

  it("hands an unexpected error to onError, and only that kind", async () => {
    const seen: Array<[string, unknown]> = [];
    const onError = (name: string, error: unknown) => void seen.push([name, error]);
    const boom = new Error("SQLITE_BUSY");
    const crash = tool(async () => {
      throw boom;
    });
    const expected = tool(async () => {
      throw new ToolError("not_found", "No such stop.");
    });
    const geo = tool(async () => {
      throw new GeoUnavailableError("off");
    });

    const outcome = await runTool([crash], "echo", { text: "x" }, { ...ctx, onError });
    expect(outcome).toMatchObject({ ok: false, error: { code: "internal" } });
    await runTool([expected], "echo", { text: "x" }, { ...ctx, onError });
    await runTool([geo], "echo", { text: "x" }, { ...ctx, onError });
    await runTool([crash], "echo", { text: "" }, { ...ctx, onError });
    expect(seen).toEqual([["echo", boom]]);
  });

  it("still answers internal when onError itself throws", async () => {
    const crash = tool(async () => {
      throw new Error("boom");
    });
    const onError = () => {
      throw new Error("the logger is broken");
    };
    const outcome = await runTool([crash], "echo", { text: "x" }, { ...ctx, onError });
    expect(outcome).toMatchObject({ ok: false, error: { code: "internal" } });
  });
});
