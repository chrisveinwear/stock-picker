import { desc } from "drizzle-orm";
import type { getDb } from "@/db";
import { researchReports } from "@/db/schema";

/**
 * Best display name per ticker, taken from the latest research report.
 *
 * Holdings synced from Sharesight carry its broker-style names, which are
 * title-cased and truncated ("Domino Pizza Enterpr", "Csl Limited",
 * "Unibailrodawestfield"). Reports use the issuer's own name from the quote
 * source, so prefer those for display and fall back to the stored name.
 */
export async function reportCompanyNames(db: ReturnType<typeof getDb>): Promise<Map<string, string>> {
  const rows = await db.select({ ticker: researchReports.ticker, companyName: researchReports.companyName })
    .from(researchReports)
    .orderBy(desc(researchReports.reportDate));
  const names = new Map<string, string>();
  for (const r of rows) {
    if (r.companyName && !names.has(r.ticker)) names.set(r.ticker, r.companyName);
  }
  return names;
}
