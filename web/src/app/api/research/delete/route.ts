import { NextRequest, NextResponse } from "next/server";
import path from "node:path";
import { queueReportExport, recoverReportExports, exportName } from "@/db/report-archive";
import { filesForTicker, validTicker } from "@/lib/report-store";
import { and, eq, inArray } from "drizzle-orm";
import { getDb } from "@/db";
import { VERIFIED_REPORT_SOURCE } from "@/lib/verified-report";
import { researchReports, valuationRuns, watchlist } from "@/db/schema";

export async function DELETE(req: NextRequest) {
  const { ticker } = await req.json() as { ticker: string };

  if (!validTicker(ticker)) {
    return NextResponse.json({ error: "ticker required" }, { status: 400 });
  }

  const db = getDb();
  const root = path.join(process.cwd(), "reports");
  db.transaction(tx => {
    for (const {filePath} of filesForTicker(ticker)) queueReportExport(db.$client, exportName(root,filePath), null);
    const seededTargets = tx.select({ buyBelow: researchReports.buyBelow, generatedBy: researchReports.generatedBy }).from(researchReports)
      .where(eq(researchReports.ticker, ticker)).all()
      .flatMap(row => row.buyBelow == null || row.generatedBy === VERIFIED_REPORT_SOURCE ? [] : [row.buyBelow]);
    if (seededTargets.length) tx.update(watchlist).set({ targetBuyPrice: null }).where(and(
      eq(watchlist.ticker, ticker), inArray(watchlist.targetBuyPrice, seededTargets),
    )).run();
    tx.delete(researchReports).where(eq(researchReports.ticker, ticker)).run();
    tx.delete(valuationRuns).where(eq(valuationRuns.ticker, ticker)).run();
  }, { behavior: "immediate" });
  recoverReportExports(db.$client, root);

  return NextResponse.json({ ok: true });
}
