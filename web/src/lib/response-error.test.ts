import { describe, expect, it } from "vitest";
import { responseError } from "./response-error";

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

describe("responseError", () => {
  it("is null for a successful response", async () => {
    expect(await responseError(json(201, { id: 1 }))).toBeNull();
  });

  it("shows the route's own error for a rejected add", async () => {
    expect(await responseError(json(400, { error: "Ticker is required." }), "add this pick")).toBe("Ticker is required.");
    expect(await responseError(json(409, { error: "CBA.AX is already a pick." }), "add this pick")).toBe("CBA.AX is already a pick.");
  });

  it("falls back to the status when the body has no message", async () => {
    expect(await responseError(json(409, {}), "add this pick")).toBe("Could not add this pick: it already exists.");
    expect(await responseError(new Response("Unsupported", { status: 415 }), "add this pick")).toBe("Could not add this pick (HTTP 415).");
  });
});
