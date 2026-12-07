import { randomUUID } from "node:crypto";
import path from "node:path";
import matter from "gray-matter";
import { and, desc, eq, gte } from "drizzle-orm";
import { valuationBuild } from "../../../valuation-build";
import { commitRevision, recoverReportExports } from "@/db/report-archive";
import { getDb } from "@/db";
import { alertLog, researchReports } from "@/db/schema";
import { commentary } from "../ai/commentary";
import { getReferenceRate } from "../fx";
import { getMorningstar } from "../morningstar";
import { fetchRecentNews, formatNewsForPrompt } from "../news-fetcher";
import { detectMaterialChange } from "../report-history";
import { filesForTicker, getReportPath } from "../report-store";
import { computeTechnicals } from "../technicals";
import { renderEquityResearch } from "../equity-research";
import { trackedSymbol } from "../tracked-symbol";
import { renderVerifiedReport, validReportModel, VERIFIED_REPORT_SOURCE } from "../verified-report";
import { addReportToWatchlist } from "../watchlist";
import { getEquityFundamentals, getPriceHistory, isRecentMarketPrice } from "../yahoo-finance";
import { captureEquityRun } from "./index";
import { equityAbstention } from "./abstention";

type EquityRun = Awaited<ReturnType<typeof captureEquityRun>>;
type EquityReport = ReturnType<typeof renderVerifiedReport> | ReturnType<typeof equityAbstention>;
type CommentaryRequest = Parameters<typeof commentary>[0];

function saveReport(report: EquityReport, filePath: string, companyName: string | null, valuationRunId: string) {
  const db = getDb();
  const { meta } = report;
  const fairValue = meta.modelFairValue;
  const previous = db.select().from(researchReports)
    .where(eq(researchReports.ticker, meta.ticker))
    .orderBy(desc(researchReports.reportDate), desc(researchReports.id)).all()
    .find(row => row.reportDate < meta.reportDate);

  db.delete(researchReports).where(and(
    eq(researchReports.ticker, meta.ticker), eq(researchReports.reportDate, meta.reportDate),
  )).run();
  db.insert(researchReports).values({
    ticker: meta.ticker, reportDate: meta.reportDate, generatedBy: meta.generatedBy, filePath, companyName, fairValue, valuationRunId,
    verdict: meta.verdict, intrinsicValueLow: meta.intrinsicValueLow, intrinsicValueHigh: meta.intrinsicValueHigh,
    buyBelow: meta.modelBuyBelow, sellAbove: meta.modelSellAbove, marginOfSafety: meta.marginOfSafety,
  }).run();

  if (meta.ticker !== "GOLD") addReportToWatchlist({ ticker: meta.ticker, companyName, fairValue });

  if (previous?.generatedBy !== VERIFIED_REPORT_SOURCE || previous.fairValue == null || fairValue == null) return;
  for (const change of detectMaterialChange(previous, meta)) {
    const cutoff = new Date(Date.now() - 86400000).toISOString().slice(0, 19).replace("T", " ");
    const duplicate = db.select({ id: alertLog.id }).from(alertLog).where(and(
      eq(alertLog.ticker, meta.ticker), eq(alertLog.alertType, change.kind), gte(alertLog.triggeredAt, cutoff),
    )).get();
    if (!duplicate) db.insert(alertLog).values({
      ticker: meta.ticker, alertType: change.kind, triggerPrice: change.newFairValue,
      targetPrice: change.previousFairValue, marginOfSafety: change.changePct,
    }).run();
  }
}

async function publishReport(report: EquityReport, companyName: string | null,
  requestedCommentary: CommentaryRequest | undefined, replay: EquityRun) {
  const { ticker, reportDate: date } = report.meta;
  let commentaryStatus = "";
  if (requestedCommentary?.model && requestedCommentary.model !== "off") {
    const parsed = matter(report.content);
    const recent = await fetchRecentNews(ticker, companyName ?? undefined);
    const context = [parsed.content, formatNewsForPrompt(recent)].join("\n\n");
    const result = await commentary(requestedCommentary, context)
      .catch(() => ({status: "Commentary unavailable."}));
    commentaryStatus = "model" in result ? `Commentary by ${result.model}.` : result.status;
    report.content = matter.stringify(parsed.content, {...parsed.data, commentary: result});
  }
  return archiveVerifiedReport(report, companyName, commentaryStatus, replay);
}

export function archiveVerifiedReport(report: EquityReport, companyName: string | null, commentaryStatus: string, replay?: EquityRun) {
  const { ticker, reportDate: date } = report.meta;
  const filePath = filesForTicker(ticker).find(f => f.date === date)?.filePath ?? getReportPath(ticker,date);

  const id = randomUUID();
  const parsed = matter(report.content);
  const markdown = matter.stringify(parsed.content, { ...parsed.data, valuationRunId: id });
  const sidecar = report.sidecar ? JSON.stringify({ ...report.sidecar, valuationRunId: id }, null, 2) : null;
  const root = path.join(process.cwd(), "reports");
  const db = getDb();
  const build = valuationBuild();
  if (process.env.NODE_ENV === "production" && process.env.VALUATION_BUILD_HASH && process.env.VALUATION_BUILD_HASH !== build.id) {
    throw Error("The valuation source changed after the production build. Rebuild before publishing.");
  }
  commitRevision(db.$client, root, filePath, {
    id, ticker, date, created: new Date().toISOString(), build: build.id,
    version: String(parsed.data.modelVersion ?? parsed.data.reportType ?? parsed.data.priceInstrument ?? report.meta.generatedBy),
    replay: replay ? JSON.stringify(replay) : null, markdown, sidecar,
  }, () => saveReport(report, filePath, companyName, id), build.source);
  recoverReportExports(db.$client, root);

  const result = { path: `/research/${encodeURIComponent(ticker)}` };
  return new Response(`Report saved from sourced market data. ${commentaryStatus}\n\n__DONE__:${JSON.stringify(result)}`, {
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-cache" },
  });
}

export async function publishEquityReport(symbol: string, requestedCommentary?: CommentaryRequest) {
  const ticker = trackedSymbol(symbol);
  const unavailable = (error: string) => Response.json({error}, {status: 422});
  if (!ticker) return unavailable("This ASX listing is inactive.");
  try {
    const date = new Intl.DateTimeFormat("sv-SE", {timeZone: "Australia/Brisbane"}).format(new Date());
    const fundamentals = await getEquityFundamentals(ticker);
    const companyName = fundamentals?.companyName ?? null;
    if (fundamentals?.price == null || !fundamentals.priceCurrency || !fundamentals.priceAsOf ||
        !isRecentMarketPrice(fundamentals.price,fundamentals.priceAsOf)) {
      return unavailable(`No recent, timestamped Yahoo Finance quote for ${ticker}. Report generation blocked.`);
    }
    const market = {
      symbol: ticker, instrument: "equity" as const, price: fundamentals.price,
      currency: fundamentals.priceCurrency, asOf: fundamentals.priceAsOf,
    };
    const fx = await getReferenceRate(market.currency, "AUD", market.asOf.slice(0,10));
    if (!fx) return unavailable(`AUD conversion unavailable for the ${ticker} quote date.`);
    const financialCurrency = fundamentals.financialCurrency;
    if (!financialCurrency) return unavailable(`Financial statement currency unavailable for ${ticker}.`);

    const run = await captureEquityRun(ticker, undefined, fundamentals);
    const {model} = run;
    const technicals = await getPriceHistory(ticker, "2y", "1d", false, market.currency)
      .then(history => {
        const reading = computeTechnicals(history);
        return reading && isRecentMarketPrice(reading.close, reading.asOf) ? reading : null;
      }).catch(() => null);
    if (!validReportModel(model)) {
      const research = renderEquityResearch({
        ticker, companyName, verdict: "watch", withheldReason: null, priceAUD: market.price * fx.rate,
        fairAUD: null, lowAUD: null, highAUD: null, mosPct: null, model, fxRate: fx.rate, listingCurrency: market.currency,
        // The Morningstar import is optional context; an abstention must still publish without it.
        fundamentals: run.snapshot.fundamentals, technicals, morningstar: (() => { try { return getMorningstar(ticker); } catch { return null; } })(),
        reportDate: date,
      });
      const report = equityAbstention(model,date,market,fx,companyName,[research.verdict,research.partA,research.partB]);
      return await publishReport(report,companyName,requestedCommentary,run);
    }
    const statementRates = financialCurrency === "AUD" ? undefined : Object.fromEntries(
      await Promise.all(model.history.map(async y => [y.date, await getReferenceRate(financialCurrency,"AUD",y.date)] as const)),
    );
    const report = renderVerifiedReport({
      ticker,date,model,market,fx,technicals,companyName,financialCurrency,statementRates,
      filings:run.snapshot.filings,morningstar:getMorningstar(ticker),fundamentals:run.snapshot.fundamentals,
    });
    return await publishReport(report,companyName,requestedCommentary,run);
  } catch (error) {
    console.error("[generate]", ticker, error);
    return Response.json({error:error instanceof Error ? error.message : "Could not generate sourced report."},{status:500});
  }
}
