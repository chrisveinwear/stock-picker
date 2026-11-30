import { fetchRecentNews } from "./news-fetcher";

const goldPositions = "https://publicreporting.cftc.gov/resource/72hh-3qpy.json";
const headlineAgeDays = 90;

function plain(value: string) {
  return value.replace(/\s+/g, " ").trim().replace(/[\\`*_{}\[\]<>|!#~]/g, "\\$&");
}

async function goldPositioning(asOf: string) {
  const url = new URL(goldPositions);
  url.search = new URLSearchParams({
    cftc_contract_market_code: "088691", $order: "report_date_as_yyyy_mm_dd DESC", $limit: "1",
  }).toString();
  const response = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw Error("CFTC request failed");
  const [row] = await response.json();
  const date = row?.report_date_as_yyyy_mm_dd?.slice(0, 10);
  const age = (Date.parse(asOf) - Date.parse(date)) / 86400000;
  if (!(age >= 0 && age <= 21) || !/^\d+$/.test(row.m_money_positions_long_all)
    || !/^\d+$/.test(row.m_money_positions_short_all)) throw Error("Missing current CFTC observation");
  const net = Number(row.m_money_positions_long_all) - Number(row.m_money_positions_short_all);
  url.searchParams.set("report_date_as_yyyy_mm_dd", row.report_date_as_yyyy_mm_dd);
  return `[CFTC COMEX gold futures](${url.href}) · ${date}. Managed money held ${Math.abs(net).toLocaleString("en-US")} contracts net ${net < 0 ? "short" : "long"}.`;
}

export async function marketResearch(ticker: string, asOf: string, companyName: string | null, commoditySymbol?: string) {
  const [news, positioning] = await Promise.all([
    fetchRecentNews(ticker, companyName ?? undefined, commoditySymbol),
    commoditySymbol === "GC=F" ? goldPositioning(asOf).catch(() => "Current CFTC gold positioning unavailable.") : "",
  ]);
  const seen = new Set<string>();
  const headlines = news.items.flatMap(item => {
    const age = (Date.parse(asOf + "T23:59:59Z") - Date.parse(item.publishedAt ?? "")) / 86400000;
    const url = URL.canParse(item.url ?? "") ? new URL(item.url!) : null;
    if (!(age >= 0 && age <= headlineAgeDays) || !url || !["https:", "http:"].includes(url.protocol) || seen.has(url.href)) return [];
    seen.add(url.href);
    const link = url.href.replace(/\(/g, "%28").replace(/\)/g, "%29");
    return [`- ${new Date(item.publishedAt!).toISOString().slice(0, 10)} · [${plain(item.title)}](${link})${item.summary ? " — " + plain(item.summary) : ""}`];
  });
  const coverage = headlines.length ? headlines.join("\n") : news.source === "none"
    ? "News providers were unavailable for this refresh." : "No dated headlines from the past 90 days were returned.";
  return [`## Market research · checked ${asOf}`, positioning, coverage].filter(Boolean).join("\n\n");
}
