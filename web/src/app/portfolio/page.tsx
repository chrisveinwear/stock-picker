"use client";
import { useEffect, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { positionTotals } from "@/lib/portfolio-totals";
import PriceRangeChart, { type LensPrice } from "@/components/PriceRangeChart";

type Holding = {
  id: number;
  ticker: string;
  companyName: string | null;
  sector: string | null;
  shares: number;
  avgCost: number;
  account: string | null;
  source: string;
  manualPrice: number | null;
  priceType: string | null;
  hasLedger?: boolean;
};

type Quote = { ticker: string; lastPrice: number; changePercent: number | null };

// Latest valuation and current threshold decision for a holding.
type Consensus = {
  ticker: string;
  reportDate: string;
  verdict: string | null;
  thresholdWithheldReason: string | null;
  consensusBuyBelow: number | null;
  consensusSellAbove: number | null;
  lenses: LensPrice[];
  fairValue: number | null;
  intrinsicValueLow: number | null;
  intrinsicValueHigh: number | null;
};

type MetalHolding = { id: string; metal: string; ounces: number; avgCostAud: number | null; label: string | null; account: string | null };
type MetalPrices = { goldAud: number; silverAud: number; audUsd: number };

type FundTransaction = {
  id: number;
  ticker: string;
  type: string;
  date: string;
  units: number;
  unitPrice: number | null;
  grossAud: number | null;
  taxAud: number | null;
  netAud: number | null;
  avgCostAudAfter: number | null;
  realizedGainAud: number | null;
  account: string | null;
  source: string | null;
  notes: string | null;
};

const METAL_SPOT: Record<string, keyof MetalPrices> = { gold: "goldAud", silver: "silverAud" };

const ACCOUNT_LABELS: Record<string, string> = {
  personal: "My Portfolio",
  super: "Superannuation",
  maxwell: "Maxwell's Portfolio",
};

const ACCOUNT_ORDER = ["personal", "super", "maxwell"];

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
// Formats an ISO "YYYY-MM-DD" string without going through Date/timezone conversion.
function formatIsoDate(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  return `${d} ${MONTHS[m - 1]} ${y}`;
}

export default function PortfolioPage() {
  const [holdings, setHoldings] = useState<Holding[]>([]);
  const [quotes, setQuotes] = useState<Record<string, Quote>>({});
  const [loading, setLoading] = useState(true);
  const [showAdd, setShowAdd] = useState(false);
  const [form, setForm] = useState({ ticker: "", companyName: "", sector: "", shares: "", avgCost: "", manualPrice: "", account: "personal" });
  const [addError, setAddError] = useState<string | null>(null);
  const [editingPrice, setEditingPrice] = useState<{ id: number; value: string } | null>(null);
  const [addMode, setAddMode] = useState<"add" | "replace" | null>(null);
  const [syncing, setSyncing] = useState<string | null>(null);
  const [syncMsg, setSyncMsg] = useState<string | null>(null);
  const [metals, setMetals] = useState<MetalHolding[]>([]);
  const [metalPrices, setMetalPrices] = useState<MetalPrices | null>(null);
  const [consensus, setConsensus] = useState<Record<string, Consensus>>({});
  const [fundTransactions, setFundTransactions] = useState<FundTransaction[]>([]);
  const [showFundHistory, setShowFundHistory] = useState<Record<number, boolean>>({});

  async function load() {
    const [res, metalRes, metalPriceRes, consensusRes, fundTxRes] = await Promise.all([
      fetch("/api/portfolio"),
      fetch("/api/metals"),
      fetch("/api/metals/prices"),
      fetch("/api/portfolio/consensus"),
      fetch("/api/portfolio/fund-transactions"),
    ]);
    const data = await res.json();
    setHoldings(data);
    setMetals(await metalRes.json());
    const mp = await metalPriceRes.json();
    setMetalPrices(mp.error ? null : mp);
    const cData = await consensusRes.json();
    if (!cData.error) setConsensus(cData);
    setFundTransactions(await fundTxRes.json());

    const liveHoldings = data.filter((h: Holding) => h.priceType !== "manual");
    if (liveHoldings.length) {
      const tickers = liveHoldings.map((h: Holding) => h.ticker).join(",");
      const qRes = await fetch(`/api/prices?exact=1&tickers=${encodeURIComponent(tickers)}`);
      const qData = await qRes.json();
      setQuotes(Object.fromEntries((Array.isArray(qData) ? qData : []).map((q: Quote) => [q.ticker, q])));
    }
    setLoading(false);
  }

  useEffect(() => { load(); }, []);

  async function handleSync(portfolioId: string, account: string, label: string) {
    setSyncing(account);
    setSyncMsg(null);
    try {
      const res = await fetch(`/api/sharesight/sync?portfolioId=${portfolioId}&account=${account}`, { method: "POST" });
      const data = await res.json();
      if (data.ok) {
        setSyncMsg(`✓ Synced ${data.synced} holdings for ${label}`);
        load();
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
    await fetch(`/api/portfolio/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ manualPrice: parseFloat(editingPrice.value) }),
    });
    setEditingPrice(null);
    load();
  }

  function getPrice(h: Holding): number | null {
    if (h.priceType === "manual") return h.manualPrice ?? null;
    return quotes[h.ticker]?.lastPrice ?? null;
  }

  // Group holdings by account
  const byAccount: Record<string, Holding[]> = {};
  for (const h of holdings) {
    const acct = h.account ?? "personal";
    if (!byAccount[acct]) byAccount[acct] = [];
    byAccount[acct].push(h);
  }

  const equityPosition = (h: Holding) => ({ units: h.shares, unitCost: h.avgCost, price: getPrice(h) });
  const metalPosition = (m: MetalHolding) => ({
    units: m.ounces, unitCost: m.avgCostAud, price: metalPrices?.[METAL_SPOT[m.metal]] ?? null,
  });
  const accountTotals = (list: Holding[]) => positionTotals(list.map(equityPosition));
  const accountMetalsValue = (account: string) => positionTotals(
    metals.filter(m => (m.account ?? "personal") === account).map(metalPosition)
  ).value;
  const grand = positionTotals([...holdings.map(equityPosition), ...metals.map(metalPosition)]);
  const { fullCost: grandCost, value: grandValue, pnl: grandPnl, pnlPct: grandPnlPct } = grand;

  // Weight denominator per account — super rolls up into "my" total so its
  // holdings show % of my whole portfolio, not 100% of super alone.
  const MY_ACCOUNTS = ["personal", "super"];
  const myEquitiesValue = MY_ACCOUNTS.reduce((s, a) => s + accountTotals(byAccount[a] ?? []).value, 0);
  const myPortfolioTotal = myEquitiesValue + accountMetalsValue("personal");
  function weightDenominator(acct: string) {
    if (MY_ACCOUNTS.includes(acct)) return myPortfolioTotal;
    return accountTotals(byAccount[acct] ?? []).value + accountMetalsValue(acct);
  }

  const unpriced = holdings.filter((h) => getPrice(h) == null);
  const unpricedCost = unpriced.reduce((s, h) => s + (h.avgCost > 0 ? h.avgCost * h.shares : 0), 0);

  const accountsToShow = ACCOUNT_ORDER.filter((a) => byAccount[a]?.length || metals.some(m => (m.account ?? "personal") === a));

  return (
    <div className="space-y-8 max-w-5xl">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold">Portfolio</h1>
          <p className="text-zinc-400 text-sm mt-1">All accounts · AUD{!loading && ` · ${grand.priced} of ${grand.count} positions priced`}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            onClick={() => handleSync("515525", "personal", "My Portfolio + Super")}
            disabled={syncing !== null}
            variant="outline"
            className="border-zinc-700 text-zinc-400 text-sm"
          >
            {syncing === "personal" ? "Syncing…" : "↻ My Portfolio"}
          </Button>
          <Button
            onClick={() => handleSync("1280686", "maxwell", "Maxwell's Portfolio")}
            disabled={syncing !== null}
            variant="outline"
            className="border-zinc-700 text-zinc-400 text-sm"
          >
            {syncing === "maxwell" ? "Syncing…" : "↻ Maxwell"}
          </Button>
          <Button onClick={() => setShowAdd(!showAdd)} variant="outline" className="border-zinc-700 text-zinc-300">
            {showAdd ? "Cancel" : "+ Add"}
          </Button>
        </div>
      </div>

      {syncMsg && (
        <p className={`text-sm px-3 py-2 rounded border ${syncMsg.startsWith("✓") ? "text-emerald-400 border-emerald-900 bg-emerald-950/40" : "text-amber-400 border-amber-900 bg-amber-950/40"}`}>
          {syncMsg}
          {syncMsg.includes("/api/sharesight/callback") && (
            <a href="/api/sharesight/callback" target="_blank" className="ml-2 underline text-blue-400">Re-authorise →</a>
          )}
        </p>
      )}

      {/* Grand total summary */}
      {!loading && unpriced.length > 0 && (
        <p className="text-xs text-amber-400 bg-amber-950/40 border border-amber-900 rounded px-3 py-2">
          {unpriced.length} holding{unpriced.length === 1 ? " has" : "s have"} no current price and {unpriced.length === 1 ? "is" : "are"} excluded from value and P&amp;L:{" "}
          {unpriced.map((h) => h.ticker).join(", ")}
          {unpricedCost > 0 && ` (cost base $${unpricedCost.toLocaleString("en-AU", { maximumFractionDigits: 0 })})`}.
          {" "}They may be delisted, suspended or renamed — check the ticker or remove the holding.
        </p>
      )}

      {grandCost > 0 && (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          {[
            { label: "Total Cost Base", value: `$${grandCost.toLocaleString("en-AU", { maximumFractionDigits: 0 })}` },
            { label: "Current Value", value: grand.priced > 0 ? `$${grandValue.toLocaleString("en-AU", { maximumFractionDigits: 0 })}` : loading ? "Loading…" : "Unavailable" },
            {
              label: "Unrealised P&L",
              value: grandPnlPct != null ? `${grandPnl >= 0 ? "+" : "−"}$${Math.abs(grandPnl).toLocaleString("en-AU", { maximumFractionDigits: 0 })} (${grandPnlPct.toFixed(1)}%)` : "—",
              color: grandPnl >= 0 ? "text-emerald-400" : "text-red-400",
            },
          ].map((c) => (
            <Card key={c.label} className="bg-zinc-900 border-zinc-800">
              <CardHeader className="pb-2"><CardTitle className="text-xs text-zinc-400 font-medium uppercase tracking-wide">{c.label}</CardTitle></CardHeader>
              <CardContent><p className={`text-xl font-bold ${(c as { color?: string }).color ?? ""}`}>{c.value}</p></CardContent>
            </Card>
          ))}
        </div>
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
      ) : grand.count === 0 ? (
        <p className="text-zinc-500 text-sm">No holdings yet.</p>
      ) : (
        <>
        {accountsToShow.map((acct) => {
          const list = byAccount[acct] ?? [];
          const { cost, value: acctValue, pnl, pnlPct } = positionTotals([
            ...list.map(equityPosition), ...metals.filter(m => (m.account ?? "personal") === acct).map(metalPosition),
          ]);
          const wtDenom = weightDenominator(acct);
          return (
            <div key={acct} className="space-y-3">
              {/* Account section header */}
              <div className="flex items-center justify-between border-b border-zinc-800 pb-2">
                <h2 className="text-sm font-semibold text-zinc-300 uppercase tracking-wide">
                  {ACCOUNT_LABELS[acct] ?? acct}
                </h2>
                {cost > 0 && (
                  <span className="text-xs text-zinc-500">
                    {acctValue > 0 ? `$${acctValue.toLocaleString("en-AU", { maximumFractionDigits: 0 })} value` : ""}
                    {acctValue > 0 && cost > 0 ? ` · ` : ""}
                    {pnlPct != null ? (
                      <span className={pnl >= 0 ? "text-emerald-500" : "text-red-500"}>
                        {pnl >= 0 ? "+" : ""}{pnlPct.toFixed(1)}%
                      </span>
                    ) : null}
                  </span>
                )}
              </div>

              {list.map((h) => {
                const price = getPrice(h);
                const value = price != null ? price * h.shares : null;
                const cost = h.avgCost > 0 ? h.avgCost * h.shares : null;
                const pnl = value != null && cost != null ? value - cost : null;
                const pnlPct = pnl != null && cost != null ? (pnl / cost) * 100 : null;
                const weight = value != null && wtDenom > 0 ? (value / wtDenom) * 100 : null;
                const isManual = h.priceType === "manual";
                const con = consensus[h.ticker];
                return (
                  <div key={h.id} className="p-4 rounded-lg border border-zinc-800 bg-zinc-900">
                    <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-semibold">{h.ticker}</span>
                        {h.companyName && <span className="text-zinc-400 text-sm">{h.companyName}</span>}
                        {h.sector && <span className="text-zinc-500 text-xs">{h.sector}</span>}
                        {isManual && <span className="text-xs text-amber-500 bg-amber-950 px-1.5 py-0.5 rounded">manual price</span>}
                        {h.hasLedger && <span className="text-xs text-blue-400 bg-blue-950 px-1.5 py-0.5 rounded">🔒 ledger-derived</span>}
                        {price == null && !loading && <span className="text-xs text-amber-400 bg-amber-950 px-1.5 py-0.5 rounded">no price</span>}
                      </div>
                      <p className="text-zinc-500 text-xs mt-0.5">
                        {h.shares.toLocaleString("en-AU", { maximumFractionDigits: 4 })} units
                        {h.avgCost > 0 ? ` @ $${h.avgCost.toFixed(4)} avg` : ""}
                      </p>
                      {h.hasLedger && (() => {
                        const lastDate = fundTransactions
                          .filter(t => t.ticker === h.ticker && (t.account ?? "personal") === (h.account ?? "personal"))
                          .reduce<string | null>((max, t) => (!max || t.date > max ? t.date : max), null);
                        if (!lastDate) return null;
                        return (
                          <p className="text-zinc-600 text-[11px] mt-0.5">
                            Last recorded transaction: {formatIsoDate(lastDate)}
                          </p>
                        );
                      })()}
                      {isManual && (
                        <div className="mt-2 flex items-center gap-2">
                          {editingPrice?.id === h.id ? (
                            <>
                              <Input
                                type="number"
                                step="0.0001"
                                value={editingPrice.value}
                                onChange={(e) => setEditingPrice({ id: h.id, value: e.target.value })}
                                className="bg-zinc-800 border-zinc-700 text-zinc-100 h-7 text-xs w-28"
                              />
                              <Button size="sm" onClick={() => handleSaveManualPrice(h.id)} className="h-7 text-xs bg-zinc-700 hover:bg-zinc-600">Save</Button>
                              <Button size="sm" variant="ghost" onClick={() => setEditingPrice(null)} className="h-7 text-xs text-zinc-500">Cancel</Button>
                            </>
                          ) : (
                            <Button size="sm" variant="ghost" onClick={() => setEditingPrice({ id: h.id, value: String(h.manualPrice ?? "") })} className="h-7 text-xs text-zinc-500 hover:text-zinc-200 px-0">
                              {h.manualPrice ? `Unit price: $${h.manualPrice.toFixed(4)} — update` : "Set current unit price"}
                            </Button>
                          )}
                        </div>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm">
                      {price != null && <div className="text-right"><p className="text-xs text-zinc-400">Price</p><p className="font-medium">${price.toFixed(isManual ? 4 : 2)}</p></div>}
                      {cost != null && <div className="text-right"><p className="text-xs text-zinc-400">Cost</p><p className="font-medium">${cost.toLocaleString("en-AU", { maximumFractionDigits: 0 })}</p></div>}
                      {value != null && <div className="text-right"><p className="text-xs text-zinc-400">Value</p><p className="font-medium">${value.toLocaleString("en-AU", { maximumFractionDigits: 0 })}</p></div>}
                      {pnlPct != null && (
                        <div className="text-right">
                          <p className="text-xs text-zinc-400">P&L</p>
                          <p className={`font-medium ${pnlPct >= 0 ? "text-emerald-400" : "text-red-400"}`}>{pnlPct >= 0 ? "+" : ""}{pnlPct.toFixed(1)}%</p>
                        </div>
                      )}
                      {weight != null && <div className="text-right"><p className="text-xs text-zinc-400">Weight</p><p className="font-medium">{weight.toFixed(1)}%</p></div>}
                      <Button variant="ghost" size="sm" onClick={() => handleRemove(h.id)} className="text-zinc-500 hover:text-red-400 h-7 text-xs">Remove</Button>
                    </div>
                    </div>
                    {con && (
                      <div className="mt-3 pt-3 border-t border-zinc-800/60">
                        <div className="flex items-center justify-between mb-1.5">
                          <span className="text-[10px] uppercase tracking-wide text-zinc-500 font-mono">Model thresholds</span>
                          <span className="text-[10px] text-zinc-600">report {con.reportDate}</span>
                        </div>
                        {con.thresholdWithheldReason && <p className="text-xs text-zinc-400">{con.thresholdWithheldReason}</p>}
                        {con.consensusBuyBelow != null && con.consensusSellAbove != null && <PriceRangeChart
                          mini
                          lenses={con.lenses}
                          consensusBuyBelow={con.consensusBuyBelow}
                          consensusSellAbove={con.consensusSellAbove}
                          fairValue={con.fairValue}
                          currentPrice={price}
                        />}
                      </div>
                    )}

                    {h.hasLedger && (() => {
                      const txs = fundTransactions.filter(t => t.ticker === h.ticker && (t.account ?? "personal") === (h.account ?? "personal"));
                      if (txs.length === 0) return null;
                      const open = showFundHistory[h.id];
                      return (
                        <div className="mt-3 pt-3 border-t border-zinc-800/60">
                          <button
                            type="button"
                            onClick={() => setShowFundHistory(s => ({ ...s, [h.id]: !s[h.id] }))}
                            className="text-xs text-zinc-500 hover:text-zinc-300 underline underline-offset-2"
                          >
                            {open ? "Hide" : "Show"} transaction history ({txs.length})
                          </button>
                          {open && (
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
                      );
                    })()}
                  </div>
                );
              })}

              {/* Metals for this account */}
              {(() => {
                const acctMetals = metals.filter(m => (m.account ?? "personal") === acct);
                if (acctMetals.length === 0) return null;
                const { value: mv, fullCost: mc, pnlPct: mPnlPct } = positionTotals(acctMetals.map(metalPosition));
                const mWeight = wtDenom > 0 ? (mv / wtDenom) * 100 : null;
                return (
                  <a href="/metals" className="flex items-start justify-between p-4 rounded-lg border border-zinc-800 bg-zinc-900 hover:border-zinc-600 transition-colors">
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="font-semibold text-amber-400">◆ Metals</span>
                        <span className="text-zinc-400 text-sm">Physical precious metals</span>
                      </div>
                      <p className="text-zinc-500 text-xs mt-0.5">
                        {acctMetals.reduce((s, m) => s + m.ounces, 0).toFixed(4)} oz · {acctMetals.length} holding{acctMetals.length !== 1 ? "s" : ""} · View details →
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm">
                      {mc > 0 && <div className="text-right"><p className="text-xs text-zinc-400">Cost</p><p className="font-medium">${mc.toLocaleString("en-AU", { maximumFractionDigits: 0 })}</p></div>}
                      {mv > 0 && <div className="text-right"><p className="text-xs text-zinc-400">Value</p><p className="font-medium">${mv.toLocaleString("en-AU", { maximumFractionDigits: 0 })}</p></div>}
                      {mPnlPct != null && <div className="text-right"><p className="text-xs text-zinc-400">P&L</p><p className={`font-medium ${mPnlPct >= 0 ? "text-emerald-400" : "text-red-400"}`}>{mPnlPct >= 0 ? "+" : ""}{mPnlPct.toFixed(1)}%</p></div>}
                      {mWeight != null && <div className="text-right"><p className="text-xs text-zinc-400">Weight</p><p className="font-medium">{mWeight.toFixed(1)}%</p></div>}
                    </div>
                  </a>
                );
              })()}
            </div>
          );
        })}

        {/* Metals not associated with any shown account (fallback) */}
        {metals.filter(m => !accountsToShow.includes(m.account ?? "personal")).length > 0 && (
          <div className="space-y-3">
            <div className="border-b border-zinc-800 pb-2">
              <h2 className="text-sm font-semibold text-zinc-300 uppercase tracking-wide">◆ Metals (Other)</h2>
            </div>
            <a href="/metals" className="flex items-start justify-between p-4 rounded-lg border border-zinc-800 bg-zinc-900 hover:border-zinc-600 transition-colors">
              <span className="text-zinc-400 text-sm">View details →</span>
            </a>
          </div>
        )}
</>
      )}
    </div>
  );
}
