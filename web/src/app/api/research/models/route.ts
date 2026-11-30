import { modelCatalog } from "@/lib/ai/commentary";

export async function GET() {
  return Response.json(await modelCatalog(), { headers: { "Cache-Control": "no-store" } });
}
