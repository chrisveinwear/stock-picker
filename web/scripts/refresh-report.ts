import type { RefreshTarget } from "@/lib/refresh-queue";
import { POST } from "@/app/api/research/generate/route";

export async function generate(target: RefreshTarget): Promise<{ ok: boolean; message: string }> {
  const ticker = target.ticker;

  const req = new Request("http://localhost/api/research/generate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      ticker, type: target.type, name: target.name ?? undefined,
      commentary: { model: "auto-online", allowPaid: false, capUsd: 0 },
    }),
  });

  const res = await POST(req as never);
  if (!res.ok) {
    const body = await res.text();
    const detail = res.headers.get("content-type")?.includes("application/json")
      ? (JSON.parse(body) as { error?: string }).error ?? body
      : body;
    return { ok: false, message: `HTTP ${res.status}: ${detail.slice(0, 1_000)}` };
  }
  if (!res.body) return { ok: false, message: `no response body (status ${res.status})` };

  const reader = res.body.getReader();
  const decoded = new TextDecoder();
  let buf = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoded.decode(value, { stream: true });
  }
  buf += decoded.decode();

  const err = buf.match(/__ERROR__:(.*)$/);
  if (err) return { ok: false, message: err[1].trim() };
  const doneMatch = buf.match(/__DONE__:(.*)$/);
  if (doneMatch) return { ok: true, message: buf.slice(0, doneMatch.index).trim() || doneMatch[1].trim() };
  return { ok: false, message: `no completion marker (${buf.length} chars streamed)` };
}
