import { NextRequest, NextResponse } from "next/server";
import { eq, and } from "drizzle-orm";
import { getDb } from "@/db";
import { portfolioHoldings, fundTransactions } from "@/db/schema";
import { reportCompanyNames } from "@/lib/display-name";

export async function GET() {
  const db = getDb();
  const items = await db.select().from(portfolioHoldings);
  const ledgerRows = await db.selectDistinct({ ticker: fundTransactions.ticker, account: fundTransactions.account }).from(fundTransactions);
  const ledgerKeys = new Set(ledgerRows.map((r) => `${r.ticker}|${r.account}`));
  const reportNames = await reportCompanyNames(db);
  const withLedgerFlag = items.map((h) => ({
    ...h,
    companyName: reportNames.get(h.ticker) ?? h.companyName,
    hasLedger: ledgerKeys.has(`${h.ticker}|${h.account}`),
  }));
  return NextResponse.json(withLedgerFlag);
}

export async function POST(req: NextRequest) {
  const db = getDb();
  const body = await req.json();
  const ticker = body.ticker?.trim().toUpperCase();
  if (!ticker) return NextResponse.json({ error: "ticker required" }, { status: 400 });
  // Managed funds (APIR codes like FSF0581AU) keep their ticker as-is; ASX stocks get .AX suffix
  const isApir = /^[A-Z]{3}\d{4}[A-Z]{2}$/.test(ticker);
  const normTicker = isApir ? ticker : ticker.includes(".") ? ticker : `${ticker}.AX`;
  const priceType = isApir ? "manual" : (body.priceType ?? "live");
  const account = body.account ?? (isApir ? "super" : "personal");

  // Ledger-backed holdings (e.g. FSF0581AU) derive units/avg cost from
  // fund_transactions — reject manual edits here so they can't be silently
  // clobbered; import a new statement into fund_transactions instead.
  const isLedgerBacked = (await db.select().from(fundTransactions)
    .where(and(eq(fundTransactions.ticker, normTicker), eq(fundTransactions.account, account)))
    .limit(1)).length > 0;
  if (isLedgerBacked) {
    return NextResponse.json(
      { error: `${normTicker} (${account}) is derived from a transaction ledger — import a new statement instead of editing it here.` },
      { status: 409 },
    );
  }

  const parsed = validateHoldingInput(body, account);
  if ("error" in parsed) return NextResponse.json({ error: parsed.error }, { status: 400 });
  const { shares, avgCost, manualPrice, companyName, sector, mode } = parsed;

  const existing = (await db.select().from(portfolioHoldings)
    .where(and(eq(portfolioHoldings.ticker, normTicker), eq(portfolioHoldings.account, account))).limit(1))[0];

  // An existing position must be explicitly combined or replaced — silently
  // overwriting units/avg cost on a second purchase destroys the cost base.
  if (existing && mode == null) {
    return NextResponse.json(
      { error: `${normTicker} is already held in this account (${existing.shares} units @ $${existing.avgCost.toFixed(4)}). Choose whether to add to it or replace it.`, existing: { shares: existing.shares, avgCost: existing.avgCost } },
      { status: 409 },
    );
  }

  const updatedAt = new Date().toISOString();
  if (existing && mode === "add") {
    const totalShares = existing.shares + shares;
    // Weighted average cost; an unknown (0) cost on either side keeps the known one.
    const totalCost = existing.avgCost * existing.shares + avgCost * shares;
    const knownShares = (existing.avgCost > 0 ? existing.shares : 0) + (avgCost > 0 ? shares : 0);
    const mergedAvg = knownShares > 0 ? totalCost / knownShares : 0;
    await db.update(portfolioHoldings)
      .set({ shares: totalShares, avgCost: mergedAvg, manualPrice: manualPrice ?? existing.manualPrice, updatedAt })
      .where(eq(portfolioHoldings.id, existing.id));
    return NextResponse.json({ ok: true, mode: "add", shares: totalShares, avgCost: mergedAvg });
  }
  if (existing) {
    await db.update(portfolioHoldings)
      .set({ shares, avgCost, manualPrice, priceType, companyName: companyName ?? existing.companyName, sector: sector ?? existing.sector, updatedAt })
      .where(eq(portfolioHoldings.id, existing.id));
    return NextResponse.json({ ok: true, mode: "replace" });
  }

  await db.insert(portfolioHoldings).values({ ticker: normTicker, companyName, sector, shares, avgCost, manualPrice, priceType, account });
  return NextResponse.json({ ok: true, mode: "new" });
}

const ACCOUNTS = new Set(["personal", "super", "maxwell"]);

type HoldingInput = { shares: number; avgCost: number; manualPrice: number | null; companyName: string | null; sector: string | null; mode: "add" | "replace" | null };

/** Whitelists and validates the fields a client may set on a holding. */
function validateHoldingInput(body: Record<string, unknown>, account: string): HoldingInput | { error: string } {
  if (!ACCOUNTS.has(account)) return { error: `Unknown account "${account}".` };
  const shares = Number(body.shares);
  if (!Number.isFinite(shares) || shares <= 0) return { error: "Units must be a number greater than 0." };
  const avgCost = body.avgCost == null || body.avgCost === "" ? 0 : Number(body.avgCost);
  if (!Number.isFinite(avgCost) || avgCost < 0) return { error: "Average cost must be 0 or more." };
  let manualPrice: number | null = null;
  if (body.manualPrice != null && body.manualPrice !== "") {
    manualPrice = Number(body.manualPrice);
    if (!Number.isFinite(manualPrice) || manualPrice <= 0) return { error: "Unit price must be greater than 0." };
  }
  const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim().slice(0, 200) : null);
  const mode = body.mode === "add" || body.mode === "replace" ? body.mode : null;
  return { shares, avgCost, manualPrice, companyName: str(body.companyName), sector: str(body.sector), mode };
}
