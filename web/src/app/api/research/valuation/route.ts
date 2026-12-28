import { NextRequest, NextResponse } from "next/server";
import { readValuationSidecar } from "@/lib/valuation/store";
import { eq, and, desc } from "drizzle-orm";
import { getDb } from "@/db";
import { valuationRuns } from "@/db/schema";
import { getReportsByTicker, validTicker } from "@/lib/report-store";

export const dynamic = "force-dynamic";

/**
 * GET /api/research/valuation?ticker=CSL.AX[&date=YYYY-MM-DD]
 * Returns the valuation sidecar (code model + LLM IV + divergence) for a report.
 * Defaults to the latest report date for the ticker.
 */
export async function GET(req: NextRequest) {
  const ticker = req.nextUrl.searchParams.get("ticker")?.trim().toUpperCase();
  let date = req.nextUrl.searchParams.get("date");
  if (!validTicker(ticker)) return NextResponse.json({ error: "Valid ticker required" }, { status: 400 });
  const runId = req.nextUrl.searchParams.get("run");
  if (runId) {
    const row = (await getDb().select().from(valuationRuns).where(and(eq(valuationRuns.id, runId), eq(valuationRuns.ticker, ticker))).limit(1))[0];
    if (!row) return NextResponse.json({ error: "Revision unavailable" }, {status:404});
    const { markdown, replayJson, sidecarJson, ...identity } = row;
    return NextResponse.json({ ...identity, markdown, replay: replayJson && JSON.parse(replayJson), sidecar: sidecarJson && JSON.parse(sidecarJson) });
  }
  if (req.nextUrl.searchParams.get("revisions") === "1") {
    return NextResponse.json(await getDb().select({ id: valuationRuns.id, parentId: valuationRuns.parentId, reportDate: valuationRuns.reportDate,
      createdAt: valuationRuns.createdAt, modelVersion: valuationRuns.modelVersion }).from(valuationRuns)
      .where(eq(valuationRuns.ticker,ticker)).orderBy(desc(valuationRuns.reportDate),desc(valuationRuns.createdAt)));
  }

  if (!date) {
    const reports = getReportsByTicker(ticker);
    date = (reports[0]?.frontmatter.reportDate as string | undefined) ?? reports[0]?.frontmatter.date ?? null;
    if (typeof date !== "string") {
      // derive from filepath basename if frontmatter date missing
      const fp = reports[0]?.filePath ?? "";
      const m = fp.match(/(\d{4}-\d{2}-\d{2})\.md$/);
      date = m ? m[1] : null;
    }
  }
  if (!date) return NextResponse.json({ error: "no report date found" }, { status: 404 });

  const sidecar = await readValuationSidecar(ticker, date);
  if (!sidecar) return NextResponse.json({ error: "no valuation sidecar for this report" }, { status: 404 });
  return NextResponse.json(sidecar);
}
