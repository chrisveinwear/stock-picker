import { NextResponse } from "next/server";
import { loadPortfolioReport } from "@/lib/portfolio-report-loader";

export const dynamic = "force-dynamic";

/** One report for the whole portfolio: prices with their age, returns, valuations and allocation. */
export async function GET() {
  try {
    return NextResponse.json(await loadPortfolioReport());
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
}
