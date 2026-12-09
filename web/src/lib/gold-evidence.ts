// WGC table 1 reports tonnes. Read the named quarter column: full-year
// editions can place annual totals and percentage changes beside it.
const wgcBase = "https://www.gold.org/goldhub/research/gold-demand-trends/gold-demand-trends-";
const series = [
  ["Mine production", /^mine production$/i],
  ["Recycled gold", /^recycled gold$/i],
  ["Total supply", /^total supply$/i],
  ["Jewellery consumption", /^jewellery consumption$/i],
  ["ETF net demand", /^ETFs? (?:and|&) similar products$/i],
  ["Central-bank net demand", /^central banks?(?: and| &) other institutions$/i],
] as const;

function quarter(date: string, lag: number) {
  const d = new Date(date + "T00:00:00Z");
  const end = new Date(Date.UTC(d.getUTCFullYear(), Math.floor(d.getUTCMonth() / 3) * 3 - lag * 3, 0));
  const year = end.getUTCFullYear();
  const number = Math.floor(end.getUTCMonth() / 3) + 1;
  return { year, number, end: end.toISOString().slice(0, 10),
    url: wgcBase + (number === 4 ? "full-year-" : `q${number}-`) + year };
}

function cells(row: string) {
  return Array.from(row.matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi), m => m[1]
    .replace(/<[^>]*>/g, "").replace(/&(?:nbsp|#160);/gi, " ").replace(/&amp;/g, "&")
    .replace(/(?:’|&rsquo;|&#0?39;|&#8217;)/g, "'").replace(/\s+/g, " ").trim());
}

export function quarterValues(html: string, q: number, year: number) {
  const period = new RegExp(`^Q${q}\\s*['’]?\\s*(?:${year}|${year % 100})$`, "i");
  for (const table of html.matchAll(/<table\b[^>]*>([\s\S]*?)<\/table>/gi)) {
    const rows = Array.from(table[1].matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi), m => cells(m[1]));
    const col = rows.find(r => r.some(c => period.test(c)))?.findIndex(c => period.test(c));
    if (col === undefined) continue;
    const values = series.flatMap(([label, pattern]) => {
      const raw = rows.find(r => pattern.test(r[0]))?.[col]?.replace(/,/g, "");
      return raw && /^-?\d+(\.\d+)?$/.test(raw) ? [{ label, tonnes: Number(raw) }] : [];
    });
    if (values.some(v => v.label === "Total supply")) return values;
  }
  return [];
}

async function quarterlyBalance(date: string) {
  for (let lag = 0; lag <= 1; lag++) {
    const release = quarter(date, lag);
    const response = await fetch(release.url, { cache: "no-store", signal: AbortSignal.timeout(12000) });
    if (response.status === 404) continue;
    if (!response.ok) throw Error("Quarterly table unavailable");
    const observations = quarterValues(await response.text(), release.number, release.year);
    if (!observations.length) throw Error("Unrecognised quarterly table");
    return { date: release.end, url: release.url, observations };
  }
  throw Error("No published quarterly table found");
}

export async function fred(seriesId: string, date: string) {
  const end = Date.parse(date);
  const start = new Date(end - 45 * 86400000).toISOString().slice(0, 10);
  const url = `https://fred.stlouisfed.org/graph/fredgraph.csv?id=${seriesId}&cosd=${start}&coed=${date}`;
  const response = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(12000) });
  if (!response.ok) throw Error("FRED unavailable");
  const [header, ...lines] = (await response.text()).trim().split(/\r?\n/);
  if (header.split(",")[1] !== seriesId) throw Error("Unexpected FRED series");
  const rows = lines.flatMap(line => {
    const [day, value] = line.split(",");
    return /^\d{4}-\d\d-\d\d$/.test(day) && day >= start && day <= date && /^-?\d+(\.\d+)?$/.test(value)
      ? [{ date: day, value: Number(value) }] : [];
  });
  const latest = rows.at(-1);
  if (!latest || end - Date.parse(latest.date) > 14 * 86400000) throw Error("No recent observation");
  const comparisonDay = new Date(Date.parse(latest.date) - 30 * 86400000).toISOString().slice(0, 10);
  return { latest, previous: rows.filter(r => r.date <= comparisonDay).at(-1), url };
}

export async function goldEvidence(date: string) {
  const [balance, realYield, dollar] = await Promise.all([
    quarterlyBalance(date).catch(() => null), fred("DFII10", date).catch(() => null),
    fred("DTWEXBGS", date).catch(() => null),
  ]);
  return { balance, realYield, dollar };
}

export type GoldEvidence = Awaited<ReturnType<typeof goldEvidence>>;

export function renderGoldEvidence(evidence: GoldEvidence) {
  const { balance, realYield, dollar } = evidence;
  const lines = ["## Physical supply and investment demand"];
  if (balance) {
    lines.push(`[World Gold Council quarterly balance](${balance.url}), quarter ending ${balance.date}. All figures are tonnes for the quarter.`,
      "| Measure | Tonnes |\n| --- | ---: |\n" + series.map(([label]) => {
        const value = balance.observations.find(v => v.label === label);
        return `| ${label} | ${value?.tonnes.toLocaleString("en-US") ?? "Unavailable"} |`;
      }).join("\n"));
  } else lines.push("The World Gold Council quarterly balance could not be verified on this refresh. Current supply, ETF flows and central-bank purchases are unavailable.");
  lines.push("## Real yields and the US dollar");
  for (const [label, data, unit] of [["US ten-year real Treasury yield", realYield, "%"],
    ["Broad US dollar index", dollar, " index points"]] as const) {
    lines.push(data ? `[${label}](${data.url}) was ${data.latest.value}${unit} on ${data.latest.date}.` +
      (data.previous ? ` The reading on ${data.previous.date} was ${data.previous.value}${unit}.` : "")
      : `${label} unavailable on this refresh.`);
  }
  return lines.join("\n\n");
}
