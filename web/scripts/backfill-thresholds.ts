/**
 * Clear alert thresholds on rows that cannot be verified against the report.
 * Run from web/ with --dry-run to preview changes.
 */
import { and, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { researchReports, watchlist } from "@/db/schema";
import { filesForTicker, readReport } from "@/lib/report-store";
import { trustedReportThresholds, VERIFIED_REPORT_SOURCE } from "@/lib/verified-report";

const dryRun = process.argv.includes("--dry-run");
async function main() {
  const db = getDb();
  const rows = await db.select().from(researchReports);
  let cleared = 0;
  for (const row of rows) {
    if (row.buyBelow == null && row.sellAbove == null) continue;
    const file = filesForTicker(row.ticker).find(f => f.date === row.reportDate);
    if (file && trustedReportThresholds(row, readReport(file.filePath)?.frontmatter, row.reportDate)) continue;
    console.log(`${dryRun ? "Would clear" : "Clearing"} thresholds for ${row.ticker} ${row.reportDate}`);
    if (!dryRun) db.transaction(tx => {
      if (row.buyBelow != null && row.generatedBy !== VERIFIED_REPORT_SOURCE) {
        tx.update(watchlist).set({ targetBuyPrice: null }).where(and(
          eq(watchlist.ticker, row.ticker), eq(watchlist.targetBuyPrice, row.buyBelow),
        )).run();
      }
      tx.update(researchReports).set({ buyBelow: null, sellAbove: null })
        .where(eq(researchReports.id, row.id)).run();
    });
    cleared++;
  }
  console.log(`${cleared} report threshold pair(s) ${dryRun ? "would be cleared" : "cleared"}.`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
