import { sqliteTable, text, real, integer, uniqueIndex, index, type AnySQLiteColumn } from "drizzle-orm/sqlite-core";
import { sql } from "drizzle-orm";

export const valuationMigrations = sqliteTable("valuation_migrations", {
  name: text("name").primaryKey(),
});

export const valuationBuilds = sqliteTable("valuation_builds", {
  hash: text("hash").primaryKey(),
  sourceGzip: text("source_gzip").notNull(),
});

/** One immutable revision. research_reports points at the currently published revision for a day. */
export const valuationRuns = sqliteTable("valuation_runs", {
  id: text("id").primaryKey(),
  parentId: text("parent_id").references((): AnySQLiteColumn => valuationRuns.id),
  ticker: text("ticker").notNull(),
  reportDate: text("report_date").notNull(),
  createdAt: text("created_at").notNull(),
  modelVersion: text("model_version").notNull(),
  buildHash: text("build_hash").notNull(),
  inputHash: text("input_hash").notNull(),
  contentHash: text("content_hash").notNull(),
  replayJson: text("replay_json"),
  markdown: text("markdown").notNull(),
  sidecarJson: text("sidecar_json"),
}, t => [index("valuation_runs_ticker_date").on(t.ticker, t.reportDate)]);

/** Durable export queue. A null run requests removal of the two dated exports. */
export const reportExports = sqliteTable("report_exports", {
  relativePath: text("relative_path").primaryKey(),
  runId: text("run_id").references(() => valuationRuns.id),
});

export const researchReports = sqliteTable("research_reports", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  ticker: text("ticker").notNull(),             // e.g. "CBA.AX"
  companyName: text("company_name"),
  reportDate: text("report_date").notNull(),    // ISO date "2026-05-03"
  verdict: text("verdict"),                     // "buy" | "watch" | "avoid" | "hold"
  intrinsicValueLow: real("intrinsic_value_low"),
  intrinsicValueHigh: real("intrinsic_value_high"),
  fairValue: real("fair_value"), // per unit, AUD
  valuationRunId: text("valuation_run_id").references(() => valuationRuns.id),
  marginOfSafety: real("margin_of_safety"),     // % at time of report
  buyBelow: real("buy_below"),                  // Published model buy threshold
  sellAbove: real("sell_above"),                // Published model sell threshold
  filePath: text("file_path"),                  // relative path to .md file
  generatedBy: text("generated_by").default("claude"),
  createdAt: text("created_at").default(sql`(datetime('now'))`),
}, t => [uniqueIndex("research_current_revision").on(t.ticker, t.reportDate)
  .where(sql`${t.valuationRunId} IS NOT NULL`)]);

// Watchlist — stocks being monitored, not yet bought
export const watchlist = sqliteTable("watchlist", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  ticker: text("ticker").notNull().unique(),
  companyName: text("company_name"),
  sector: text("sector"),
  intrinsicValue: real("intrinsic_value"),      // latest IV estimate from research
  targetBuyPrice: real("target_buy_price"),     // price at which to alert (IV × (1 - MOS threshold))
  marginOfSafetyThreshold: real("margin_of_safety_threshold").default(0.30),
  whyWatching: text("why_watching"),
  alertEnabled: integer("alert_enabled", { mode: "boolean" }).default(true),
  addedAt: text("added_at").default(sql`(datetime('now'))`),
});

// Stock picks — every investment thesis, tracked through its lifecycle
export const stockPicks = sqliteTable("stock_picks", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  ticker: text("ticker").notNull(),
  companyName: text("company_name"),
  entryPrice: real("entry_price"),
  targetPrice: real("target_price"),            // IV estimate at time of pick
  thesis: text("thesis"),                       // 2-3 sentence summary
  moatType: text("moat_type"),
  status: text("status").default("watching"),  // "watching" | "bought" | "sold"
  boughtDate: text("bought_date"),
  soldDate: text("sold_date"),
  soldPrice: real("sold_price"),
  notes: text("notes"),
  createdAt: text("created_at").default(sql`(datetime('now'))`),
  updatedAt: text("updated_at").default(sql`(datetime('now'))`),
});

// Portfolio holdings — current positions
export const portfolioHoldings = sqliteTable("portfolio_holdings", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  ticker: text("ticker").notNull(),
  companyName: text("company_name"),
  sector: text("sector"),
  shares: real("shares").notNull(),
  avgCost: real("avg_cost").notNull(),          // average cost per share AUD
  boughtDate: text("bought_date"),
  account: text("account").default("personal"),  // "personal" | "super" | "maxwell"
  source: text("source").default("manual"),    // "manual" | "sharesight" | "super"
  manualPrice: real("manual_price"),           // for managed funds/super not on Yahoo Finance
  priceType: text("price_type").default("live"), // "live" | "manual"
  notes: text("notes"),
  updatedAt: text("updated_at").default(sql`(datetime('now'))`),
}, (t) => [uniqueIndex("portfolio_holdings_ticker_account").on(t.ticker, t.account)]);

// Price cache — 15-minute TTL, reduces Yahoo Finance calls
export const priceCache = sqliteTable("price_cache", {
  ticker: text("ticker").primaryKey(),
  lastPrice: real("last_price"),
  previousClose: real("previous_close"),
  currency: text("currency").default("AUD"),
  marketCap: real("market_cap"),
  peRatio: real("pe_ratio"),
  fiftyTwoWeekHigh: real("fifty_two_week_high"),
  fiftyTwoWeekLow: real("fifty_two_week_low"),
  fetchedAt: text("fetched_at").default(sql`(datetime('now'))`),
});

// Metal transactions — physical gold, silver, platinum, palladium (weight-based,
// not share-based). Current holdings are always derived from this ledger (see
// lib/metals.ts getMetalPositions) rather than stored as a separate snapshot.
// Historical Perth Mint / GoldPass gold transactions were bulk-imported from
// account statements (scripts/import-gold-transactions.ts). ounces is signed
// (positive = acquired, negative = disposed) so SUM(ounces) per account+metal
// reconciles to the metal_holdings snapshot for that account+metal.
export const metalTransactions = sqliteTable("metal_transactions", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  metal: text("metal").notNull(),              // "gold" | "silver" | "platinum" | "palladium"
  type: text("type").notNull(),                // "buy" | "sell" | "transfer_in" | "transfer_out"
  date: text("date").notNull(),                // ISO date "2023-08-13"
  ounces: real("ounces").notNull(),             // signed troy oz: + acquired, - disposed
  pricePerOzAud: real("price_per_oz_aud"),      // execution metal price per oz (AUD)
  feeAud: real("fee_aud"),
  totalAud: real("total_aud"),                  // signed net cash effect: - for a buy, + for a sell
  avgCostAudAfter: real("avg_cost_aud_after"),  // running weighted-avg cost/oz immediately after this row
  realizedGainAud: real("realized_gain_aud"),   // sells only: (price - prior avg cost) * ounces sold
  account: text("account").default("personal"), // "personal" | "maxwell"
  source: text("source"),                       // "Perth Mint GoldPass" | "Perth Mint Storage"
  orderId: text("order_id"),
  notes: text("notes"),
  createdAt: text("created_at").default(sql`(datetime('now'))`),
});

// Fund/managed-investment transactions — unit-based holdings (e.g. super fund
// options) priced per unit rather than per share. Mirrors metal_transactions:
// current position for a (ticker, account) is derived by replaying this
// ledger in date order (see lib/funds.ts getFundPosition), then written onto
// the matching portfolio_holdings row so the rest of the app is unaffected.
// units is signed (positive = bought, negative = sold). The first row for a
// given (ticker, account) is typically a synthetic "opening_balance" entry
// carrying forward pre-ledger history, so SUM(units) reconciles to a known
// confirmed total rather than starting from zero.
export const fundTransactions = sqliteTable("fund_transactions", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  ticker: text("ticker").notNull(),             // fund APIR code, e.g. "FSF0581AU"
  type: text("type").notNull(),                 // "opening_balance" | "contribution" | "fee_rebate" | "rollover_withdrawal" | "tax"
  date: text("date").notNull(),                 // ISO date "2025-07-14"
  units: real("units").notNull(),               // signed: + bought, - sold
  unitPrice: real("unit_price"),                // unit price at transaction (null for opening_balance)
  grossAud: real("gross_aud"),                  // before-tax amount (unsigned), if applicable
  taxAud: real("tax_aud"),                      // tax withheld (unsigned), if applicable
  netAud: real("net_aud"),                      // after-tax dollar amount that bought/sold the units (unsigned)
  avgCostAudAfter: real("avg_cost_aud_after"),  // running weighted-avg cost/unit immediately after this row
  realizedGainAud: real("realized_gain_aud"),   // sells only: (unit price - prior avg cost) * units sold
  account: text("account").default("super"),    // "super" | "personal" | "maxwell"
  source: text("source"),                       // e.g. "Colonial First State - FirstChoice Wholesale Personal Super"
  notes: text("notes"),                         // e.g. "Super Guarantee from Fable Food Pty Ltd"
  createdAt: text("created_at").default(sql`(datetime('now'))`),
});

// Valuation assumption overrides — layered on top of the git-versioned file
// defaults by the valuation engine's resolver. scope = "global" | a sector name
// | a ticker; more specific scopes win. File defaults remain the audit baseline.
export const valuationAssumptions = sqliteTable("valuation_assumptions", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  scope: text("scope").notNull(),          // "global" | sector | ticker (e.g. "CSL.AX")
  key: text("key").notNull(),              // e.g. "riskFreeRate", "terminalGrowth"
  value: real("value").notNull(),
  note: text("note"),
  updatedAt: text("updated_at").default(sql`(datetime('now'))`),
}, (t) => [uniqueIndex("valuation_assumptions_scope_key").on(t.scope, t.key)]);

// Alert log — history of triggered alerts
export const alertLog = sqliteTable("alert_log", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  ticker: text("ticker").notNull(),
  alertType: text("alert_type"),               // "buy_zone" | "sell_zone" | "zone_exit" | "fv_change" | "verdict_change"
  triggerPrice: real("trigger_price"),
  targetPrice: real("target_price"),
  marginOfSafety: real("margin_of_safety"),
  triggeredAt: text("triggered_at").default(sql`(datetime('now'))`),
  dismissed: integer("dismissed", { mode: "boolean" }).default(false),
  // Inbox columns. lib/alerts.ts adds them to an existing database on first use.
  read: integer("read", { mode: "boolean" }).default(false),
  confidence: text("confidence"),              // "verified" | "provisional" | "manual"
  detail: text("detail"),                      // zone left, or the change in words
});

// News items — deduped per-holding news store powering the dashboard "what moved
// my holdings" digest. Items accumulate across irregular visits (we never drop
// unseen news); each is classified by Haiku for sentiment/impact/thesis-relevance.
export const newsItems = sqliteTable("news_items", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  ticker: text("ticker").notNull(),
  title: text("title").notNull(),
  url: text("url"),
  publishedAt: text("published_at"),            // ISO date (or raw relative string)
  summary: text("summary"),                     // source snippet
  sentiment: text("sentiment"),                 // "positive" | "neutral" | "negative"
  impact: text("impact"),                       // "high" | "medium" | "low"
  thesisFlag: integer("thesis_flag", { mode: "boolean" }).default(false),
  thesisNote: text("thesis_note"),              // which assumption it touches, if any
  aiSummary: text("ai_summary"),                // one-line Haiku take
  seen: integer("seen", { mode: "boolean" }).default(false),
  fetchedAt: text("fetched_at").default(sql`(datetime('now'))`),
}, (t) => [uniqueIndex("news_items_ticker_url").on(t.ticker, t.url)]);

// Morningstar reference data — periodically imported from a Morningstar portfolio
// CSV export (the user has a personal subscription but no API entitlement, so the
// data is pulled by hand and uploaded). One row per (ticker, asOfDate) snapshot so
// history is preserved; reports use the latest snapshot. Parsing is intentionally
// tolerant (see lib/morningstar.ts) — the export's columns/format may change.
export const morningstarData = sqliteTable("morningstar_data", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  ticker: text("ticker").notNull(),              // normalised, e.g. "CSL.AX"
  holdingName: text("holding_name"),             // raw name as exported
  economicMoat: text("economic_moat"),           // "None" | "Narrow" | "Wide"
  priceToFairValue: real("price_to_fair_value"), // Morningstar Price/Fair Value ratio
  starRating: integer("star_rating"),            // 1–5, if the export includes it
  uncertainty: text("uncertainty"),              // "Low" | "Medium" | … if present
  capitalAllocation: text("capital_allocation"), // "Poor"|"Standard"|"Exemplary" if present
  fairValueType: text("fair_value_type"),        // "quantitative" | "analyst" | null (user-noted)
  asOfDate: text("as_of_date").notNull(),        // ISO date the data reflects (from filename)
  importedAt: text("imported_at").default(sql`(datetime('now'))`),
}, (t) => [uniqueIndex("morningstar_data_ticker_asof").on(t.ticker, t.asOfDate)]);

// Per-ticker fetch pointer — drives "fetch everything since the last recorded
// fetch" so a user who opens the app irregularly never misses news.
export const newsFetchState = sqliteTable("news_fetch_state", {
  ticker: text("ticker").primaryKey(),
  lastFetchedAt: text("last_fetched_at"),       // ISO datetime of last successful fetch
  lastError: text("last_error"),
  updatedAt: text("updated_at").default(sql`(datetime('now'))`),
});

// Universe screen — one run per pass over the index list (see lib/screener).
// finished_at stays null while a run is in progress so the job can resume it.
export const screenRuns = sqliteTable("screen_runs", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  startedAt: text("started_at").notNull(),
  finishedAt: text("finished_at"),
  universeAsOf: text("universe_as_of"),
  universeSize: integer("universe_size").notNull(),
  // JSON array of tickers that passed the screen when the run completed; null
  // for runs that never completed or finished before this was recorded.
  // Added by ensureScreenTables on older databases.
  passingTickers: text("passing_tickers"),
});

// Latest screen result per ticker. metrics_json holds, per metric, the value,
// a status of pass | fail | gap | na and a note. status "error" means the
// provider returned nothing for the ticker, which is a data gap, not a fail.
export const screenResults = sqliteTable("screen_results", {
  ticker: text("ticker").primaryKey(),             // "CBA.AX"
  runId: integer("run_id").notNull(),
  companyName: text("company_name"),
  sector: text("sector"),                          // index (GICS) sector
  industry: text("industry"),                      // Yahoo industry
  kind: text("kind"),                              // "bank" | "insurer" | "reit" | null
  status: text("status").notNull(),                // "ok" | "error"
  error: text("error"),
  price: real("price"),
  marketCap: real("market_cap"),
  pe: real("pe"),
  pb: real("pb"),
  roeAvg: real("roe_avg"),                         // fraction, mean of roe_years years
  roeYears: integer("roe_years"),
  netMargin: real("net_margin"),                   // fraction
  debtToEquity: real("debt_to_equity"),            // ratio
  interestCover: real("interest_cover"),
  fcfPositiveYears: integer("fcf_positive_years"), // of the last 3
  passes: integer("passes").notNull().default(0),
  fails: integer("fails").notNull().default(0),
  gaps: integer("gaps").notNull().default(0),
  notApplicable: integer("not_applicable").notNull().default(0),
  metricsJson: text("metrics_json"),
  latestStatementDate: text("latest_statement_date"),
  screenedAt: text("screened_at").notNull(),
});

// ── Portfolio accuracy (appended) ──────────────────────────────────────────
// These tables are created on demand by lib/portfolio-schema.ts
// (ensurePortfolioSchema), so existing databases need no manual migration.

// Per-holding facts captured at sync time. Kept beside portfolio_holdings so
// existing readers of that table are unaffected.
export const holdingFacts = sqliteTable("holding_facts", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  ticker: text("ticker").notNull(),
  account: text("account").notNull(),
  sharesightHoldingId: integer("sharesight_holding_id"),
  costMethod: text("cost_method"),               // "dollar_fields" | "percent_fallback"
  costBaseAud: real("cost_base_aud"),            // total cost base used for avg cost
  percentCostBaseAud: real("percent_cost_base_aud"), // old percentage-derived figure, for comparison only
  valueAud: real("value_aud"),                   // Sharesight market value at sync
  unitPriceAud: real("unit_price_aud"),          // value / quantity at sync
  capitalGainAud: real("capital_gain_aud"),
  payoutGainAud: real("payout_gain_aud"),        // dividends and distributions received
  currencyGainAud: real("currency_gain_aud"),
  priceDate: text("price_date"),                 // ISO date the unit or manual price was observed
  priceSource: text("price_source"),             // "sharesight" | "manual"
  syncedAt: text("synced_at"),
}, (t) => [uniqueIndex("holding_facts_ticker_account").on(t.ticker, t.account)]);

// A position removed by a sync is recorded here so realised results survive.
export const closedPositions = sqliteTable("closed_positions", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  ticker: text("ticker").notNull(),
  account: text("account").notNull(),
  companyName: text("company_name"),
  sector: text("sector"),
  shares: real("shares"),                        // units held at the last sync before closing
  avgCost: real("avg_cost"),
  costBaseAud: real("cost_base_aud"),
  lastValueAud: real("last_value_aud"),          // market value at the last sync before closing
  capitalGainAud: real("capital_gain_aud"),      // as at the last sync before closing
  payoutGainAud: real("payout_gain_aud"),
  currencyGainAud: real("currency_gain_aud"),
  firstBoughtDate: text("first_bought_date"),
  closedAt: text("closed_at").notNull(),         // date of the sync that found it gone
  source: text("source"),
});

// Dated cash flows from Sharesight trades and payouts. amountAud is signed from
// the investor's side: negative = money invested, positive = money received.
export const portfolioCashFlows = sqliteTable("portfolio_cash_flows", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  externalId: text("external_id").notNull().unique(), // "trade:123" | "payout:456"
  account: text("account").notNull(),
  ticker: text("ticker").notNull(),
  date: text("date").notNull(),
  kind: text("kind").notNull(),                  // "buy" | "sell" | "payout"
  amountAud: real("amount_aud").notNull(),
  frankingCreditAud: real("franking_credit_aud"),
  quantity: real("quantity"),
});

// Exchange trade time of each cached quote, so a halted or delisted stock's
// last trade is not presented as a current price.
export const priceMarketTimes = sqliteTable("price_market_times", {
  ticker: text("ticker").primaryKey(),
  marketTime: text("market_time"),               // ISO time of the last trade the price came from
});

// ── Morningstar Investor captures ─────────────────────────────────────────
// Read in the browser pane by Claude on request (scripts/morningstar-extractor.browser.js)
// and created on first use by lib/morningstar-capture.ts. as_of is the Sydney capture date.

// One stock page: the analyst's fair value and ratings, the analysis text and the tables.
export const morningstarStocks = sqliteTable("morningstar_stocks", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  ticker: text("ticker").notNull(),              // "CBA.AX"
  asOf: text("as_of").notNull(),
  capturedAt: text("captured_at").notNull(),
  name: text("name"),
  fairValue: real("fair_value"),                 // AUD per share
  closePrice: real("close_price"),
  closeDate: text("close_date"),
  assessment: text("assessment"),                // "Overvalued (54% Premium)" | "Fairly Valued" …
  stars: integer("stars"),
  uncertainty: text("uncertainty"),
  moat: text("moat"),
  capitalAllocation: text("capital_allocation"),
  oneStarPrice: real("one_star_price"),
  fiveStarPrice: real("five_star_price"),
  costOfEquity: real("cost_of_equity"),          // fraction, read from the fair value text when stated
  analyst: text("analyst"),
  latestNoteTitle: text("latest_note_title"),
  latestNoteDate: text("latest_note_date"),
  analysisJson: text("analysis_json"),           // [{kind,title,author,date,rating,text}]
  keyMetricsJson: text("key_metrics_json"),      // {tableTitle: rows[][]}
  valuationJson: text("valuation_json"),
  dividendsJson: text("dividends_json"),
});

// Morningstar's own five-year estimates (Forecast tab), not a market consensus.
export const morningstarForecasts = sqliteTable("morningstar_forecasts", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  ticker: text("ticker").notNull(),
  asOf: text("as_of").notNull(),
  estimatesAsOf: text("estimates_as_of"),        // the "as of" date the page states
  capturedAt: text("captured_at").notNull(),
  tablesJson: text("tables_json").notNull(),
});

// The analyst-rated Australian stocks screener: every covered stock, five views merged.
export const morningstarScreen = sqliteTable("morningstar_screen", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  ticker: text("ticker").notNull(),
  asOf: text("as_of").notNull(),
  name: text("name"),
  stars: integer("stars"),
  priceToFairValue: real("price_to_fair_value"),
  pe: real("pe"),
  priceToCashFlow: real("price_to_cash_flow"),
  pb: real("pb"),
  moat: text("moat"),
  roe: real("roe"),                              // fractions from here down where the page shows %
  roa: real("roa"),
  netMargin: real("net_margin"),
  uncertainty: text("uncertainty"),
  debtToEquity: real("debt_to_equity"),
  interestCoverage: real("interest_coverage"),
  quickRatio: real("quick_ratio"),
  dividendYield: real("dividend_yield"),
  payoutRatio: real("payout_ratio"),
  frankingPct: real("franking_pct"),
  revenueGrowth3y: real("revenue_growth_3y"),
  epsGrowth3y: real("eps_growth_3y"),
  return1y: real("return_1y"),
  return5y: real("return_5y"),
  return10y: real("return_10y"),
});

// Dated analyst notes from the Latest Research list.
export const morningstarResearch = sqliteTable("morningstar_research", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  ticker: text("ticker").notNull(),
  date: text("date").notNull(),
  title: text("title").notNull(),
  companyName: text("company_name"),
  exchange: text("exchange"),
  analyst: text("analyst"),
  noteType: text("note_type"),
  capturedAt: text("captured_at").notNull(),
});
