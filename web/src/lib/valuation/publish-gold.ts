import matter from "gray-matter";
import { commentary } from "../ai/commentary";
import { getReferenceRate } from "../fx";
import { goldEvidence } from "../gold-evidence";
import { goldReportContext } from "../gold-report";
import { marketResearch } from "../market-research";
import { filesForTicker } from "../report-store";
import { renderVerifiedReport, validReportModel } from "../verified-report";
import { getCommodityQuote, isRecentMarketPrice } from "../yahoo-finance";
import { runCommodityValuation } from "./commodity";
import { archiveVerifiedReport } from "./publish-equity";

export async function publishGoldReport(requestedCommentary?: Parameters<typeof commentary>[0]) {
  const ticker = "GOLD";
  const date = new Intl.DateTimeFormat("sv-SE", { timeZone: "Australia/Brisbane" }).format(new Date());
  try {
    const quote = await getCommodityQuote(ticker);
    if (!quote || quote.currency !== "USD" || !isRecentMarketPrice(quote.price, quote.asOf))
      return Response.json({ error: "No recent, timestamped Yahoo Finance quote for GOLD." }, { status: 422 });
    const market = { ...quote, instrument: "futures proxy" as const };
    const fx = await getReferenceRate(market.currency, "AUD", market.asOf.slice(0, 10));
    if (!fx) return Response.json({ error: "AUD conversion unavailable for GOLD." }, { status: 422 });
    const model = await runCommodityValuation(ticker, quote);
    if (!validReportModel(model)) return Response.json({ error: "Invalid GOLD valuation inputs." }, { status: 422 });
    const report = renderVerifiedReport({ ticker, date, model, market, fx });
    const draft = matter(report.content);
    const files = filesForTicker(ticker);
    const [research, evidence] = await Promise.all([
      marketResearch(ticker, date, null, market.symbol),
      goldEvidence(date),
    ]);
    const context = await goldReportContext(model, evidence, files, date);
    draft.data.goldEvidence = evidence;

    const firstBreak = draft.content.indexOf("\n\n");
    const first = firstBreak === -1 ? draft.content : draft.content.slice(0, firstBreak);
    const rest = firstBreak === -1 ? "" : draft.content.slice(firstBreak).trim();
    let interpretation = "";
    let commentaryStatus = "";
    if (typeof requestedCommentary?.model === "string" && requestedCommentary.model !== "off") {
      const writerInput = [draft.content, context.sections, context.priorThesis, research].join("\n\n");
      const result = await commentary(requestedCommentary, writerInput, "gold")
        .catch(() => ({ status: "Commentary unavailable." }));
      commentaryStatus = "model" in result ? `Commentary by ${result.model}.` : result.status;
      if ("text" in result && result.text) {
        // Render generated prose literally inside the archived report body.
        interpretation = "## Investment thesis\n\n" + result.text.split(/\n\s*\n/)
          .map(p => p.trim().replace(/\s+/g, " ").replace(/[&<>]/g, c => ({"&":"&amp;", "<":"&lt;", ">":"&gt;"}[c]!))
            .replace(/[\\`*_{}\[\]#|~!]/g, "\\$&")).join("\n\n");
        draft.data.commentary = { model: result.model };
      } else draft.data.commentary = result;
    }
    const body = [first, interpretation, context.sections, research, rest].filter(Boolean).join("\n\n");
    report.content = matter.stringify(body, draft.data);
    return archiveVerifiedReport(report, null, commentaryStatus);
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : "GOLD generation failed." }, { status: 500 });
  }
}
