import fs from "fs";
import path from "path";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { valuationRuns } from "@/db/schema";
import type { ValuationResult } from "./index";
import type { CommodityValuationResult } from "./commodity";

import { getReportPath, filesForTicker } from "../report-store";

/** Either valuation kind — discriminated by `kind`. */
export type ValuationModel = ValuationResult | CommodityValuationResult;

export type ValuationSidecar = {
  valuationRunId?: string;
  model: ValuationModel;
  market?: { symbol: string; price: number; currency: string; asOf: string; instrument: "equity" | "futures proxy" };
  fx?: import("../fx").FxRate;
  statementRates?: Record<string, import("../fx").FxRate | null>;
  llm?: {
    intrinsicValueLow: number | null;
    intrinsicValueHigh: number | null;
    fairValue: number | null;
    /** The LLM's lens-consensus thresholds — archived for audit; NOT used for alerts. */
    consensusBuyBelow?: number | null;
    consensusSellAbove?: number | null;
  };
  /** The code-derived thresholds actually written to the DB / alert engine. */
  dbThresholds?: { buyBelow: number; sellAbove: number; source: string } | null;
  divergencePct: number | null; // (llm fair value vs code fair value)
  savedAt: string;
};

function sidecarPath(ticker: string, date: string): string {
  return getReportPath(ticker, date).replace(/\.md$/, ".valuation.json");
}

export function saveValuationSidecar(
  ticker: string,
  date: string,
  data: ValuationSidecar
): string {
  const p = sidecarPath(ticker, date);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify(data, null, 2), "utf-8");
  return p;
}

export async function readValuationSidecar(ticker: string, date: string, runId?: unknown): Promise<ValuationSidecar | null> {
  try {
    if (typeof runId === "string") {
      const row = (await getDb().select({ json: valuationRuns.sidecarJson }).from(valuationRuns).where(and(
        eq(valuationRuns.id, runId), eq(valuationRuns.ticker, ticker), eq(valuationRuns.reportDate, date),
      )).limit(1))[0];
      return row?.json ? JSON.parse(row.json) as ValuationSidecar : null;
    }
    const report = filesForTicker(ticker).find(f => f.date === date);
    if (!report) return null;
    const p = report.filePath.replace(/\.md$/, ".valuation.json");
    if (!fs.existsSync(p)) return null;
    return JSON.parse(fs.readFileSync(p, "utf-8")) as ValuationSidecar;
  } catch {
    return null;
  }
}
