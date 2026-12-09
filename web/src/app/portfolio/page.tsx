"use client";
import { useEffect, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import PriceRangeChart, { type LensPrice } from "@/components/PriceRangeChart";
import type { PortfolioReport, ReportRow, ReturnFigure, ScopeReport, Slice } from "@/lib/portfolio-report";

type Holding = {
  id: number;
  ticker: string;
  shares: number;
  avgCost: number;
  account: string | null;
  hasLedger?: boolean;
};

// Latest valuation and current threshold decision for a holding.
type Consensus = {
  consensusBuyBelow: number | null;
  consensusSellAbove: number | null;
  lenses: LensPrice[];
  fairValue: number | null;
};

type FundTransaction = {
  id: number;
  ticker: string;
  type: string;
  date: string;
  units: number;
  unitPrice: number | null;
  netAud: number | null;
  avgCostAudAfter: number | null;
  realizedGainAud: number | null;
  account: string | null;
  notes: string | null;
};

const ACCOUNT_LABELS: Record<string, string> = {
  personal: "My Portfolio",
  super: "Superannuation",
  maxwell: "Maxwell's Portfolio",
};
const ACCOUNT_ORDER = ["personal", "super", "maxwell"];
const CLASS_LABELS: Record<string, string> = { shares: "Shares", super: "Super", metals: "Metals" };

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
// Formats an ISO "YYYY-MM-DD" string without going through Date/timezone conversion.
function formatIsoDate(iso: string): string {
  const [y, m, d] = iso.slice(0, 10).split("-").map(Number);
  return `${d} ${MONTHS[m - 1]} ${y}`;
}
/** A date-only value is shown as a date; a full timestamp also shows the local time. */
function formatAsOf(value: string | null): string {
  if (!value) return "date not recorded";
  if (value.length <= 10) return formatIsoDate(value);
  return new Date(value).toLocaleString("en-AU", { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" });
}
const money = (n: number, digits = 0) => `$${Math.abs(n).toLocaleString("en-AU", { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
const signedMoney = (n: number) => `${n >= 0 ? "+" : "−"}${money(n)}`;
const signedPct = (n: number, digits = 1) => `${n >= 0 ? "+" : "−"}${Math.abs(n).toFixed(digits)}%`;
const tone = (n: number | null | undefined) => n == null ? "" : n >= 0 ? "text-emerald-400" : "text-red-400";
const today = () => new Date().toLocaleDateString("sv-SE");

const VERDICT_STYLES: Record<string, string> = {
  buy: "text-emerald-300 bg-emerald-950 border-emerald-900",
  watch: "text-amber-300 bg-amber-950 border-amber-900",
  hold: "text-sky-300 bg-sky-950 border-sky-900",
  avoid: "text-red-300 bg-red-950 border-red-900",
};

function Stat({ label, value, sub, valueClass, title }: { label: string; value: string; sub?: string | null; valueClass?: string; title?: string }) {
  return (
    <div className="text-right" title={title}>
      <p className="text-xs text-zinc-400">{label}</p>
      <p className={`font-medium ${valueClass ?? ""}`}>{value}</p>
      {sub && <p className="text-[11px] text-zinc-500">{sub}</p>}
    </div>
  );
}

function AllocationList({ title, slices, limit }: { title: string; slices: Slice[]; limit?: number }) {
  const shown = limit ? slices.slice(0, limit) : slices;
  const rest = limit ? slices.slice(limit) : [];
  return (
    <div className="space-y-2">
      <p className="text-xs text-zinc-400 uppercase tracking-wide">{title}</p>
      {shown.map(s => (
        <div key={s.key} className="space-y-0.5">
          <div className="flex justify-between gap-3 text-xs">
            <span className="text-zinc-300 truncate">{s.label}</span>
            <span className="text-zinc-400 whitespace-nowrap">{s.pct.toFixed(1)}% · {money(s.value)}</span>
          </div>
          <div className="h-1.5 rounded bg-zinc-800">
            <div className="h-1.5 rounded bg-sky-500" style={{ width: `${Math.min(100, s.pct)}%` }} />
          </div>
        </div>
      ))}
      {rest.length > 0 && (
        <p className="text-[11px] text-zinc-500">
          {rest.length} more · {rest.reduce((s, r) => s + r.pct, 0).toFixed(1)}%
        </p>
      )}
    </div>
  );
}

function returnText(figure: ReturnFigure | undefined): { value: string; sub: string } {
  const mw = figure?.moneyWeighted;
  if (!mw) return { value: "—", sub: "needs dated trades" };
  const since = `since ${formatIsoDate(mw.from)}`;
  return mw.annualisedPct != null
    ? { value: `${signedPct(mw.annualisedPct)} p.a.`, sub: since }
    : { value: signedPct(mw.periodPct), sub: `${since} · under a year, not annualised` };
}

function ScopeSummary({ scope }: { scope: ScopeReport }) {
  const overall = returnText(scope.returns);
  const hurdle = scope.hurdle;
  const cards = [
    { label: "Current value", value: scope.priced > 0 ? money(scope.value) : "Unavailable",
      sub: `${scope.priced} of ${scope.count} positions priced${scope.staleValue > 0 ? ` · ${money(scope.staleValue)} on old prices` : ""}` },
    { label: "Cost base", value: money(scope.cost), sub: "priced positions with a known cost" },
    { label: "Unrealised gain", value: scope.unrealisedPct != null ? `${signedMoney(scope.unrealised)} (${signedPct(scope.unrealisedPct)})` : "—",
      sub: "price change only", color: tone(scope.unrealised) },
    { label: "Dividends received", value: money(scope.income),
      sub: scope.frankingCreditsEstimate > 0 ? `plus about ${money(scope.frankingCreditsEstimate)} franking credits (estimate, not in returns)` : "on open share holdings, from Sharesight" },
    { label: "Realised", value: signedMoney(scope.realised), sub: "closed positions and past sales", color: tone(scope.realised) },
    { label: "Total return (simple)", value: scope.totalReturnPct != null ? `${signedMoney(scope.totalGain)} (${signedPct(scope.totalReturnPct)})` : signedMoney(scope.totalGain),
      sub: "gain ÷ current cost base, not annualised", color: tone(scope.totalGain) },
  ];
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {cards.map(c => (
          <Card key={c.label} className="bg-zinc-900 border-zinc-800">
            <CardHeader className="pb-1"><CardTitle className="text-xs text-zinc-400 font-medium uppercase tracking-wide">{c.label}</CardTitle></CardHeader>
            <CardContent>
              <p className={`text-lg font-bold ${c.color ?? ""}`}>{c.value}</p>
              <p className="text-[11px] text-zinc-500 mt-0.5">{c.sub}</p>
            </CardContent>
          </Card>
        ))}
      </div>

      <Card className="bg-zinc-900 border-zinc-800">
        <CardHeader className="pb-1"><CardTitle className="text-xs text-zinc-400 font-medium uppercase tracking-wide">Annualised return (money-weighted)</CardTitle></CardHeader>
        <CardContent className="space-y-3">
          <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
            <p className={`text-2xl font-bold ${tone(scope.returns.moneyWeighted?.annualisedPct ?? scope.returns.moneyWeighted?.periodPct)}`}>{overall.value}</p>
            <p className="text-xs text-zinc-500">{overall.sub}</p>
            {hurdle.met != null && (
              <span className={`text-xs px-2 py-0.5 rounded border ${hurdle.met ? "text-emerald-300 border-emerald-900 bg-emerald-950" : "text-amber-300 border-amber-900 bg-amber-950"}`}>
                {hurdle.met ? "Above" : "Below"} the {hurdle.pct}% hurdle by {Math.abs(hurdle.annualisedPct! - hurdle.pct).toFixed(1)} points
              </span>
            )}
            {hurdle.met == null && <span className="text-xs text-zinc-500">Cannot be compared with the {hurdle.pct}% hurdle yet</span>}
          </div>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 text-sm">
            {(["shares", "super", "metals"] as const).filter(k => scope.returnsByClass[k]).map(k => {
              const r = returnText(scope.returnsByClass[k]);
              return (
                <div key={k} title={scope.returnsByClass[k]!.basis}>
                  <p className="text-xs text-zinc-400">{CLASS_LABELS[k]}</p>
                  <p className="font-medium">{r.value}</p>
                  <p className="text-[11px] text-zinc-500">{r.sub}</p>
                </div>
              );
            })}
            {scope.benchmark && (
              <div title={scope.benchmark.note}>
                <p className="text-xs text-zinc-400">{scope.benchmark.symbol.replace(".AX", "")} with the same share cash flows</p>
                <p className="font-medium">
                  {scope.benchmark.annualisedPct != null ? `${signedPct(scope.benchmark.annualisedPct)} p.a.`
                    : scope.benchmark.periodPct != null ? signedPct(scope.benchmark.periodPct) : "—"}
                </p>
                <p className="text-[11px] text-zinc-500">
                  {scope.benchmark.annualisedPct != null && scope.benchmark.sharesAnnualisedPct != null
                    ? `shares ${scope.benchmark.sharesAnnualisedPct >= scope.benchmark.annualisedPct ? "ahead" : "behind"} by ${Math.abs(scope.benchmark.sharesAnnualisedPct - scope.benchmark.annualisedPct).toFixed(1)} points`
                    : scope.benchmark.note}
                </p>
              </div>
            )}
          </div>
          <p className="text-[11px] text-zinc-500">
            Money-weighted means each dollar is counted for the time it was invested, using dated trades, dividends, super contributions and metal purchases.
            {scope.returns.excluded.length > 0 && ` Left out for lack of a complete dated history or a price: ${scope.returns.excluded.join(", ")}.`}
            {scope.returnsByClass.super && " Super is measured from its ledger opening balance at recorded cost."}
          </p>
        </CardContent>
      </Card>

      <Card className="bg-zinc-900 border-zinc-800">
        <CardHeader className="pb-1"><CardTitle className="text-xs text-zinc-400 font-medium uppercase tracking-wide">Allocation</CardTitle></CardHeader>
        <CardContent className="space-y-4">
          {scope.warnings.length > 0 && (
            <ul className="text-xs text-amber-300 bg-amber-950/40 border border-amber-900 rounded px-3 py-2 space-y-1">
              {scope.warnings.map(w => <li key={w}>{w}</li>)}
            </ul>
          )}
          <div className="grid grid-cols-1 gap-6 md:grid-cols-3">
            <AllocationList title="By asset class" slices={scope.byAssetClass} />
            <AllocationList title="By sector" slices={scope.bySector} />
            <AllocationList title="By single name" slices={scope.byName} limit={8} />
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

export default function PortfolioPage() {
  const [holdings, setHoldings] = useState<Holding[]>([]);
  const [report, setReport] = useState<PortfolioReport | null>(null);
  const [reportError, setReportError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [showAdd, setShowAdd] = useState(false);
  const [form, setForm] = useState({ ticker: "", companyName: "", sector: "", shares: "", avgCost: "", manualPrice: "", account: "personal" });
  const [addError, setAddError] = useState<string | null>(null);
  const [editingPrice, setEditingPrice] = useState<{ id: number; value: string; date: string; error?: string } | null>(null);
  const [addMode, setAddMode] = useState<"add" | "replace" | null>(null);
  const [syncing, setSyncing] = useState<string | null>(null);
  const [syncMsg, setSyncMsg] = useState<string | null>(null);
  const [refused, setRefused] = useState<{ portfolioId: string; account: string; label: string; closing: string[] } | null>(null);
  const [consensus, setConsensus] = useState<Record<string, Consensus>>({});
  const [fundTransactions, setFundTransactions] = useState<FundTransaction[]>([]);
  const [showFundHistory, setShowFundHistory] = useState<Record<number, boolean>>({});
  const [showClosed, setShowClosed] = useState(false);

  async function load() {
    const [res, summaryRes, consensusRes, fundTxRes] = await Promise.all([
      fetch("/api/portfolio"),
      fetch("/api/portfolio/summary"),
      fetch("/api/portfolio/consensus"),
      fetch("/api/portfolio/fund-transactions"),
    ]);
    setHoldings(await res.json());
    const summary = await summaryRes.json().catch(() => ({ error: "The portfolio report could not be read." }));
    if (summary.error) { setReport(null); setReportError(summary.error); }
    else { setReport(summary); setReportError(null); }
    const cData = await consensusRes.json();
    if (!cData.error) setConsensus(cData);
    setFundTransactions(await fundTxRes.json());
    setLoading(false);
  }

  useEffect(() => { load(); }, []);

  async function handleSync(portfolioId: string, account: string, label: string, force = false) {
    setSyncing(account);
    setSyncMsg(null);
    setRefused(null);
    try {
      const res = await fetch(`/api/sharesight/sync?portfolioId=${portfolioId}&account=${account}${force ? "&force=1" : ""}`, { method: "POST" });
      const data = await res.json();
      if (data.ok) {
        const notes = [
          data.closed?.length ? `closed: ${data.closed.join(", ")}` : null,
          data.percentFallback?.length ? `cost base estimated from a percentage for ${data.percentFallback.join(", ")}` : null,
          data.activity?.error ? `trades and dividends not updated (${data.activity.error})` : null,
        ].filter(Boolean);
        setSyncMsg(`✓ Synced ${data.synced} holdings for ${label}${notes.length ? ` · ${notes.join(" · ")}` : ""}`);
        load();
      } else if (data.refused) {
        setRefused({ portfolioId, account, label, closing: data.closing ?? [] });
        setSyncMsg(`Sync stopped: ${data.error}`);
      } else if (data.error?.includes("invalid_grant") || data.error?.includes("refresh")) {
        setSyncMsg(`Re-authorisation needed — visit /api/sharesight/callback to reconnect Sharesight`);
      } else {
        setSyncMsg(`Sync failed: ${data.error}`);
      }
    } catch {
      setSyncMsg("Sync failed — check server logs");
    } finally {
      setSyncing(null);
    }
  }

  async function handleAdd(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setAddError(null);
    const typed = form.ticker.trim().toUpperCase();
    const existing = holdings.find((h) => !h.hasLedger && (h.account ?? "personal") === form.account &&
      (h.ticker === typed || h.ticker === `${typed}.AX`));
    if (existing && !addMode) {
      setAddError(`${existing.ticker} is already in this portfolio — choose "Add to position" or "Replace position" below.`);
      return;
    }
    const res = await fetch("/api/portfolio", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...form,
        shares: parseFloat(form.shares),
        avgCost: parseFloat(form.avgCost) || 0,
        manualPrice: form.manualPrice ? parseFloat(form.manualPrice) : null,
        mode: existing ? addMode : undefined,
      }),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      setAddError(data.error ?? "Failed to save holding.");
      return;
    }
    setAddMode(null);
    setForm({ ticker: "", companyName: "", sector: "", shares: "", avgCost: "", manualPrice: "", account: "personal" });
    setShowAdd(false);
    load();
  }

  async function handleRemove(id: number) {
    await fetch(`/api/portfolio/${id}`, { method: "DELETE" });
    load();
  }

  async function handleSaveManualPrice(id: number) {
    if (!editingPrice) return;
    const res = await fetch(`/api/portfolio/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ manualPrice: parseFloat(editingPrice.value), priceDate: editingPrice.date }),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      setEditingPrice({ ...editingPrice, error: data.error ?? "Could not save the price." });
      return;
    }
    setEditingPrice(null);
    load();
  }

  const rows = report?.rows ?? [];
  const accountsToShow = ACCOUNT_ORDER.filter(a => rows.some(r => r.account === a));
  const owner = report?.scopes.find(s => s.scope === "owner");
  const maxwell = report?.scopes.find(s => s.scope === "maxwell");
  const unpriced = report?.scopes.flatMap(s => s.unpriced) ?? [];
  const staleRows = rows.filter(r => r.stale && r.value != null);

  function renderRow(r: ReportRow) {
    const isMetal = r.assetClass === "metals";
    const isManual = r.priceStatus === "manual" || (r.holdingId != null && r.assetClass === "super");
    const con = consensus[r.ticker];
    const txs = r.hasLedger && r.holdingId != null
      ? fundTransactions.filter(t => t.ticker === r.ticker && (t.account ?? "personal") === r.account) : [];
    const lastTx = txs.reduce<string | null>((max, t) => (!max || t.date > max ? t.date : max), null);
    const mw = r.moneyWeighted;
    return (
      <div key={r.key} className="p-4 rounded-lg border border-zinc-800 bg-zinc-900">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <span className={`font-semibold ${isMetal ? "text-amber-400" : ""}`}>{isMetal ? `◆ ${r.ticker[0]}${r.ticker.slice(1).toLowerCase()}` : r.ticker}</span>
              {r.name && <span className="text-zinc-400 text-sm">{r.name}</span>}
              <span className="text-zinc-500 text-xs">{r.sector}</span>
              {r.priceStatus === "manual" && <span className="text-xs text-amber-500 bg-amber-950 px-1.5 py-0.5 rounded">manual price</span>}
              {r.hasLedger && !isMetal && <span className="text-xs text-blue-400 bg-blue-950 px-1.5 py-0.5 rounded">🔒 ledger-derived</span>}
              {r.priceStatus === "unpriced" && <span className="text-xs text-red-300 bg-red-950 px-1.5 py-0.5 rounded">no price · not in totals</span>}
              {r.priceStatus === "sharesight" && <span className="text-xs text-amber-300 bg-amber-950 px-1.5 py-0.5 rounded">no market quote · Sharesight price</span>}
              {r.stale && r.priceStatus !== "unpriced" && (
                <span className="text-xs text-amber-300 bg-amber-950 px-1.5 py-0.5 rounded">stale since {formatAsOf(r.priceAsOf)}</span>
              )}
              {r.costMethod === "percent_fallback" && (
                <span className="text-xs text-amber-300 bg-amber-950 px-1.5 py-0.5 rounded" title="Sharesight did not supply a dollar gain, so the cost was derived from its percentage, which may be annualised.">cost estimated</span>
              )}
            </div>
            <p className="text-zinc-500 text-xs mt-0.5">
              {r.units.toLocaleString("en-AU", { maximumFractionDigits: 4 })} {isMetal ? "oz" : "units"}
              {r.avgCost != null ? ` @ $${r.avgCost.toFixed(isMetal ? 2 : 4)} avg` : " · cost unknown"}
              {r.firstBought ? ` · first bought ${formatIsoDate(r.firstBought)}` : ""}
            </p>
            {r.priceNote && <p className={`text-[11px] mt-0.5 ${r.stale || r.priceStatus === "unpriced" ? "text-amber-400" : "text-zinc-600"}`}>{r.priceNote}</p>}
            {lastTx && <p className="text-zinc-600 text-[11px] mt-0.5">Last recorded transaction: {formatIsoDate(lastTx)}</p>}
            {isMetal && <a href="/metals" className="text-[11px] text-zinc-500 underline underline-offset-2 hover:text-zinc-300">Metals detail →</a>}
            {isManual && r.holdingId != null && (
              <div className="mt-2 flex items-center gap-2 flex-wrap">
                {editingPrice?.id === r.holdingId ? (
                  <>
                    <Input type="number" step="0.0001" value={editingPrice.value} aria-label="Unit price"
                      onChange={(e) => setEditingPrice({ ...editingPrice, value: e.target.value })}
                      className="bg-zinc-800 border-zinc-700 text-zinc-100 h-7 text-xs w-28" />
                    <Input type="date" value={editingPrice.date} max={today()} aria-label="Price date"
                      onChange={(e) => setEditingPrice({ ...editingPrice, date: e.target.value })}
                      className="bg-zinc-800 border-zinc-700 text-zinc-100 h-7 text-xs w-36" />
                    <Button size="sm" onClick={() => handleSaveManualPrice(r.holdingId!)} className="h-7 text-xs bg-zinc-700 hover:bg-zinc-600">Save</Button>
                    <Button size="sm" variant="ghost" onClick={() => setEditingPrice(null)} className="h-7 text-xs text-zinc-500">Cancel</Button>
                    {editingPrice.error && <span className="text-xs text-red-400">{editingPrice.error}</span>}
                  </>
                ) : (
                  <Button size="sm" variant="ghost" onClick={() => setEditingPrice({ id: r.holdingId!, value: String(r.price ?? ""), date: today() })} className="h-7 text-xs text-zinc-500 hover:text-zinc-200 px-0">
                    {r.price != null ? `Unit price $${r.price.toFixed(4)} as of ${formatAsOf(r.priceAsOf)} — update` : "Set current unit price"}
                  </Button>
                )}
              </div>
            )}
          </div>
          <div className="flex flex-wrap items-start gap-x-5 gap-y-2 text-sm">
            <Stat label="Price" value={r.price != null ? money(r.price, r.priceStatus === "manual" ? 4 : 2) : "—"}
              sub={r.price != null ? `as of ${formatAsOf(r.priceAsOf)}` : null} valueClass={r.stale ? "text-amber-300" : ""} />
            <Stat label="Value" value={r.value != null ? money(r.value) : "—"} sub={r.weightPct != null ? `${r.weightPct.toFixed(1)}% weight` : null} />
            <Stat label="Unrealised" value={r.unrealisedPct != null ? signedPct(r.unrealisedPct) : "—"}
              sub={r.costBase != null ? `cost ${money(r.costBase)}` : null} valueClass={tone(r.unrealisedPct)} />
            <Stat label="Total return" value={r.totalReturnPct != null ? signedPct(r.totalReturnPct) : "—"}
              title={r.moneyWeightedNote ?? undefined}
              sub={mw?.annualisedPct != null ? `${signedPct(mw.annualisedPct)} p.a. money-weighted`
                : r.annualisedSimplePct != null ? `${signedPct(r.annualisedSimplePct)} p.a. simple`
                : r.income ? `incl. ${money(r.income)} dividends` : "simple"}
              valueClass={tone(r.totalReturnPct)} />
            <Stat label="Fair value" value={r.fairValue != null ? `$${r.fairValue.toFixed(2)}` : "—"} title={r.valuationNote ?? undefined} />
            <Stat label="Margin of safety" value={r.marginOfSafetyPct != null ? signedPct(r.marginOfSafetyPct) : "—"}
              valueClass={r.marginOfSafetyPct == null ? "" : r.marginOfSafetyPct >= 30 ? "text-emerald-400" : r.marginOfSafetyPct < 0 ? "text-red-400" : ""} />
            <div className="text-right">
              <p className="text-xs text-zinc-400">Verdict</p>
              {r.verdict
                ? <span className={`inline-block text-xs capitalize px-1.5 py-0.5 rounded border ${VERDICT_STYLES[r.verdict] ?? "text-zinc-300 border-zinc-700"}`}>{r.verdict}</span>
                : <p className="font-medium">—</p>}
              <p className="text-[11px] text-zinc-500">{r.reportDate ? `report ${formatIsoDate(r.reportDate)}` : "no report"}</p>
            </div>
            {r.holdingId != null && (
              <Button variant="ghost" size="sm" onClick={() => handleRemove(r.holdingId!)} className="text-zinc-500 hover:text-red-400 h-7 text-xs">Remove</Button>
            )}
          </div>
        </div>
        {r.valuationNote && r.reportDate && <p className="text-[11px] text-zinc-500 mt-2">{r.valuationNote}</p>}
        {con && con.consensusBuyBelow != null && con.consensusSellAbove != null && (
          <div className="mt-3 pt-3 border-t border-zinc-800/60">
            <span className="text-[10px] uppercase tracking-wide text-zinc-500 font-mono">Model thresholds</span>
            <PriceRangeChart mini lenses={con.lenses} consensusBuyBelow={con.consensusBuyBelow}
              consensusSellAbove={con.consensusSellAbove} fairValue={con.fairValue} currentPrice={r.price} />
          </div>
        )}

        {txs.length > 0 && (
          <div className="mt-3 pt-3 border-t border-zinc-800/60">
            <button type="button" onClick={() => setShowFundHistory(s => ({ ...s, [r.holdingId!]: !s[r.holdingId!] }))}
              className="text-xs text-zinc-500 hover:text-zinc-300 underline underline-offset-2">
              {showFundHistory[r.holdingId!] ? "Hide" : "Show"} transaction history ({txs.length})
            </button>
            {showFundHistory[r.holdingId!] && (
              <div className="mt-2 overflow-x-auto rounded-lg border border-zinc-800">
                <table className="w-full text-xs">
                  <thead className="bg-zinc-900 text-zinc-500 uppercase tracking-wide">
                    <tr>
                      <th className="text-left font-medium px-3 py-2">Date</th>
                      <th className="text-left font-medium px-3 py-2">Type</th>
                      <th className="text-right font-medium px-3 py-2">Units</th>
                      <th className="text-right font-medium px-3 py-2">Unit Price</th>
                      <th className="text-right font-medium px-3 py-2">Net</th>
                      <th className="text-right font-medium px-3 py-2">Avg Cost After</th>
                      <th className="text-right font-medium px-3 py-2">Realized G/L</th>
                      <th className="text-left font-medium px-3 py-2">Notes</th>
                    </tr>
                  </thead>
                  <tbody>
                    {txs.map(t => (
                      <tr key={t.id} className="border-t border-zinc-800 text-zinc-300">
                        <td className="px-3 py-1.5 whitespace-nowrap">{t.date}</td>
                        <td className={`px-3 py-1.5 capitalize whitespace-nowrap ${t.units >= 0 ? "text-emerald-400" : "text-red-400"}`}>{t.type.replace(/_/g, " ")}</td>
                        <td className="px-3 py-1.5 text-right whitespace-nowrap">{t.units.toLocaleString("en-AU", { maximumFractionDigits: 4 })}</td>
                        <td className="px-3 py-1.5 text-right whitespace-nowrap">{t.unitPrice != null ? `$${t.unitPrice.toFixed(4)}` : "—"}</td>
                        <td className="px-3 py-1.5 text-right whitespace-nowrap">{t.netAud != null ? `$${t.netAud.toLocaleString("en-AU", { maximumFractionDigits: 2 })}` : "—"}</td>
                        <td className="px-3 py-1.5 text-right whitespace-nowrap">{t.avgCostAudAfter != null ? `$${t.avgCostAudAfter.toFixed(6)}` : "—"}</td>
                        <td className={`px-3 py-1.5 text-right whitespace-nowrap ${t.realizedGainAud == null ? "" : t.realizedGainAud >= 0 ? "text-emerald-400" : "text-red-400"}`}>
                          {t.realizedGainAud != null ? `${t.realizedGainAud >= 0 ? "+" : ""}$${t.realizedGainAud.toFixed(2)}` : "—"}
                        </td>
                        <td className="px-3 py-1.5 text-zinc-500 whitespace-nowrap">{t.notes ?? "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-8 max-w-6xl">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold">Portfolio</h1>
          <p className="text-zinc-400 text-sm mt-1">
            All accounts · AUD
            {report && ` · prices as of ${formatAsOf(report.pricesAsOf.newest)}`}
            {report?.pricesAsOf.oldest && report.pricesAsOf.oldest.slice(0, 10) !== report.pricesAsOf.newest?.slice(0, 10) && ` · oldest price ${formatAsOf(report.pricesAsOf.oldest)}`}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button onClick={() => handleSync("515525", "personal", "My Portfolio + Super")} disabled={syncing !== null}
            variant="outline" className="border-zinc-700 text-zinc-400 text-sm">
            {syncing === "personal" ? "Syncing…" : "↻ My Portfolio"}
          </Button>
          <Button onClick={() => handleSync("1280686", "maxwell", "Maxwell's Portfolio")} disabled={syncing !== null}
            variant="outline" className="border-zinc-700 text-zinc-400 text-sm">
            {syncing === "maxwell" ? "Syncing…" : "↻ Maxwell"}
          </Button>
          <Button onClick={() => setShowAdd(!showAdd)} variant="outline" className="border-zinc-700 text-zinc-300">
            {showAdd ? "Cancel" : "+ Add"}
          </Button>
        </div>
      </div>

      {syncMsg && (
        <div className={`text-sm px-3 py-2 rounded border ${syncMsg.startsWith("✓") ? "text-emerald-400 border-emerald-900 bg-emerald-950/40" : "text-amber-400 border-amber-900 bg-amber-950/40"}`}>
          <p>
            {syncMsg}
            {syncMsg.includes("/api/sharesight/callback") && (
              <a href="/api/sharesight/callback" target="_blank" className="ml-2 underline text-blue-400">Re-authorise →</a>
            )}
          </p>
          {refused && (
            <div className="mt-2 space-y-2 text-xs">
              <p>Holdings that would be removed: {refused.closing.join(", ")}. This usually means Sharesight returned an incomplete answer, so try again later. Only continue if you really sold them.</p>
              <Button size="sm" variant="outline" disabled={syncing !== null} className="h-7 text-xs border-amber-800 text-amber-300"
                onClick={() => handleSync(refused.portfolioId, refused.account, refused.label, true)}>
                I sold these — sync anyway
              </Button>
            </div>
          )}
        </div>
      )}

      {reportError && (
        <p className="text-sm text-red-300 bg-red-950/40 border border-red-900 rounded px-3 py-2">The portfolio report could not be built: {reportError}</p>
      )}

      {unpriced.length > 0 && (
        <p className="text-xs text-red-300 bg-red-950/40 border border-red-900 rounded px-3 py-2">
          {unpriced.length} position{unpriced.length === 1 ? " has" : "s have"} no price and {unpriced.length === 1 ? "is" : "are"} left out of value, returns and allocation:{" "}
          {unpriced.map(u => `${u.ticker}${u.costBase ? ` (cost ${money(u.costBase)})` : ""}`).join(", ")}.
          {" "}Totals are understated by whatever these are worth.
        </p>
      )}
      {staleRows.length > 0 && (
        <p className="text-xs text-amber-400 bg-amber-950/40 border border-amber-900 rounded px-3 py-2">
          {staleRows.length} position{staleRows.length === 1 ? " is" : "s are"} valued at an old price ({money(staleRows.reduce((s, r) => s + (r.value ?? 0), 0))} in total):{" "}
          {staleRows.map(r => `${r.ticker} since ${formatAsOf(r.priceAsOf)}`).join(", ")}.
        </p>
      )}

      {owner && (
        <section className="space-y-3">
          <h2 className="text-sm font-semibold text-zinc-300 uppercase tracking-wide">{owner.label}</h2>
          <ScopeSummary scope={owner} />
        </section>
      )}

      {/* Add holding form */}
      {showAdd && (() => {
        const typedTicker = form.ticker.trim().toUpperCase();
        const ledgerMatch = holdings.find((h) => h.hasLedger && h.ticker === typedTicker && h.account === form.account);
        const existingMatch = typedTicker ? holdings.find((h) => !h.hasLedger && (h.account ?? "personal") === form.account &&
          (h.ticker === typedTicker || h.ticker === `${typedTicker}.AX`)) : undefined;
        const LOCKED_FIELDS = new Set(["shares", "avgCost"]);
        return (
        <Card className="bg-zinc-900 border-zinc-800">
          <CardHeader><CardTitle className="text-sm">Add Holding</CardTitle></CardHeader>
          <CardContent>
            <form onSubmit={handleAdd} className="space-y-4">
              {/* Portfolio selector — full width, always first */}
              <div className="space-y-1.5">
                <Label className="text-xs text-zinc-400 uppercase tracking-wide">Portfolio</Label>
                <div className="flex gap-2">
                  {[
                    { value: "personal", label: "My Portfolio" },
                    { value: "super",    label: "Superannuation" },
                    { value: "maxwell",  label: "Maxwell" },
                  ].map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => setForm({ ...form, account: opt.value })}
                      className={`px-4 py-1.5 rounded-md text-sm font-medium border transition-colors ${
                        form.account === opt.value
                          ? "bg-zinc-700 border-zinc-500 text-zinc-100"
                          : "bg-zinc-800/50 border-zinc-700 text-zinc-400 hover:text-zinc-200 hover:border-zinc-600"
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              {ledgerMatch && (
                <p className="text-xs text-amber-400 bg-amber-950/40 border border-amber-900 rounded px-3 py-2">
                  {typedTicker} is derived from a transaction ledger — units and avg cost are locked here. Import a new statement (scripts/import-cfs-super-transactions.ts) to update them.
                </p>
              )}

              {existingMatch && (
                <div className="text-xs text-amber-300 bg-amber-950/40 border border-amber-900 rounded px-3 py-2 space-y-2">
                  <p>
                    Already held: {existingMatch.ticker} · {existingMatch.shares.toLocaleString("en-AU", { maximumFractionDigits: 4 })} units
                    {existingMatch.avgCost > 0 ? ` @ $${existingMatch.avgCost.toFixed(4)} avg` : ""}. What should this entry do?
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {([
                      { value: "add", label: "Add to position (new purchase)" },
                      { value: "replace", label: "Replace position" },
                    ] as const).map((opt) => (
                      <button
                        key={opt.value}
                        type="button"
                        onClick={() => { setAddMode(opt.value); setAddError(null); }}
                        className={`px-3 py-1 rounded-md border transition-colors ${addMode === opt.value ? "bg-amber-800/60 border-amber-500 text-amber-50" : "border-amber-800 text-amber-300 hover:border-amber-600"}`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Rest of the fields */}
              <div className="grid grid-cols-2 md:grid-cols-3 gap-4">
                {[
                  { key: "ticker", label: "Ticker / APIR (e.g. CBA.AX or FSF0581AU)", required: true },
                  { key: "companyName", label: "Company / Fund Name" },
                  { key: "sector", label: "Sector" },
                  { key: "shares", label: "Units / Shares", type: "number", required: true },
                  { key: "avgCost", label: "Avg Cost Per Unit (AUD, 0 if unknown)", type: "number" },
                  { key: "manualPrice", label: "Current Unit Price (managed funds)", type: "number" },
                ].map((f) => {
                  const locked = ledgerMatch && LOCKED_FIELDS.has(f.key);
                  return (
                    <div key={f.key} className="space-y-1">
                      <Label className="text-xs text-zinc-400">{f.label}</Label>
                      {locked ? (
                        <div className="h-8 flex items-center px-3 text-xs text-zinc-500 bg-zinc-800/50 border border-zinc-800 rounded-md">
                          {f.key === "shares" ? ledgerMatch.shares.toLocaleString("en-AU", { maximumFractionDigits: 4 }) : ledgerMatch.avgCost.toFixed(6)} (locked)
                        </div>
                      ) : (
                        <Input
                          type={f.type ?? "text"}
                          step="0.0001"
                          min={f.type === "number" ? (f.key === "avgCost" ? 0 : 0.0001) : undefined}
                          value={(form as Record<string, string>)[f.key]}
                          onChange={(e) => setForm({ ...form, [f.key]: e.target.value })}
                          required={f.required}
                          className="bg-zinc-800 border-zinc-700 text-zinc-100 h-8 text-sm"
                        />
                      )}
                    </div>
                  );
                })}
                <div className="col-span-full space-y-2">
                  {addError && <p className="text-xs text-red-400">{addError}</p>}
                  <Button type="submit" disabled={!!ledgerMatch || (!!existingMatch && !addMode)}className="bg-zinc-700 hover:bg-zinc-600 text-zinc-100 disabled:opacity-40 disabled:cursor-not-allowed">
                    {ledgerMatch ? "Locked — ledger-derived" : existingMatch ? (addMode === "replace" ? "Replace position" : addMode === "add" ? "Add to position" : "Choose add or replace") : `Add to ${form.account === "personal" ? "My Portfolio" : form.account === "super" ? "Superannuation" : "Maxwell"}`}
                  </Button>
                </div>
              </div>
            </form>
          </CardContent>
        </Card>
        );
      })()}

      {loading ? (
        <p className="text-zinc-500 text-sm">Loading…</p>
      ) : rows.length === 0 && !reportError ? (
        <p className="text-zinc-500 text-sm">No holdings yet.</p>
      ) : (
        <>
          {accountsToShow.map((acct) => {
            const list = rows.filter(r => r.account === acct);
            const value = list.reduce((s, r) => s + (r.value ?? 0), 0);
            const comparable = list.filter(r => r.value != null && r.costBase != null);
            const cost = comparable.reduce((s, r) => s + r.costBase!, 0);
            const pnlPct = cost > 0 ? (comparable.reduce((s, r) => s + r.value!, 0) - cost) / cost * 100 : null;
            return (
              <div key={acct} className="space-y-3">
                {acct === "maxwell" && maxwell && (
                  <section className="space-y-3 pt-4 border-t border-zinc-800">
                    <h2 className="text-sm font-semibold text-zinc-300 uppercase tracking-wide">{maxwell.label}</h2>
                    <p className="text-xs text-zinc-500">Kept separate: none of these figures are included in my totals above.</p>
                    <ScopeSummary scope={maxwell} />
                  </section>
                )}
                <div className="flex items-center justify-between border-b border-zinc-800 pb-2">
                  <h2 className="text-sm font-semibold text-zinc-300 uppercase tracking-wide">{acct === "maxwell" ? "Maxwell's holdings" : ACCOUNT_LABELS[acct] ?? acct}</h2>
                  <span className="text-xs text-zinc-500">
                    {value > 0 ? `${money(value)} value` : ""}
                    {pnlPct != null && <> · <span className={pnlPct >= 0 ? "text-emerald-500" : "text-red-500"}>{signedPct(pnlPct)} unrealised</span></>}
                  </span>
                </div>
                {list.map(renderRow)}
              </div>
            );
          })}

          {report && report.scopes.length > 1 && (
            <p className="text-xs text-zinc-500">
              Household total across both portfolios: {money(report.household.value)} value on a {money(report.household.cost)} cost base.
            </p>
          )}

          {report && report.closed.length > 0 && (
            <div className="space-y-2">
              <button type="button" onClick={() => setShowClosed(v => !v)} className="text-xs text-zinc-500 hover:text-zinc-300 underline underline-offset-2">
                {showClosed ? "Hide" : "Show"} closed positions ({report.closed.length})
              </button>
              {showClosed && (
                <div className="overflow-x-auto rounded-lg border border-zinc-800">
                  <table className="w-full text-xs">
                    <thead className="bg-zinc-900 text-zinc-500 uppercase tracking-wide">
                      <tr>
                        <th className="text-left font-medium px-3 py-2">Ticker</th>
                        <th className="text-left font-medium px-3 py-2">Portfolio</th>
                        <th className="text-left font-medium px-3 py-2">Closed</th>
                        <th className="text-right font-medium px-3 py-2">Cost</th>
                        <th className="text-right font-medium px-3 py-2">Total gain</th>
                        <th className="text-left font-medium px-3 py-2">Basis</th>
                      </tr>
                    </thead>
                    <tbody>
                      {report.closed.map(c => (
                        <tr key={`${c.ticker}|${c.account}`} className="border-t border-zinc-800 text-zinc-300">
                          <td className="px-3 py-1.5 whitespace-nowrap">{c.ticker}{c.name ? ` · ${c.name}` : ""}</td>
                          <td className="px-3 py-1.5 whitespace-nowrap">{ACCOUNT_LABELS[c.account] ?? c.account}</td>
                          <td className="px-3 py-1.5 whitespace-nowrap">{c.closedAt ? formatIsoDate(c.closedAt) : "—"}</td>
                          <td className="px-3 py-1.5 text-right whitespace-nowrap">{c.costBase != null ? money(c.costBase) : "—"}</td>
                          <td className={`px-3 py-1.5 text-right whitespace-nowrap ${tone(c.totalGain)}`}>{c.totalGain != null ? signedMoney(c.totalGain) : "—"}</td>
                          <td className="px-3 py-1.5 text-zinc-500">{c.basis}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          <p className="text-xs text-zinc-600">
            Cost bases come from Sharesight&apos;s dollar gain figures. To check one, open{" "}
            <a href="/api/sharesight/cost-check?ticker=A2M" target="_blank" className="underline hover:text-zinc-400">/api/sharesight/cost-check?ticker=A2M</a>
            {" "}and compare it with the cost base Sharesight shows for the same holding.
          </p>
        </>
      )}
    </div>
  );
}
