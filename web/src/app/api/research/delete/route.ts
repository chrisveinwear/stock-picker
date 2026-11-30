import { NextRequest, NextResponse } from "next/server";
import { changeReportFiles, filesForTicker, validTicker } from "@/lib/report-store";
import { eq } from "drizzle-orm";
import { getDb } from "@/db";
import { researchReports } from "@/db/schema";

export async function DELETE(req: NextRequest) {
  const { ticker } = await req.json() as { ticker: string };

  if (!validTicker(ticker)) {
    return NextResponse.json({ error: "ticker required" }, { status: 400 });
  }

  const db = getDb();
  const changes = filesForTicker(ticker).flatMap(({ filePath }) => [
    { path: filePath, content: null },
    { path: filePath.replace(/\.md$/, ".valuation.json"), content: null },
  ]);
  changeReportFiles(changes, publish => db.transaction(tx => {
    tx.delete(researchReports).where(eq(researchReports.ticker, ticker)).run();
    publish();
  }, { behavior: "immediate" }));

  return NextResponse.json({ ok: true });
}
