/**
 * Commodity research generation through the AI gateway (lib/ai/report-writer):
 *  - "claude": the Claude Code CLI (one-time `claude login`)
 *  - "nemotron": OpenRouter free Nemotron endpoint (OPENROUTER_API_KEY)
 *  - "auto": the reportWriter ladder in lib/ai/models (Claude, then Nemotron)
 */
import { hasListingReport, listingReport } from "@/lib/listing-report";
import { isSupportedIndexFund, indexFundReport } from "@/lib/index-fund-report";
import { NextRequest } from "next/server";
import { changeReportFiles, filesForTicker, getReportPath, validTicker } from "@/lib/report-store";
import { converted, FX_SOURCE, getReferenceRate, type FxRate } from "@/lib/fx";
import { commodityModelInAud } from "@/lib/report-currency";
import matter from "gray-matter";
import { commentary } from "@/lib/ai/commentary";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { researchReports } from "@/db/schema";
import { recordMaterialChanges } from "@/lib/alerts";
import { fetchRecentNews, formatNewsForPrompt } from "@/lib/news-fetcher";
import { getCommodityPriceHistory } from "@/lib/yahoo-finance";
import { fred } from "@/lib/gold-evidence";
import {
  validateReportIntegrity,
  formatViolationsForRetry,
  type IntegrityViolation,
} from "@/lib/ai/report-validator";
import { isMetalTicker } from "@/lib/metal-tickers";
import { midpointIv, marginOfSafetyPct } from "@/lib/mos";
import { resolveReportThresholds, type ThresholdModel } from "@/lib/report-thresholds";
import { publishGoldReport } from "@/lib/valuation/publish-gold";
import { publishEquityReport } from "@/lib/valuation/publish-equity";
import { runCommodityValuation, type CommodityValuationResult } from "@/lib/valuation/commodity";
import type { ValuationSidecar } from "@/lib/valuation/store";
import {
  formatHistoryForPrompt,
  getReportHistoryAud,
  type ReportSnapshot,
  detectMaterialChange,
} from "@/lib/report-history";
import { providerUnavailable, writeReport, type WriteResult } from "@/lib/ai/report-writer";
import type { ReportProvider } from "@/app/research/model-options";

// Generous ceiling for the slow free Nemotron endpoint (only enforced on
// serverless platforms; harmless self-hosted). The OpenRouter transport aborts
// itself at 14 min / 3 min of stall — see lib/ai/transports/openrouter.
export const maxDuration = 900;

/** Local-timezone calendar date. toISOString() is UTC, which stamps reports
 *  generated before ~10am AEST with the previous day's date. */
function today(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/**
 * Live spot price for a physical commodity, as a prompt instruction. Without
 * this the model anchors on the previous report's stale spot. Returns "" when
 * the commodity has no Yahoo symbol (the model then falls back to news context).
 * `spotAud` is the same figure as a number, so the validator and MOS can use
 * the fetched spot rather than whatever the model wrote back.
 */
async function fetchCommoditySpot(
  ticker: string,
  fx: FxRate,
): Promise<{ prompt: string; spotAud: number | null; spotDate: string | null }> {
  const history = await getCommodityPriceHistory(ticker, "1mo", "usd").catch(() => []);
  const spot = history.at(-1);
  const conversion = `FX source: ${FX_SOURCE}, 1 USD = ${fx.rate} AUD on ${fx.date}.`;
  if (!spot || !(spot.close > 0)) {
    return { prompt: `\n\n${conversion} Current spot unavailable. Omit the current spot field.`, spotAud: null, spotDate: null };
  }
  const spotAud = Number((spot.close * fx.rate).toFixed(4));
  return {
    prompt: `\n\n${conversion} Latest market price on ${spot.date}: A$${spotAud.toFixed(4)} per unit (US$${spot.close}). Use the AUD value for spotPrice, spotPriceAUD and narrative comparisons.`,
    spotAud,
    spotDate: String(spot.date),
  };
}
/**
 * Dated macro readings shared by every commodity report, so the reports agree with one
 * another and with the GOLD report. SILVER also gets the gold spot for its gold/silver ratio.
 */
async function commodityMacroContext(ticker: string, date: string, fx: FxRate): Promise<string> {
  const [realYield, dollar, gold] = await Promise.all([
    fred("DFII10", date).catch(() => null),
    fred("DTWEXBGS", date).catch(() => null),
    ticker === "SILVER" ? getCommodityPriceHistory("GOLD", "1mo", "usd").then(h => h.at(-1)).catch(() => undefined) : undefined,
  ]);
  const line = (label: string, data: Awaited<ReturnType<typeof fred>> | null, unit: string) => data
    ? `- ${label} (FRED): ${data.latest.value}${unit} on ${data.latest.date}` +
      (data.previous ? `; ${data.previous.value}${unit} on ${data.previous.date}.` : ".")
    : `- ${label}: unavailable on this refresh. Do not state a value.`;
  const lines = [
    "\n\nMacro readings (use these exact figures; do not substitute remembered values):",
    line("US ten-year real Treasury yield", realYield, "%"),
    line("Broad US dollar index", dollar, " index points"),
  ];
  if (ticker === "SILVER") lines.push(gold && gold.close > 0
    ? `- Gold futures proxy on ${gold.date}: US$${gold.close}/oz (A$${(gold.close * fx.rate).toFixed(2)}/oz). Compute the gold/silver ratio from this and the silver spot above.`
    : "- Gold spot unavailable on this refresh. Do not state a gold/silver ratio.");
  return lines.join("\n");
}

function formatCommodityValuationForPrompt(v: CommodityValuationResult): string {
  const u = v.currency; // unit, e.g. USD/oz
  const n = (x: number | null | undefined) => (x == null ? "n/a" : x.toLocaleString("en-US", { maximumFractionDigits: 2 }));
  const assumptionLines = Object.entries(v.assumptions)
    .map(([k, t]) => `  - ${k}: ${t.value} [${t.source}${t.note ? `, ${t.note}` : ""}]`)
    .join("\n");
  const warnLines = v.warnings.length ? v.warnings.map((w) => `  - ${w}`).join("\n") : "  - none";

  return `\n\n## Independent Valuation Model (deterministic — produced in code)

Canonical commodity model: ${v.modelVersion}
This is the FIXED commodity valuation structure (cost curve + incentive price) used for every commodity — present your valuation using it and do NOT substitute a DCF or a different structure. You may argue for different cost-curve assumption VALUES, never a different model shape.
- Fair value = the incentive price (greenfield supply at ~15% IRR; the long-run equilibrium).
- Decision: buy when spot is below the incentive price; avoid when spot is well above it (oversupply will be incentivised); the 90th-percentile AISC is the cost-curve floor/ceiling.

Code-computed result (the quantitative backbone — use it; do not invent a parallel calculation):
- Incentive price (fair value): **${n(v.codeFairValue)} ${u}** · value zone ${n(v.codeIvLow)}–${n(v.codeIvHigh)} ${u}
- Live spot: ${n(v.price)} ${u} (${v.spotVsIncentivePct == null ? "n/a" : (v.spotVsIncentivePct > 0 ? "+" : "") + v.spotVsIncentivePct.toFixed(0) + "% vs incentive"})
- Cost curve: AISC 50th ${n(v.costCurve.aisc50)} · AISC 90th ${n(v.costCurve.aisc90)} ${u} · thesis ${v.costCurve.thesis} · estimates as of ${v.costCurve.asOf || "n/a"} (${v.costCurve.source || "unsourced"})
- Zones: buy below ${n(v.buyBelow)} · avoid above ${n(v.sellAbove)} ${u} · code verdict zone: ${v.verdictZone}
- Cost-curve assumptions (source-tagged — these are MAINTAINED estimates, update them if stale):
${assumptionLines}
- Model warnings:
${warnLines}

REQUIRED — Valuation reconciliation (must be transparent, never hidden):
1. Set your frontmatter intrinsicValueLow/High to your incentive-price range.
2. Compute the divergence of your incentive-price midpoint from this code incentive price.
3. If divergence exceeds ~20%, add a dedicated "**Valuation Reconciliation**" subsection that: (a) checks the cost-curve inputs (AISC, incentive price) for staleness/error, (b) identifies which cost-curve ASSUMPTION drives the gap and proposes an updated value with rationale, (c) for a monetary metal trading far above cost, explicitly reconciles the cost view against the monetary/safe-haven demand thesis, (d) states the reconciled incentive price and any residual gap. Do not change the model STRUCTURE; only argue assumption values.`;
}

function buildPrompt(
  ticker: string,
  type: "metal" | "commodity",
  name?: string,
  marketContext = "",
): string {
  const date = today();
  const label = name ? `${ticker} (${name})` : ticker;
  const marketSection = marketContext;
  const commodityLensesInstruction = `
The frontmatter MUST include a priceLenses YAML array summarising the buy/hold/sell price targets from each applicable analysis lens, adapted to the commodity context (e.g. Wood Mackenzie cost curve, Goldman supply/demand, etc.), followed by consensus values. Every number must be a bare numeric value with no currency symbol or units. Use AUD per physical unit throughout the report and its frontmatter, including spotPrice, all valuations, and lens targets. Set unit to AUD/oz, AUD/bbl, AUD/lb or the appropriate AUD unit.

priceLenses:
  - name: "Cost Curve"
    buyBelow: <number>
    fairValue: <number>
    sellAbove: <number>
  - name: "Supply/Demand"
    buyBelow: <number>
    fairValue: <number>
    sellAbove: <number>
  - name: "Macro Cycle"
    buyBelow: <number>
    fairValue: <number>
    sellAbove: <number>
  - name: "Technical"
    buyBelow: <number>
    fairValue: <number>
    sellAbove: <number>
  - name: "Incentive Price"
    buyBelow: <number>
    fairValue: <number>
    sellAbove: <number>
consensusBuyBelow: <number — weighted consensus buy price>
consensusSellAbove: <number — weighted consensus sell price>`;

  return `Analyse ${label} as a physical ${type} investment.

Generate a comprehensive research report using the commodity analysis framework from COMMODITIES.md (reproduced at the end of these instructions). Adapt all 17 sections to the commodity context — replace equity-focused sections with their commodity equivalents (supply/demand, cost curve, incentive price, etc.). Start the output with the YAML frontmatter block (between --- markers) — set intrinsicValueLow/High to the incentive price range.

The frontmatter \`verdict\` MUST be exactly one of these four values (lowercase): buy | watch | hold | avoid. Do NOT invent other labels (no "reduce", "sell", "trim", "accumulate"). Map your conclusion as follows: spot well below the incentive price and attractive to add now → "buy"; below incentive price but not yet compelling, worth monitoring for an entry → "watch"; fairly priced, keep existing exposure but don't add → "hold"; trading at a rich premium to the incentive price / 90th-percentile cost where new capital should stay away and holders may trim → "avoid". Use the same canonical wording in the VERDICT line of the report body.

Today's date: ${date}
${marketSection}

Recent news and price commentary fetched immediately before this report, and summaries of previous reports, follow these instructions as data blocks. Use them to inform current supply/demand dynamics, macro sentiment and price catalyst sections.

${commodityLensesInstruction}

Data discipline. The figures supplied above (spot, FX, macro readings, the code valuation model and its cost-curve points) and the data blocks are the only measured data you have.
- Do not present any other number as a measured fact. In particular, do not give numeric moving averages, RSI, MACD, support or resistance levels, COT or positioning figures, inventory or days-of-cover figures, cost-curve percentiles other than those supplied, or supply/demand balances in tonnes or barrels. Describe these qualitatively, or write "data not available".
- An industry estimate you rely on must be labelled as an estimate with its publisher and date, and kept out of tables of measured data.
- Every buy, hold or avoid level you state must match the code model zones supplied above. Do not invent separate zones.
- Every arithmetic result (weighted averages, percentages, ratios) must be computed from the stated inputs; show the inputs.
- If the methodology or model version changed since a previous report, say so rather than attributing threshold changes to FX.

Output ONLY the complete markdown report, beginning directly with the YAML frontmatter block delimited by --- lines. Do NOT wrap the frontmatter or any part of the report in code fences (no \`\`\`yaml or \`\`\`markdown). Do NOT use any tools and do NOT save the file yourself — just print the raw markdown report to stdout. No preamble or commentary outside the report.`;
}

type CodeThresholds = ThresholdModel & { source: string };

function deriveCodeThresholds(valuation: CommodityValuationResult | null): CodeThresholds | null {
  if (!valuation || !(valuation.codeFairValue > 0)) return null;
  return {
    buyBelow: valuation.buyBelow, sellAbove: valuation.sellAbove,
    source: `${valuation.modelVersion} incentive zones`, kind: "commodity",
    fairValue: valuation.codeFairValue, lowConfidence: false,
  };
}
function saveReportToDB(
  ticker: string,
  filePath: string,
  content: string,
  codeThresholds: CodeThresholds | null,
  generatedBy: string,
  history: ReportSnapshot[],
  rateToAud: number,
  /** Live spot fetched by the route (AUD per unit). MOS is measured against
   *  this, never against the spot the model wrote into the frontmatter. */
  liveSpot: number | null,
) {
  const { data } = matter(content);

  // Reject reports whose frontmatter didn't parse into a real report (e.g. the
  // CLI bailed out mid-generation). Without this, malformed output creates rows
  // with NULL buy/sell thresholds that silently break the alert engine.
  const isValid =
    data &&
    typeof data === "object" &&
    data.verdict != null &&
    (data.intrinsicValueLow != null || data.intrinsicValueHigh != null);
  if (!isValid) throw new Error(`Invalid report metadata for ${ticker}`);

  const db = getDb();
  // Always use the caller's canonical ticker (e.g. "GOLD", "CSL.AX"), never the
  // model's frontmatter ticker — it sometimes drifts (e.g. "XAU"), which would
  // fragment the DB, watch list, history and material-change detection.
  const finalTicker = ticker;
  // YAML parses bare ISO dates (reportDate: 2026-06-27) into Date objects,
  // which SQLite can't bind — normalise to a YYYY-MM-DD string.
  const rawDate = data.reportDate ?? today();
  const reportDate =
    rawDate instanceof Date ? rawDate.toISOString().slice(0, 10) : String(rawDate);

  // Capture the prior report (any date other than this one) BEFORE we write,
  // so we can detect material changes versus the last published view.
  const previousReport = history.find(r => r.reportDate !== reportDate) ?? null;

  db.delete(researchReports)
    .where(
      and(
        eq(researchReports.ticker, finalTicker),
        eq(researchReports.reportDate, reportDate)
      )
    )
    .run();

  const ivLow = data.intrinsicValueLow ?? null;
  const ivHigh = data.intrinsicValueHigh ?? null;

  // Alert thresholds: credible code model first, report lens consensus as
  // fallback, IV coherence clamp for stocks — see lib/report-thresholds.ts
  // for the full policy.
  const isCommodityReport = !!data.commodity || codeThresholds?.kind === "commodity";
  const { buyBelow, sellAbove, modelRejectedReason } = resolveReportThresholds({
    model: codeThresholds,
    consensusBuyBelow: data.consensusBuyBelow ?? null,
    consensusSellAbove: data.consensusSellAbove ?? null,
    ivLow,
    ivHigh,
    isCommodity: isCommodityReport,
  });
  if (modelRejectedReason) {
    console.log(`[thresholds] ${ticker}: ${modelRejectedReason} — using report consensus`);
  }


  const central = codeThresholds?.fairValue ?? midpointIv(ivLow,ivHigh);
  // No live spot → no MOS. Falling back to the model's spotPrice or its own
  // marginOfSafety would publish an unverified number as if it were measured.
  const mosLive = marginOfSafetyPct(central, liveSpot);
  const marginOfSafety = mosLive != null ? Number(mosLive.toFixed(1)) : null;

  db.insert(researchReports)
    .values({
      ticker: finalTicker,
      companyName: data.companyName ?? data.company ?? null,
      reportDate,
      verdict: data.verdict ?? null,
      intrinsicValueLow: ivLow,
      intrinsicValueHigh: ivHigh,
      marginOfSafety,
      buyBelow,
      sellAbove,
      filePath,
      generatedBy,
    })
    .run();

  // Material-change detection: verdict flip or a fair-value move beyond the
  // threshold versus the previous report. Logged to alert_log so it surfaces
  // in the app's existing alerts feed (de-duped per ticker/type/day).
  const changes = detectMaterialChange(previousReport, {
    verdict: data.verdict ?? null,
    modelFairValue: converted(central,rateToAud),
  });
  // The de-dupe cutoff is formatted like SQLite's datetime('now') inside recordMaterialChanges.
  // An ISO string with "T" sorts after every stored value for the same day, which let duplicates through.
  for (const change of recordMaterialChanges(db, finalTicker, changes)) {
    console.log(`[material-change] ${finalTicker}: ${change.detail}`);
  }
}

/**
 * Extract a clean markdown report (frontmatter + body) from the raw CLI output.
 * Defends against two observed deviations: (1) leading tool-use narration before
 * the report, and (2) the YAML frontmatter wrapped in a ```yaml code fence with
 * stray `---` horizontal rules around it. Returns `---\n<yaml>\n---\n\n<body>`.
 */
function extractReport(raw: string): string {
  // Unwrap a fenced frontmatter block (```yaml\n---\n…\n---\n```) → bare ---…---
  const text = raw.replace(/```ya?ml\s*\n(---\n[\s\S]*?\n---)\s*\n```/, "$1");

  // Anchor on the real frontmatter: the `---` line immediately before `ticker:`.
  const tickerIdx = text.search(/\nticker:\s/);
  if (tickerIdx !== -1) {
    const open = text.lastIndexOf("\n---", tickerIdx);
    const close = text.indexOf("\n---", tickerIdx);
    if (open !== -1 && close !== -1 && close > open) {
      const yaml = text.slice(open + 4, close).trim();
      let body = text.slice(close + 4);
      // Drop leading whitespace, an optional stray closing fence, and stray `---` rules.
      body = body
        .replace(/^\s*(?:```+\s*)?/, "")
        .replace(/^(?:---+\s*\n)+/, "")
        .trimStart();
      return `---\n${yaml}\n---\n\n${body.trimEnd()}`;
    }
  }

  // Fallback: slice from the first `---` and unwrap a whole-report code fence.
  let reportContent = text;
  const firstDash = text.indexOf("---");
  if (firstDash !== -1) reportContent = text.slice(firstDash);
  const codeBlockMatch = reportContent.match(/^---\s*\n```(?:markdown)?\n([\s\S]*?)```[\s\S]*$/);
  if (codeBlockMatch) {
    reportContent = codeBlockMatch[1].trim();
  } else {
    const lastCodeFence = reportContent.lastIndexOf("\n```");
    if (lastCodeFence !== -1 && !reportContent.slice(lastCodeFence + 4).trim().startsWith("\n#")) {
      reportContent = reportContent.slice(0, lastCodeFence).trim();
    }
  }
  return reportContent.trim();
}

export async function POST(req: NextRequest) {
  const { ticker, type: requestedType, name, commentary: requestedCommentary, provider = "auto" } = (await req.json()) as {
    ticker: string;
    type: "stock" | "metal" | "commodity";
    name?: string;
    provider?: ReportProvider;
    commentary?: Parameters<typeof commentary>[0];
  };

  const tickerUpper = typeof ticker === "string" ? ticker.trim().toUpperCase().replace(/\s+/g, "_") : "";
  if (!validTicker(tickerUpper)) {
    return new Response(JSON.stringify({ error: "ticker required" }), {
      status: 400,
      headers: { "Content-Type": "application/json" },
    });
  }

  const symbol = tickerUpper.includes(".") ? tickerUpper : `${tickerUpper}.AX`;
  if (requestedType === "stock" && (hasListingReport(symbol) || isSupportedIndexFund(symbol))) {
    try {
      const date = new Intl.DateTimeFormat("sv-SE", { timeZone: "Australia/Brisbane" }).format(new Date());
      const report = hasListingReport(symbol) ? await listingReport(symbol, date) : await indexFundReport(symbol, date);
      const { meta } = report;
      if (requestedCommentary?.model && requestedCommentary.model !== "off") {
        const parsed = matter(report.content);
        const result = await commentary(requestedCommentary, parsed.content)
          .catch(() => ({ status: "Commentary unavailable." }));
        report.content = matter.stringify(parsed.content, { ...parsed.data, commentary: result });
      }
      const filePath = filesForTicker(symbol).find(file => file.date === date)?.filePath ?? getReportPath(symbol, date);
      const db = getDb();
      changeReportFiles([
        { path: filePath, content: report.content },
        { path: filePath.replace(/\.md$/, ".valuation.json"), content: null },
      ], publish => db.transaction(() => {
        db.delete(researchReports).where(and(eq(researchReports.ticker, symbol), eq(researchReports.reportDate, date))).run();
        db.insert(researchReports).values({
          ticker: symbol, reportDate: date, companyName: meta.companyName, generatedBy: meta.generatedBy, filePath,
        }).run();
        publish();
      }, { behavior: "immediate" }));
      return new Response(`Report saved from sourced market data.\n\n__DONE__:${JSON.stringify({ path: "/research/" + symbol })}`);
    } catch (error) {
      return Response.json({ error: error instanceof Error ? error.message : String(error) }, { status: 422 });
    }
  }

  if (requestedType === "stock" && !isMetalTicker(tickerUpper)) {
    return publishEquityReport(symbol, requestedCommentary);
  }
  if (requestedType !== "stock" && requestedType !== "metal" && requestedType !== "commodity") {
    return Response.json({ error: "Invalid research type" }, { status: 400 });
  }

  if (tickerUpper === "GOLD") return publishGoldReport(requestedCommentary);

  const unavailable = providerUnavailable(provider);
  if (unavailable) return Response.json({ error: unavailable }, { status: 500 });
  const type = requestedType === "stock" ? "metal" : requestedType;
  const asxTicker = tickerUpper;
  const newsResult = await fetchRecentNews(asxTicker, name?.trim());
  const newsContext = formatNewsForPrompt(newsResult);
  const history = await getReportHistoryAud(asxTicker);
  const historyContext = formatHistoryForPrompt(asxTicker, history.slice(0, 6));

  const commodityFx = await getReferenceRate("USD");
  if (!commodityFx) return Response.json({ error: "USD/AUD rate unavailable" }, { status: 503 });
  let valuation: CommodityValuationResult | null = null;
  let valuationContext = "";
  try {
    const result = await runCommodityValuation(asxTicker);
    if (result.codeFairValue > 0) {
      valuation = commodityModelInAud(result, commodityFx.rate);
      valuationContext = formatCommodityValuationForPrompt(valuation);
    }
  } catch (error) {
    console.error("[valuation] engine failed:", error);
  }
  const codeThresholds = deriveCodeThresholds(valuation);
  const liveSpot = await fetchCommoditySpot(asxTicker, commodityFx);
  const macroContext = await commodityMacroContext(asxTicker, today(), commodityFx);
  const marketContext = liveSpot.prompt + macroContext + valuationContext;
  const prompt = buildPrompt(asxTicker, type, name?.trim(), marketContext);
  const encoder = new TextEncoder();

  const stream = new ReadableStream({
    start(controller) {
      // Browsers kill long silent streams, so the client may vanish mid-run —
      // generation and saving must finish headless. enqueue on a closed
      // controller throws; swallow it and keep going.
      let clientGone = false;
      const emit = (text: string) => {
        if (clientGone) return;
        try {
          controller.enqueue(encoder.encode(text));
        } catch {
          clientGone = true;
          console.error("[generate] client disconnected — continuing headless");
        }
      };
      const close = () => {
        try { controller.close(); } catch { /* already closed */ }
      };

      // Tool-less Claude runs can stream nothing until the very end (~20 min);
      // heartbeat dots keep the connection alive through the silence.
      let lastActivity = Date.now();
      const trackedEmit = (text: string) => {
        lastActivity = Date.now();
        emit(text);
      };
      const heartbeat = setInterval(() => {
        if (Date.now() - lastActivity >= 15_000) emit(" ·");
      }, 15_000);

      (async () => {
        // Run the model ladder once for a given instruction; returns a successful
        // result, or null after emitting the terminal error itself.
        type SuccessResult = Extract<WriteResult, { ok: true }>;
        const runChain = async (instruction: string): Promise<SuccessResult | null> => {
          const result = await writeReport({
            instruction, news: newsContext, history: historyContext, provider, ticker: asxTicker, emit: trackedEmit,
          });
          if (result.ok) return result;
          emit(`\n\n__ERROR__:${result.error}`);
          return null;
        };

        // Generate → validate integrity in code → on fabrication errors,
        // regenerate ONCE with the violations spelled out; if they persist,
        // save anyway with visible integrityFlags (never silently publish).
        const MAX_GEN_PASSES = 2;
        let result: SuccessResult | null = null;
        let violations: IntegrityViolation[] = [];
        for (let pass = 1; pass <= MAX_GEN_PASSES; pass++) {
          const passPrompt = pass === 1 ? prompt : prompt + formatViolationsForRetry(violations);
          result = await runChain(passPrompt);
          if (!result) return; // terminal error already emitted

          // Validate the extracted report (frontmatter unfenced, narration
          // stripped) — the same content that will be persisted.
          violations = validateReportIntegrity(extractReport(result.output), {
            type,
            technicals: null,
            price: liveSpot.spotAud,
          });
          const errors = violations.filter((v) => v.severity === "error");
          if (errors.length === 0) break;

          console.error(`[integrity] ${asxTicker} pass ${pass} violations:`, errors);
          if (pass < MAX_GEN_PASSES) {
            emit(
              `\n\n⚠ Integrity validation found ${errors.length} fabricated data point(s) — regenerating with corrections…\n\n`
            );
          } else {
            emit(
              `\n\n⚠ ${errors.length} integrity violation(s) remain after retry — report will be flagged.\n\n`
            );
          }
        }

        if (!result?.ok) return;
        const fullOutput = result.output;
        const generatedBy = result.generatedBy;

        try {
          const date = today();
          const filePath = filesForTicker(asxTicker).find(f => f.date === date)?.filePath ?? getReportPath(asxTicker, date);
          let sidecar: ValuationSidecar | null = null;

          // Force the frontmatter ticker to the canonical one before saving, so
          // the file, DB row and page heading all agree even if the model drifted
          // (emitting "XAU" instead of "GOLD") or omitted the ticker entirely.
          const extracted = extractReport(fullOutput);
          let reportContent = /^ticker:.*$/m.test(extracted)
            ? extracted.replace(/^ticker:.*$/m, `ticker: ${asxTicker}`)
            : extracted.replace(/^---\n/, `---\nticker: ${asxTicker}\n`);

          // Never write a stub: output without a verdict and an IV range is a
          // failed generation, not a report (a 17-byte file got saved once).
          try {
            const { data: check } = matter(reportContent);
            if (commodityFx && (!check.commodity || typeof check.unit !== "string" || !check.unit.startsWith("AUD/"))) {
              emit("\n\n__ERROR__:Commodity report requires AUD per physical unit.");
              return;
            }
            if (
              check?.verdict == null ||
              (check.intrinsicValueLow == null && check.intrinsicValueHigh == null)
            ) {
              emit(`\n\n__ERROR__:Generated output is not a valid report (missing verdict/intrinsic value) — nothing saved.`);
              return;
            }
          } catch {
            emit(`\n\n__ERROR__:Generated output has unparseable frontmatter — nothing saved.`);
            return;
          }

          // Record which engine actually wrote the report (system-stamped, never
          // left to the LLM — with "auto" the UI's choice isn't the whole story),
          // plus any unresolved integrity violations so they surface in the UI.
          const flagLines = violations.length
            ? `\nintegrityFlags:\n${violations.map((v) => `  - "${v.severity}: ${v.rule}"`).join("\n")}`
            : "";
          reportContent = reportContent
            .replace(/^generatedBy:.*\n?/m, "")
            .replace(/^integrityFlags:\n(?:\s+-.*\n?)*/m, "")
            .replace(/^ticker: .*$/m, (m) => `${m}\ngeneratedBy: ${generatedBy}${flagLines}`);

          const parsed = matter(reportContent);
          parsed.data.reportDate = date;
          parsed.data.currency = "AUD";
          // Links the report to its row in ai_calls (model, tokens, cost).
          if (result.aiCallId != null) parsed.data.aiCallId = result.aiCallId;
          else delete parsed.data.aiCallId;
          if (commodityFx) {
            parsed.data.fxUsdToAud = commodityFx.rate;
            parsed.data.fxDate = commodityFx.date;
            parsed.data.fxSource = FX_SOURCE;
          }
          // Stamp the fetched spot over whatever the model wrote, so the page
          // and the DB MOS agree. A deviating model figure is already recorded
          // in integrityFlags by the validator.
          if (liveSpot.spotAud != null) {
            parsed.data.spotPrice = liveSpot.spotAud;
            parsed.data.spotPriceAUD = liveSpot.spotAud;
            parsed.data.spotDate = liveSpot.spotDate;
          }
          reportContent = matter.stringify(parsed.content, parsed.data);
          // Stamp code-authoritative valuation fields into the frontmatter so the
          // model IV, version and divergence are recorded by the system (not left
          // to the LLM to copy). Compute divergence vs the LLM's reconciled IV.
          // Alerts trust the model* fields as code output (lib/verified-report), so drop any the
          // LLM wrote, whether or not the code model ran. Only the stamp below may set them.
          const MODEL_FIELDS = /^(modelVersion|modelCurrency|modelIntrinsicValueLow|modelIntrinsicValueHigh|modelFairValue|modelBuyBelow|modelSellAbove|costCurveAsOf|valuationDivergencePct):.*\n?/gm;
          reportContent = reportContent.replace(/^---\n[\s\S]*?\n---/, front => front.replace(MODEL_FIELDS, ""));
          if (valuation) {
            const { data: fm } = matter(reportContent);
            const llmLow = typeof fm.intrinsicValueLow === "number" ? fm.intrinsicValueLow : null;
            const llmHigh = typeof fm.intrinsicValueHigh === "number" ? fm.intrinsicValueHigh : null;
            const llmFair = llmLow != null && llmHigh != null ? (llmLow + llmHigh) / 2 : llmHigh ?? llmLow;
            const divergencePct =
              llmFair != null && valuation.codeFairValue > 0
                ? ((llmFair - valuation.codeFairValue) / valuation.codeFairValue) * 100
                : null;

            const stamp = [
              `modelVersion: ${valuation.modelVersion}`,
              `modelCurrency: ${valuation.currency}`,
              `modelIntrinsicValueLow: ${valuation.codeIvLow.toFixed(2)}`,
              `modelIntrinsicValueHigh: ${valuation.codeIvHigh.toFixed(2)}`,
              `modelFairValue: ${valuation.codeFairValue.toFixed(2)}`,
              codeThresholds ? `modelBuyBelow: ${codeThresholds.buyBelow.toFixed(2)}` : null,
              codeThresholds ? `modelSellAbove: ${codeThresholds.sellAbove.toFixed(2)}` : null,
              // Quoted so YAML keeps "2026-06" as text. The alert check expires thresholds on a stale curve.
              valuation.costCurve.asOf ? `costCurveAsOf: ${JSON.stringify(valuation.costCurve.asOf)}` : null,
              divergencePct != null ? `valuationDivergencePct: ${divergencePct.toFixed(1)}` : null,
            ].filter(Boolean).join("\n");
            reportContent = reportContent.replace(/^ticker: .*$/m, (m) => `${m}\n${stamp}`);

            sidecar = {
              model: valuation,
              fx: commodityFx,
              llm: {
                intrinsicValueLow: llmLow,
                intrinsicValueHigh: llmHigh,
                fairValue: llmFair,
                consensusBuyBelow: typeof fm.consensusBuyBelow === "number" ? fm.consensusBuyBelow : null,
                consensusSellAbove: typeof fm.consensusSellAbove === "number" ? fm.consensusSellAbove : null,
              },
              dbThresholds: codeThresholds,
              divergencePct,
              savedAt: new Date().toISOString(),
            };
          }

          if (typeof requestedCommentary?.model === "string" && requestedCommentary.model !== "off") {
            const parsed = matter(reportContent);
            const result = await commentary(requestedCommentary, parsed.content)
              .catch(() => ({ status: "Commentary unavailable." }));
            reportContent = matter.stringify(parsed.content, { ...parsed.data, commentary: result });
            emit("model" in result ? `Commentary by ${result.model}.\n` : `${result.status}\n`);
          }

          changeReportFiles([
            { path: filePath, content: reportContent.trim() },
            { path: filePath.replace(/\.md$/, ".valuation.json"), content: sidecar && JSON.stringify(sidecar, null, 2) },
          ], publish => getDb().transaction(() => {
            saveReportToDB(asxTicker, filePath, reportContent, codeThresholds, generatedBy, history, 1, liveSpot.spotAud);
            publish();
          }, { behavior: "immediate" }));

          const redirectPath = `/research/${encodeURIComponent(asxTicker)}`;
          emit(`\n\n__DONE__:${JSON.stringify({ path: redirectPath })}`);
        } catch (saveErr) {
          console.error("[generate] save failed:", saveErr);
          emit(`\n\n__ERROR__:Report generated but could not save: ${saveErr}`);
        }
      })()
        .catch((e) => {
          console.error("[generate] unexpected failure:", e);
          emit(`\n\n__ERROR__:${e instanceof Error ? e.message : String(e)}`);
        })
        .finally(() => {
          clearInterval(heartbeat);
          close();
        });
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "X-Accel-Buffering": "no",
      "Cache-Control": "no-cache",
    },
  });
}
