import { getReferenceRate, converted } from "@/lib/fx";
import { commodityModelInAud } from "@/lib/report-currency";
import { Card, CardContent } from "@/components/ui/card";
import type { ValuationSidecar } from "@/lib/valuation/store";

function num(v: number | null | undefined): string {
  if (v == null) return "n/a";
  return v.toLocaleString("en-AU", { maximumFractionDigits: v >= 100 ? 0 : 2 });
}

/**
 * Transparency panel: the deterministic code valuation beside the report's
 * (LLM, reconciled) IV, with assumptions, method/cost-curve detail and any model
 * warnings. Renders an equity (DCF or sector model) or commodity (incentive-price) variant.
 */
export default async function ValuationCard({ sidecar, reportRate, date }: { sidecar: ValuationSidecar; reportRate: number | null; date: string }) {
  const raw = sidecar.model;
  if (!raw.ok && raw.kind === "equity") {
    return <p className="text-sm text-amber-300">Valuation withheld. {raw.eligibility?.reasons.join(" ") || raw.warnings.join(" ")}</p>;
  }
  const modelCurrency = raw.currency.split("/")[0];
  const modelRate = sidecar.fx?.base === modelCurrency && sidecar.fx.quote === "AUD"
    ? sidecar.fx : await getReferenceRate(modelCurrency, "AUD", date);
  if (!modelRate) return <p>AUD model conversion unavailable for {date}.</p>;
  const m = raw.kind === "commodity" ? commodityModelInAud(raw, modelRate.rate) : raw;
  const llmFair = converted(sidecar.llm?.fairValue, reportRate);
  const modelFair = m.codeFairValue * (m.kind === "equity" ? modelRate.rate : 1);
  const div = llmFair != null && modelFair > 0 ? (llmFair / modelFair - 1) * 100 : null;
  const divColor = div == null ? "text-zinc-400" : Math.abs(div) <= 20 ? "text-emerald-400" : "text-amber-400";

  // Unit/currency-aware formatter.
  const isCommodity = m.kind === "commodity";
  const unit = isCommodity ? m.currency.slice(3) : "";
  const fmtAud = (v: number | null | undefined) => v == null ? "n/a" : `A$${num(v)}${unit}`;
  const fmt = (v: number | null | undefined) => fmtAud(converted(v, isCommodity ? 1 : modelRate.rate));

  const tile = (label: string, big: string, sub?: string, color?: string) => (
    <div className="bg-zinc-950/40 rounded-lg p-3 border border-zinc-800">
      <p className="text-[10px] uppercase tracking-wide text-zinc-500">{label}</p>
      <p className={`text-lg font-bold mt-0.5 ${color ?? ""}`}>{big}</p>
      {sub && <p className="text-xs text-zinc-500 mt-0.5">{sub}</p>}
    </div>
  );

  const reportRange = sidecar.llm?.intrinsicValueLow != null
    ? `range ${fmtAud(converted(sidecar.llm.intrinsicValueLow, reportRate))}–${fmtAud(converted(sidecar.llm.intrinsicValueHigh, reportRate))}`
    : undefined;

  return (
    <Card className="bg-zinc-900 border-zinc-800">
      <CardContent className="pt-5 pb-4">
        <div className="flex items-center justify-between mb-4">
          <p className="text-xs text-zinc-400 uppercase tracking-wider font-medium">Valuation model</p>
          <span className="text-[10px] font-mono text-zinc-500 border border-zinc-700 rounded px-1.5 py-0.5">
            model {m.modelVersion}
          </span>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          {tile(isCommodity ? "Incentive price (fair)" : "Code model FV", fmt(m.codeFairValue), `range ${fmt(m.codeIvLow)}–${fmt(m.codeIvHigh)}`)}
          {sidecar.llm && tile("Archived report estimate", fmtAud(llmFair), reportRange)}
          {isCommodity
            ? tile("Price vs incentive", m.spotVsIncentivePct == null ? "n/a" : `${m.spotVsIncentivePct > 0 ? "+" : ""}${m.spotVsIncentivePct.toFixed(0)}%`, `zone: ${m.verdictZone}`)
            : tile("Analyst target", fmt(m.analystTargetMean))}
          <div className="bg-zinc-950/40 rounded-lg p-3 border border-zinc-800">
            <p className="text-[10px] uppercase tracking-wide text-zinc-500">{sidecar.llm ? "Report vs code" : "Market observation"}</p>
            <p className={`text-lg font-bold mt-0.5 ${divColor}`}>{sidecar.llm ? (div == null ? "n/a" : `${div > 0 ? "+" : ""}${div.toFixed(1)}%`) : sidecar.market?.symbol ?? "Data unavailable"}</p>
            <p className="text-xs text-zinc-500 mt-0.5">{isCommodity && sidecar.market?.instrument === "futures proxy" ? "futures proxy" : "price"} {fmt(m.price)}</p>
          </div>
        </div>

        <div className="mt-4 text-xs text-zinc-400 space-y-1 font-mono">
          {isCommodity ? (
            <>
              <p>
                <span className="text-zinc-500">Cost curve:</span> AISC 50th {fmt(m.costCurve.aisc50)} · AISC 90th {fmt(m.costCurve.aisc90)} · incentive {fmt(m.costCurve.incentivePrice)}
              </p>
              {sidecar.dbThresholds && <p>
                <span className="text-zinc-500">Published zones:</span> buy ≤ {fmt(m.buyBelow)} · avoid ≥ {fmt(m.sellAbove)}
              </p>}
            </>
          ) : m.sectorModel ? (
            <>
              <p>
                <span className="text-zinc-500">Method:</span> {m.sectorModel.method} · {m.sectorModel.formula}
              </p>
              <p>
                <span className="text-zinc-500">Drivers:</span> cost of equity {(m.sectorModel.costOfEquity * 100).toFixed(1)}% · growth {(m.sectorModel.growth * 100).toFixed(1)}% · {m.sectorModel.driver.label}{" "}
                {m.sectorModel.driver.value == null ? "n/a" : m.sectorModel.driver.unit === "rate" ? `${(m.sectorModel.driver.value * 100).toFixed(1)}%` : fmt(m.sectorModel.driver.value)}
                {m.sectorModel.bookValuePerShare != null && <> · book {fmt(m.sectorModel.bookValuePerShare)}</>}
              </p>
              <p>
                <span className="text-zinc-500">Scenarios:</span> bear {fmt(m.sectorModel.scenarios.bear)} · base {fmt(m.sectorModel.scenarios.base)} · bull {fmt(m.sectorModel.scenarios.bull)}
              </p>
            </>
          ) : (
            <>
              <p>
                <span className="text-zinc-500">Methods:</span> DCF {fmt(m.methods.dcf)} · OE×{m.ownerEarningsMultiple} {fmt(m.methods.ownerEarningsMultiple)} · Graham {fmt(m.methods.graham)} · implied growth {m.reverseGrowth && m.reverseGrowth.status !== "solved" ? m.reverseGrowth.status.replace("-", " ") : m.methods.impliedGrowth == null ? "n/a" : (m.methods.impliedGrowth * 100).toFixed(1) + "%"}
              </p>
              <p>
                {/* dcf-v1 sidecars stored `wacc`; v2 stores the CAPM cost of equity as `discountRate`. */}
                <span className="text-zinc-500">Drivers:</span> discount rate{" "}
                {(((m as unknown as { discountRate?: number; wacc?: number }).discountRate ??
                  (m as unknown as { wacc?: number }).wacc ??
                  0) * 100).toFixed(1)}
                % · quality {m.qualityTier} · {m.baseBasis}
              </p>
            </>
          )}
        </div>

        {m.kind === "equity" && m.eligibility && !m.eligibility.eligible && <p className="mt-3 text-xs text-amber-300">Alert thresholds withheld. {m.eligibility.reasons.join(" ")}</p>}
        <details className="mt-3">
          <summary className="text-[11px] text-zinc-500 cursor-pointer hover:text-zinc-300">Assumptions &amp; sources</summary>
          <div className="mt-2 grid grid-cols-2 sm:grid-cols-3 gap-x-4 gap-y-1 text-[11px] font-mono text-zinc-400">
            {Object.entries(m.assumptions).map(([k, t]) => (
              <div key={k}>
                <span className="text-zinc-500">{k}</span> {t.value} <span className="text-zinc-600">[{t.source}]</span>
              </div>
            ))}
          </div>
        </details>

        {m.warnings.length > 0 && (
          <div className="mt-3 rounded-md border border-amber-800/60 bg-amber-950/30 p-2">
            <p className="text-[10px] uppercase tracking-wide text-amber-400 mb-1">Model warnings</p>
            <ul className="text-[11px] text-amber-300/90 list-disc list-inside space-y-0.5">
              {m.warnings.map((w, i) => <li key={i}>{w}</li>)}
            </ul>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
