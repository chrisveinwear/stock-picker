# Morningstar Investor capture

Reads the owner's Morningstar Investor pages (premium.morningstar.com.au) in the
Claude desktop app's browser pane and stores them in the app. It runs only when
the owner asks, while they are signed in. Claude never signs in or types a
password. Keep use light and personal: Morningstar's terms restrict automated
collection, so there is no schedule and no bulk crawling beyond the tracked list.

## What it stores

| Table | From | Contents |
|---|---|---|
| `morningstar_stocks` | stock page | fair value, stars, uncertainty, moat, capital allocation, 1★/5★ prices, stated cost of equity, the seven analysis blocks, 10-year Key Metrics, valuation multiples, dividends |
| `morningstar_forecasts` | `/forecast` tab | Morningstar's own 5-year estimates (not consensus) |
| `morningstar_screen` | AU stocks screener | all ~199 covered stocks across the five views |
| `morningstar_research` | Latest Research | dated analyst notes (about a month) |

Each capture also updates `morningstar_data`, the older table the Screener and
Entry Prices pages read for P/FV and stars.

Shown at `/morningstar` (our fair value against Morningstar's, 4–5★ list, notes)
and in the Morningstar card on each research page.

## How it runs

1. **Install** the extractor in the Morningstar tab once per browser session.
   Its source is `scripts/morningstar-extractor.browser.js`. Store the function
   (everything from `(async function spExtract`) as
   `localStorage.spExtractor` on a premium.morningstar.com.au page.
2. **Run** each mode on the matching page:
   `await (new Function('return ' + localStorage.spExtractor))()(mode, opts)`
   - `screener` on `/investments/screener/ST/au-stocks`. This can exceed one
     browser-tool call; pass `{views: ['Quality']}` etc. and it merges views.
   - `research` on `/investments/screener/ST/latest-research` (`{pages: 9}`).
   - `stock` on `/investments/security/ASX/{CODE}` (about 25 s: it opens each
     section through the section menu, since they load only when opened).
   - `forecast` on `/investments/security/ASX/{CODE}/forecast`.
   Items queue in `localStorage.spCapture`; `status` lists them.
3. **Send** with `send`: about five stocks (stock + forecast) at a time. It
   gzips the queue and navigates to `http://localhost:3000/morningstar/receive#gz=…`
   (Morningstar's CSP blocks direct calls to localhost). The page posts it to
   `POST /api/morningstar/capture` and shows what was saved.
4. **Clear** with `clear` back on a Morningstar page once everything is sent.

Tracked stocks Morningstar covers are those on `/morningstar` marked
"screener only" or with an older capture date.

## Known limits

- Morningstar's ASX page for a dual-listed NZ company (SPK, EBO) shows prices
  as A$, but whether its fair value is A$ or NZ$ has not been checked.
- The cost of equity is read from the "Fair Value and Profit Drivers" text only
  when the analyst states it; otherwise it is blank.
- The Financial Statements section does not render its tables on these pages,
  so statements come from Key Metrics only.
- Consensus estimates, results dates and short interest are not on Morningstar
  Investor.
