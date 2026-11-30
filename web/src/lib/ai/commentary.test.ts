import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { commentary, modelCatalog } from "./commentary";
import { defaults } from "@/app/research/model-options";

const paid = { id: "flash", name: "Flash", type: "chat", recommended_api: "chat-completions",
  cost: { text: { input: { price: 0.2 }, output: { price: 0.6 } } } };
const send = vi.fn();

beforeEach(() => {
  vi.stubEnv("OPENCODE_API_KEY", "test");
  vi.stubEnv("OPENCODE_BIN", "/nonexistent/opencode");
  send.mockReset();
  vi.stubGlobal("fetch", async (url: string, options: RequestInit) => {
    if (url.endsWith("/models")) return Response.json({ data: [paid] });
    if (url.endsWith("/tags")) return Response.json({ models: [{ name: "another:latest" }, { name: "qwen3:4b" }, { name: "remote" }] });
    if (url.endsWith("/show")) return Response.json({ capabilities: ["completion"], remote_host: String(options.body).includes("remote") ? "remote" : undefined });
    send(url, JSON.parse(String(options.body)));
    return Response.json({ message: { content: "Local summary" }, choices: [{ message: { content: "Paid summary" } }] });
  });
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

describe("research commentary", () => {
  it("prefers the installed Qwen 4B tag and excludes cloud-backed Ollama tags", async () => {
    const { models } = await modelCatalog();
    expect(models[0].id).toBe("ollama/qwen3:4b");
    expect(models.map(m => m.id)).not.toContain("ollama/remote");
    expect(await commentary(defaults, "Report")).toEqual({ model: models[0].id, text: "Local summary" });
    expect(send.mock.calls[0][1].think).toBe(false);
  });
  it("archives only the four final paragraphs from the local GOLD writer", async () => {
    const discover = globalThis.fetch;
    const thesis = { valuation: "The cost anchor is unchanged.", marketEvidence: "ETF demand supports the premium.",
      changes: "Real yields rose.", outlook: "Weaker demand would weigh on the thesis." };
    vi.stubGlobal("fetch", (url: string, options: RequestInit) => {
      if (!url.endsWith("/api/chat")) return discover(url, options);
      expect(JSON.parse(String(options.body)).format.required).toEqual(Object.keys(thesis));
      return Promise.resolve(Response.json({ message: { content: "draft</think>" + JSON.stringify(thesis) } }));
    });
    expect(await commentary({ ...defaults, model: "ollama/qwen3:4b" }, "Report", "gold"))
      .toEqual({ model: "ollama/qwen3:4b", text: Object.values(thesis).join("\n\n") });
  });

  it("uses a free hosted model for unattended refreshes without probing Ollama", async () => {
    const dir = await mkdtemp(join(tmpdir(), "opencode-test-"));
    try {
      const cli = join(dir, "opencode");
      await writeFile(cli, `#!/bin/sh
if [ "$1" = models ]; then
  echo opencode/example-free
else
  echo '{"type":"text","part":{"text":"Hosted summary"}}'
fi
`, { mode: 0o700 });
      vi.stubEnv("OPENCODE_BIN", cli);
      const free = { ...paid, id: "example-free", cost: { text: { input: { price: 0 }, output: { price: 0 } } } };
      const fetchCatalog = vi.fn(async () => Response.json({ data: [paid, free] }));
      vi.stubGlobal("fetch", fetchCatalog);
      expect(await commentary({ ...defaults, model: "auto-online" }, "Report"))
        .toEqual({ model: "opencode/example-free", text: "Hosted summary" });
      expect(fetchCatalog).toHaveBeenCalledTimes(1);
      expect(fetchCatalog).toHaveBeenCalledWith("https://opencode.ai/inference/v1/models", expect.anything());
    } finally { await rm(dir, { recursive: true, force: true }); }
  });
  it("skips unattended commentary when only paid cloud models are available", async () => {
    expect(await commentary({ model: "auto-online", allowPaid: true, capUsd: 1 }, "Report")).toHaveProperty("status");
    expect(send).not.toHaveBeenCalled();
  });
  it("records the local model and Ollama's memory requirement after a load failure", async () => {
    const discover = globalThis.fetch;
    const reason = "model requires 18.8 GiB but only 4.8 GiB are available";
    vi.stubGlobal("fetch", (url: string, options: RequestInit) => url.endsWith("/api/chat")
      ? Promise.resolve(Response.json({ error: reason }, { status: 500 }))
      : discover(url, options));
    const result = await commentary({ ...defaults, model: "ollama/qwen3:4b" }, "Report");
    expect(result.status).toContain("qwen3:4b: " + reason);
  });
  it.each([[false, 1], [true, 0], [true, 0.00001], [true, NaN]] as const)("blocks paid inference for opt-in %s and cap %s", async (allowPaid, capUsd) => {
    expect(await commentary({ model: "opencode/flash", allowPaid, capUsd }, "Report")).toHaveProperty("status");
    expect(send).not.toHaveBeenCalled();
  });
  it("makes one output-limited paid request with consent and a sufficient cap", async () => {
    const result = await commentary({ model: "opencode/flash", allowPaid: true, capUsd: 0.01 }, "Report");
    expect(result.model).toBe("opencode/flash");
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][1].max_tokens).toBe(768);
  });
  it("keeps Auto free when every local model fails, even with paid enabled", async () => {
    send.mockImplementation(() => { throw new Error("offline"); });
    expect(await commentary({ ...defaults, capUsd: 1, allowPaid: true }, "Report")).toHaveProperty("status");
    expect(send.mock.calls.every(([url]) => url.endsWith("/api/chat"))).toBe(true);
  });
});
