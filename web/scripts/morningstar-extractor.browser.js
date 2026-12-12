// Morningstar Investor page extractor. Runs inside a signed-in premium.morningstar.com.au
// tab in the app's browser pane, driven by Claude on request (see docs/morningstar-capture.md).
// It only reads what the page shows the signed-in user. Nothing here runs on a schedule.
//
// Install once per browser session (the page's own origin keeps it in localStorage):
//   localStorage.spExtractor = <this file's text>
// Run on a page:
//   await (new Function('return ' + localStorage.spExtractor))()('stock')
// Modes: stock | forecast | screener | research | status | send | clear
// Captured items accumulate in localStorage.spCapture until `send` hands them to the
// local app (http://localhost:3000/morningstar/receive) and `clear` removes them.
(async function spExtract(mode, opts) {
  opts = opts || {};
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const clean = (s) => (s || "").replace(/ /g, " ").replace(/[ \t]+/g, " ").trim();
  async function waitFor(fn, ms) {
    const end = Date.now() + (ms || 8000);
    while (Date.now() < end) {
      const v = fn();
      if (v) return v;
      await sleep(250);
    }
    return null;
  }
  const load = () => {
    try { return JSON.parse(localStorage.spCapture || "[]"); } catch { return []; }
  };
  const store = (item) => {
    const items = load().filter((i) => !(i.kind === item.kind && i.ticker === item.ticker));
    items.push(item);
    localStorage.spCapture = JSON.stringify(items);
    return items.length;
  };
  const cellText = (c) => {
    const t = clean(c.innerText);
    if (t) return t;
    const a = c.querySelector("[aria-label]");
    return a ? clean(a.getAttribute("aria-label")) : "";
  };
  const tablesIn = (el) => [...(el ? el.querySelectorAll("table") : [])].map((t) =>
    [...t.rows].filter((r) => r.getAttribute("aria-hidden") !== "true").map((r) => [...r.cells].map(cellText)));
  const sectionByHeading = (name) => {
    const h = [...document.querySelectorAll("h2")].find((x) => clean(x.textContent) === name);
    if (!h) return null;
    let s = h;
    for (let i = 0; i < 4 && s.parentElement; i++) s = s.parentElement;
    return s;
  };
  const clickButton = (root, label) => {
    const b = [...(root || document).querySelectorAll("button,[role=tab]")].find((x) => clean(x.textContent) === label);
    if (b) b.click();
    return !!b;
  };
  async function openSection(label) {
    let menu = document.querySelector('[aria-label="nav-bar-full"]');
    if (!menu) {
      const btn = document.querySelector('[aria-label="nav-bar"] button') || document.querySelector('[aria-label="Main Navigation"]');
      if (btn) btn.click();
      menu = await waitFor(() => document.querySelector('[aria-label="nav-bar-full"]'), 4000);
    }
    if (!menu) return false;
    const li = [...menu.querySelectorAll("li")].find((x) => clean(x.textContent) === label);
    if (!li) return false;
    (li.firstElementChild || li).click();
    await sleep(opts.sectionWait || 3500);
    return true;
  }
  const tickerFromPath = () => {
    const m = location.pathname.match(/\/security\/([A-Z]+)\/([A-Z0-9.]+)/i);
    return m ? { exchange: m[1].toUpperCase(), ticker: m[2].toUpperCase() } : { exchange: null, ticker: null };
  };

  if (mode === "status") {
    const items = load();
    return { items: items.length, kinds: items.map((i) => `${i.kind}:${i.ticker || ""}`), bytes: (localStorage.spCapture || "").length };
  }
  if (mode === "clear") {
    localStorage.removeItem("spCapture");
    return { cleared: true };
  }
  if (mode === "send") {
    const items = load();
    if (!items.length) return { sent: 0 };
    const json = JSON.stringify({ version: 1, source: "premium.morningstar.com.au", sentAt: new Date().toISOString(), items });
    const stream = new Blob([json]).stream().pipeThrough(new CompressionStream("gzip"));
    const buf = new Uint8Array(await new Response(stream).arrayBuffer());
    let bin = "";
    for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
    const b64 = btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    const target = (opts.target || "http://localhost:3000") + "/morningstar/receive#gz=" + b64;
    if (target.length > 1900000) return { error: "payload too large for one hand-off; send fewer items", bytes: target.length };
    setTimeout(() => { location.href = target; }, 50);
    return { sending: items.length, jsonBytes: json.length, urlBytes: target.length };
  }

  if (mode === "stock") {
    const { exchange, ticker } = tickerFromPath();
    if (!ticker) return { error: "not a security page" };
    await waitFor(() => sectionByHeading("Summary"), 10000);
    await sleep(1000);
    const item = { kind: "stock", exchange, ticker, url: location.href, capturedAt: new Date().toISOString() };
    item.name = clean(document.title.replace(/\s*\|\s*Morningstar.*$/, "").replace(/\s*\([A-Z0-9.]+\)\s*$/, ""));
    const starEl = document.querySelector('[aria-label*="out of 5 stars"]');
    item.starsLabel = starEl ? starEl.getAttribute("aria-label") : null;
    item.summaryText = clean(sectionByHeading("Summary") && sectionByHeading("Summary").innerText.replace(/\n+/g, " | "));
    item.overviewText = clean([...document.querySelectorAll("h3,h4")].filter((h) => /Equity Style Box|Sector|Industry|Market Cap|Price \/ Book|Forward Div Yield/.test(h.textContent))
      .map((h) => clean(h.textContent) + ": " + clean(h.nextElementSibling ? h.nextElementSibling.textContent : "")).join(" | "));
    item.ratingPanel = [...document.querySelectorAll("h3")]
      .filter((h) => /^(Uncertainty|1-Star Price|5-Star Price|Economic Moat|Capital Allocation|Fair Value|Close Price|Valuation|Controversy Level)$/.test(clean(h.textContent)))
      .map((h) => [clean(h.textContent), clean(h.nextElementSibling ? h.nextElementSibling.textContent : h.parentElement.textContent)]);

    const sections = {};
    const want = [
      ["Analysis", "Morningstar’s Analysis"],
      ["Key Metrics", "Key Metrics"],
      ["Valuation", "Valuation"],
      ["Dividends", "Dividends & Splits"],
    ];
    for (const [menuLabel, heading] of want) {
      const opened = await openSection(menuLabel);
      const el = sectionByHeading(heading);
      const entry = { opened, text: el ? clean(el.innerText).slice(0, 60000) : null, tables: tablesIn(el) };
      if (menuLabel === "Key Metrics" && el) {
        clickButton(el, "10 Years");
        await sleep(2000);
        entry.views = {};
        for (const view of ["Financial Summary", "Growth", "Profitability and Efficiency", "Financial Health", "Cash Flow"]) {
          if (!clickButton(el, view)) continue;
          await sleep(2000);
          entry.views[view] = tablesIn(el);
        }
        entry.text = null;
      }
      if (menuLabel === "Financials" && el) {
        entry.views = {};
        for (const view of ["Income Statement", "Balance Sheet", "Cash Flow"]) {
          if (!clickButton(el, view)) continue;
          await sleep(2000);
          entry.views[view] = tablesIn(el);
        }
        entry.text = clean(el.innerText).slice(0, 4000);
      }
      sections[menuLabel] = entry;
    }
    item.sections = sections;
    const n = store(item);
    const a = sections.Analysis;
    return { stored: ticker, items: n, analysisChars: a && a.text ? a.text.length : 0,
      keyMetricViews: Object.keys((sections["Key Metrics"] || {}).views || {}).length,
      dividendTables: (sections.Dividends || {}).tables ? sections.Dividends.tables.length : 0 };
  }

  if (mode === "forecast") {
    const { exchange, ticker } = tickerFromPath();
    if (!ticker) return { error: "not a security page" };
    await waitFor(() => document.querySelector("table"), 10000);
    await sleep(1000);
    const main = document.querySelector("main") || document.body;
    const text = clean(main.innerText);
    const asOf = (text.match(/Summary as of ([0-9]{1,2} [A-Za-z]{3} [0-9]{4})/) || [])[1] || null;
    const item = { kind: "forecast", exchange, ticker, url: location.href, capturedAt: new Date().toISOString(), asOfText: asOf, tables: tablesIn(main) };
    const n = store(item);
    return { stored: ticker, items: n, tables: item.tables.length, asOf };
  }

  if (mode === "screener") {
    await waitFor(() => document.querySelector("table"), 10000);
    const views = opts.views || ["Valuation", "Quality", "Financial strength", "Income", "Growth & performance"];
    const out = { kind: "screener", ticker: location.pathname, url: location.href, capturedAt: new Date().toISOString(), views: {} };
    const rangeText = () => (document.body.innerText.match(/(\d+) to \d+ of \d+ items/) || [])[0] || "";
    async function firstPage() {
      for (let i = 0; i < 40 && !/^1 to /.test(rangeText()); i++) {
        const prev = [...document.querySelectorAll("button")].find((b) => /^prev/i.test(b.getAttribute("aria-label") || "") && !b.disabled);
        if (!prev) break;
        const before = rangeText();
        prev.click();
        await waitFor(() => rangeText() && rangeText() !== before && document.querySelector("table"), 15000);
        await sleep(300);
      }
    }
    // Merge into an earlier screener capture so views can be taken one call at a time.
    const earlier = load().find((i) => i.kind === "screener" && i.ticker === location.pathname);
    if (earlier) out.views = earlier.views || {};
    for (const view of views) {
      if (!clickButton(document, view)) continue;
      await sleep(2500);
      await firstPage();
      const rows = [];
      let header = null;
      for (let page = 0; page < 40; page++) {
        const t = document.querySelector("table");
        if (!t) break;
        const r = [...t.rows].map((row) => [...row.cells].map(cellText));
        header = header || r[0];
        const body = r.slice(1);
        const firstKey = body[0] ? body[0][0] : null;
        if (rows.length && rows[rows.length - body.length] && firstKey === rows[rows.length - body.length][0]) break;
        rows.push(...body);
        const next = [...document.querySelectorAll("button")].find((b) => /^next$/i.test(b.getAttribute("aria-label") || "") && !b.disabled && b.getAttribute("aria-disabled") !== "true");
        if (!next) break;
        const before = rangeText();
        next.click();
        if (!(await waitFor(() => rangeText() && rangeText() !== before && document.querySelector("table"), 15000))) break;
        await sleep(600);
      }
      out.views[view] = { header, rows };
      await firstPage();
    }
    const n = store(out);
    return { stored: "screener", items: n, views: Object.fromEntries(Object.entries(out.views).map(([k, v]) => [k, v.rows.length])) };
  }

  if (mode === "research") {
    await waitFor(() => document.querySelector("table"), 10000);
    const rangeText = () => (document.body.innerText.match(/(\d+) to \d+ of \d+ items/) || [])[0] || "";
    let rows = [];
    let header = null;
    for (let page = 0; page < (opts.pages || 10); page++) {
      const t = document.querySelector("table");
      if (!t) break;
      const r = [...t.rows].map((row) => [...row.cells].map(cellText));
      header = header || r[0];
      rows = rows.concat(r.slice(1));
      const next = [...document.querySelectorAll("button")].find((b) => /^next$/i.test(b.getAttribute("aria-label") || "") && !b.disabled);
      if (!next) break;
      const before = rangeText();
      next.click();
      if (!(await waitFor(() => rangeText() && rangeText() !== before && document.querySelector("table"), 15000))) break;
      await sleep(500);
    }
    const item = { kind: "research", ticker: "latest-research", url: location.href, capturedAt: new Date().toISOString(), header, rows };
    const n = store(item);
    return { stored: "research", items: n, rows: item.rows.length };
  }

  return { error: "unknown mode " + mode };
})
