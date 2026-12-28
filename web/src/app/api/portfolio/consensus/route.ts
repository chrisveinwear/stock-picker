import { NextResponse } from "next/server";
import { getPortfolioConsensus } from "@/lib/portfolio-consensus";

export const dynamic = "force-dynamic";

export type { PortfolioConsensus } from "@/lib/portfolio-consensus";

export async function GET() {
  try {
    return NextResponse.json(await getPortfolioConsensus());
  } catch (err) {
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
