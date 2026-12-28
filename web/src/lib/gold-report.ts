import { readReport, type Report } from "./report-store";
import { readValuationSidecar, type ValuationSidecar } from "./valuation/store";
import { renderGoldEvidence, type GoldEvidence } from "./gold-evidence";

type Reference = { date: string; filePath: string };
type CommodityModel = Extract<ValuationSidecar["model"], { kind: "commodity" }>;
const amount = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 2 });

export function monetaryAssessment(evidence: GoldEvidence) {
  const observations = evidence.balance?.observations ?? [];
  const etf = observations.find(v => v.label === "ETF net demand")?.tonnes;
  const banks = observations.find(v => v.label === "Central-bank net demand")?.tonnes;
  const text = [];
  if (etf != null && banks != null) {
    const demand = etf > 0 && banks > 0 ? "ETF investors and official institutions both absorbed gold. That supports the monetary-demand explanation for a premium to mining costs."
      : etf < 0 && banks < 0 ? "ETF investors and official institutions both released gold. Those flows weaken the monetary-demand explanation for a premium to mining costs."
      : "ETF and official-sector flows give mixed evidence for the monetary-demand thesis.";
    text.push(`In the quarter ended ${evidence.balance!.date}, ETF net demand was ${amount(etf)} tonnes and official-sector net demand was ${amount(banks)} tonnes. ${demand}`);
  } else text.push("The quarterly ETF and official-sector figures are incomplete, limiting any conclusion about monetary demand.");
  const yieldData = evidence.realYield;
  if (yieldData?.previous) {
    const direction = yieldData.latest.value - yieldData.previous.value;
    text.push(direction > 0 ? "Rising real yields increased the opportunity cost of holding gold over the observed period."
      : direction < 0 ? "Falling real yields reduced the opportunity cost of holding gold over the observed period."
      : "Real yields were unchanged over the observed comparison.");
  }
  text.push("Persistent investment inflows would support a sustained premium. Reversing flows alongside rising real yields would weaken that case. These observations cannot by themselves price the premium.");
  return text.join(" ");
}

function thesis(report: Report) {
  const current = report.content.match(/^## Investment thesis\s*\n([\s\S]+?)(?=\n## |(?![\s\S]))/m);
  const legacy = report.content.match(/^\*\*VERDICT\b[^\n]+/im);
  return (current?.[1] || legacy?.[0] || "").trim().slice(0, 2300);
}

async function compare(prior: Report, date: string, model: CommodityModel, evidence: GoldEvidence) {
  const fm = prior.frontmatter;
  const archived = (await readValuationSidecar("GOLD", date, fm.valuationRunId))?.model;
  const lines = [`Previous GOLD assessment on ${date}: ${fm.verdict ?? "unavailable"}. Current cost-model assessment: ${model.verdictZone}.`];
  if (archived?.kind === "commodity" && archived.ticker === "GOLD" && archived.currency === model.currency) {
    lines.push(`The quoted price moved from US$${amount(archived.price)} to US$${amount(model.price)}/oz. The incentive price was US$${amount(archived.costCurve.incentivePrice)}/oz previously and is US$${amount(model.costCurve.incentivePrice)}/oz now.`);
    const sameCosts = (["aisc50", "aisc90", "incentivePrice"] as const).every(k => model.costCurve[k] === archived.costCurve[k]);
    lines.push(sameCosts ? "The underlying US-dollar cost assumptions are unchanged." : "The underlying US-dollar cost assumptions changed.");
    if (archived.assumptions.mos && model.assumptions.mos && archived.assumptions.mos.value !== model.assumptions.mos.value)
      lines.push(`The model's margin-of-safety assumption moved from ${amount(100 * archived.assumptions.mos.value)}% to ${amount(100 * model.assumptions.mos.value)}%.`);
  } else lines.push("A comparable archived USD valuation was unavailable for this report.");
  const before = fm.goldEvidence as GoldEvidence | undefined;
  if (before?.balance && evidence.balance) {
    lines.push(`Quarterly balance period: previously ${before.balance.date}, now ${evidence.balance.date}.`);
    for (const observation of evidence.balance.observations) {
      const old = before.balance.observations.find(v => v.label === observation.label);
      if (old && old.tonnes !== observation.tonnes)
        lines.push(`${observation.label} moved from ${amount(old.tonnes)} to ${amount(observation.tonnes)} tonnes.`);
    }
  }
  for (const [key, label, unit] of [["realYield", "Real yield", "%"], ["dollar", "Broad dollar index", ""]] as const) {
    const old = before?.[key]?.latest, next = evidence[key]?.latest;
    if (old && next && (old.date !== next.date || old.value !== next.value))
      lines.push(`${label} moved from ${old.value}${unit} (${old.date}) to ${next.value}${unit} (${next.date}).`);
  }
  return lines.join(" ");
}

export async function goldReportContext(model: CommodityModel, evidence: GoldEvidence, files: Reference[], date: string) {
  const latest = files.find(f => f.date <= date);
  const priorDay = files.find(f => f.date < date);
  const sections = ["## Cost valuation and monetary demand",
    `The futures quote is ${amount(Math.abs(100 * (model.price / model.costCurve.incentivePrice - 1)))}% ${model.price >= model.costCurve.incentivePrice ? "above" : "below"} the model’s US$${amount(model.costCurve.incentivePrice)}/oz incentive price. The cost curve estimates the price needed to develop marginal mines. ETF demand, official-sector buying and real yields help assess whether investment demand can sustain the observed price. They do not independently establish a monetary fair value.`,
    renderGoldEvidence(evidence), "## Evidence for the monetary thesis", monetaryAssessment(evidence), "## Changes since earlier GOLD reports"];
  let priorThesis = "";
  for (const file of new Set([latest, priorDay])) {
    if (!file) continue;
    const report = readReport(file.filePath);
    if (report?.frontmatter.ticker !== "GOLD") continue;
    sections.push(await compare(report, file.date, model, evidence));
    const excerpt = thesis(report);
    if (excerpt) priorThesis += `\nPrior interpretation (${file.date}, historical only): ${excerpt}\n`;
  }
  if (sections.at(-1)?.startsWith("##")) sections.push("No earlier GOLD report was available for comparison.");
  sections.push("## Perth Mint holding and research limits",
    "The USD futures proxy and reference FX rate describe the AUD market exposure of the unallocated holding. Account fees, the dealer spread, conversion terms and executable Perth Mint buyback prices require separate account or issuer evidence. Physical inventories and consensus price forecasts were not collected.");
  return { sections: sections.join("\n\n"), priorThesis };
}
