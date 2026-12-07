# Automatic refresh on the Mac

The macOS LaunchAgents run the scripts against the app's local SQLite database.
They run in the logged-in Mac user session and require internet access. macOS
can coalesce missed runs after sleep. A powered-off Mac cannot run the jobs.

| Job | Brisbane schedule | What it refreshes |
| --- | --- | --- |
| `com.stockpicker.refresh` | 01:30, 07:30, 13:30, 19:30 | Research reports for saved tickers, active picks, watchlist entries, portfolio equities and physical metals |
| `com.stockpicker.data` | 06:30, 18:30 | Both Sharesight portfolios, quote caches and watchlist alerts |
| `com.stockpicker.news` | 07:00 daily | Portfolio-news digest |

Research enters the queue at six days old. Each run works through up to a fifth
of the universe, rounded up. Failed tickers are retried after a cooldown, with
untried tickers and the least recently attempted failures first. A report at
least seven days old, or a ticker with no report, is shown as overdue.
Reports and valuation sidecars are saved locally without an automatic Git push.

Data sync retries each failed step twice. News retries tickers where both
providers failed, while pacing daily Firecrawl requests. The next runs continue
to retry. Open **Refresh Status** in the sidebar for timestamps, overdue reports
and unresolved errors. Logs are in `web/scripts/refresh-due.log`,
`web/scripts/refresh-data.log` and `web/scripts/refresh-news.log`.

From `web/`, preview the research queue with
`node --import tsx scripts/refresh-due.ts --weekly --dry-run`.
The plists in `scripts/` are templates: launchd needs absolute paths, so they
hold `__WEB_DIR__`, `__NODE_BIN__` and `__NODE_DIR__` placeholders instead of a
particular user's checkout. Install them with `scripts/install-launchd.sh`. It
fills in this checkout's `web/` directory and the `node` on your PATH (override
with `NODE_BIN=/path/to/node`), writes the results to `~/Library/LaunchAgents`
and loads them with `launchctl bootstrap`. Re-run it after moving the checkout.
Add `--dry-run` to print the rendered plists without installing anything.

## AI models

Every model call goes through `src/lib/ai/gateway.ts`. Model ids and each job's
order of models live in `src/lib/ai/models.ts`. Every attempt is logged to the
`ai_calls` table; open **Settings → AI models and usage** to see spend, setup
and recent calls. Settings in `web/.env.local`:

| Variable | Purpose |
| --- | --- |
| `AI_LADDER_REPORTWRITER`, `AI_LADDER_NEWSCLASSIFIER` | Comma-separated models to try for that job, e.g. `claude-cli:sonnet,openrouter:vendor/model:free` |
| `AI_DAILY_CAP_USD` | Daily limit on paid model spend (default 1) |
| `OPENROUTER_API_KEY` | OpenRouter models (the Nemotron report fallback) |
| `OPENCODE_API_KEY` | Paid OpenCode models for commentary |
| `CLAUDE_BINARY`, `OPENCODE_BIN`, `OLLAMA_URL` | Where to find the Claude CLI, OpenCode CLI and Ollama |
| `CLAUDE_REPORT_TIMEOUT_MS` | Limit on one Claude CLI run (default 10 minutes) |

`REPORT_FALLBACK_MODEL` and `NEWS_CLASSIFIER_MODEL` are no longer read; use the
ladder variables instead.

## Manual research refresh

The manual rotation and individual-ticker commands are also available.

```bash
cd web
npm run refresh:due              # refresh today's due targets
npx tsx scripts/refresh-due.ts --dry-run     # show what would refresh, do nothing
npx tsx scripts/refresh-due.ts --no-commit   # generate but don't commit/push
npx tsx scripts/refresh-due.ts --per-day=3   # override daily quota
npx tsx scripts/refresh-due.ts --min-age=30  # override staleness threshold (days)

# Force a one-off regeneration of a specific item (bypasses the rotation)
npx tsx scripts/refresh-due.ts --ticker=CSL --type=stock --name="CSL Limited"
npx tsx scripts/refresh-due.ts --ticker=GOLD --type=metal --name="Gold (XAU/USD)"
```

What's due is also visible via the API: `GET /api/research/refresh-due?all=1`.

## Equity valuations and offline verification

Run the following scripts from `web/`. The app adds valuation revision tables and backfills identified AUD central values when it opens the existing database. Each new equity valuation archives its observations, applicable released filings, applied assumptions, executable source and dependency lock. The current report and watchlist point to the published run. Same-day regeneration retains the earlier revision. An interrupted Markdown or JSON export is recovered from the committed database on the next access.

| Command | What it checks |
| --- | --- |
| `npm run valuation:verify-cohort -- 2026-11-30` | Runs the current engine and renderer against frozen v2 JSON sidecars. Older records lack some raw inputs, so this is a migration comparison. An optional second argument selects another reports directory. |
| `npm run valuation:test-publication -- 2026-11-30` | Fetches current observations for the equity cohort identified on that date, runs the actual publication handler in a new temporary workspace, and checks database, exports, watchlist, history, decision eligibility, and offline replay for every ticker. It prints the workspace containing the result JSON and disposable database. |
| `npm run valuation:replay -- RUN_ID [DATABASE]` | Checks the input and content digests and repeats the stored model from frozen observations and assumptions. |
| `npm run valuation:validate-forecasts -- --db DATABASE --as-of YYYY-MM-DD` | Scores forecasts against subsequently released comparable periods, with a trailing baseline and coverage counts. A cohort with no matured outcomes cannot establish predictive performance. |

Use `GET /api/research/valuation?ticker=BXB.AX&revisions=1` to list revisions and append `&run=RUN_ID` to the ticker query to inspect a specific revision. Historical imports with no original raw snapshot retain their documents. To replay after a code change, supply an additional new directory to the replay command to extract the matching source and lockfile. Install the locked dependencies in that directory and run its replay script against the same database using an absolute database path.

The optional `VALUATION_FILINGS_DIR` points to a directory of per-ticker JSON files. The bundled filing catalogue and per-field conventions are in `filings/`. Filed facts become available under their own publication dates. Analysts can extend coverage by adding a sourced release for a new ticker.

## Forecast accuracy against subsequent filings

From `web/`, run `node --import tsx scripts/validate-forecasts.ts --as-of YYYY-MM-DD`.
The command reads the SQLite archive and the issuer filing catalogue offline. Use
`--db /path/to/stock-picker.db` for a copy of the database, and
`VALUATION_FILINGS_DIR` for supplemental issuer filings. Each issuer file uses
the format in `web/filings/annual.json`. Add `--observations` to inspect each
scored forecast, baseline, actual and filing URL.

The first published forecast per issuer, model version, fiscal year end and horizon
is compared with the earliest subsequent annual filing for that period. Dates with
unknown release times become available on the following UTC day. Revenue, net
income and equity cash flow are scored in statement currency using the FX rate
saved with the forecast. Their errors are expressed as symmetric percentages.
Net margin errors are in percentage points. Positive bias indicates overprediction.
The paired baseline carries forward the latest annual filed result available in
the original snapshot. Scenario coverage measures how often filed outcomes fall
within the saved operating scenarios. Reports distinguish pending years, missing
filings, currency or definition mismatches, withheld valuations and reverse DCF
range misses. The sector summary counts how often policy bounds constrained a
published screen's observed beta, CAPM after beta policy, or historical revenue
growth. Each rate includes only runs where that driver was evaluated. An empty
score means the archive lacks comparable outcomes.

To compare a frozen dcf-v2 batch with the revised model, run
`node --import tsx scripts/verify-equity-cohort.ts YYYY-MM-DD /path/to/v2-cohort`.
Supply `--live-db /path/to/publication.db` to include the archived fresh runs
from the publication check. Each row reports the effect of choosing the old standalone
DCF, applying the revised method and input rules, adding filed observations, changing
to fresh inputs at fixed assumptions and finally changing assumptions. The output
includes the source and financial currency of filed corrections. Numerical changes
require two published, same-currency valuations.

The November release archive at `docs/evidence/dcf-validation-2026-11-30.sqlite.gz` contains only the two revision and source-build tables. From `web/`, the following example restores the evidence to a temporary directory, lists its saved runs and reproduces the assumption review without calling the data providers.

```sh
validation_dir=$(mktemp -d)
gzip -dc ../docs/evidence/dcf-validation-2026-11-30.sqlite.gz > "$validation_dir/cohort.sqlite"
sqlite3 "$validation_dir/cohort.sqlite" "SELECT ticker,id FROM valuation_runs WHERE replay_json IS NOT NULL ORDER BY ticker"
node --import tsx scripts/review-assumption-bounds.ts --db "$validation_dir/cohort.sqlite" --date 2026-11-30 --output "$validation_dir/review.md"
```

For each new equity, the archived run includes raw Yahoo beta, reconciled EPS, consecutive annual sales growth, applied bounds, cash-flow candidates and selection reasons. Australian-dollar runs capture the RBA F2 ten-year yield or record a policy fallback. Eligible ASX price histories also produce a diagnostic regression on up to 60 paired, completed monthly adjusted returns against the STW.AX benchmark ETF. The beta check requires 36 observations and reports its window, standard error and R². Threshold activation requires held-out validation of the effective model version.
