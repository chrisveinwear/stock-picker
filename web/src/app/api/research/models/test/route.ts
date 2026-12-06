import { testCommentaryModel } from "@/lib/ai/commentary";
import type { CommentaryOptions } from "@/app/research/model-options";

/** Run one tiny prompt against the selected commentary model and return the raw outcome. */
export async function POST(req: Request) {
  const body = await req.json().catch(() => null) as Partial<CommentaryOptions> | null;
  if (typeof body?.model !== "string" || !body.model) {
    return Response.json({ error: "model is required" }, { status: 400 });
  }
  const options: CommentaryOptions = {
    model: body.model,
    allowPaid: body.allowPaid === true,
    capUsd: typeof body.capUsd === "number" && Number.isFinite(body.capUsd) ? body.capUsd : 0,
  };
  return Response.json(await testCommentaryModel(options), { headers: { "Cache-Control": "no-store" } });
}
