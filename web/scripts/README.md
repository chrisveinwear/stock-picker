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
On another Mac, update the plist paths to its checkout and Node binary before
installing them under `~/Library/LaunchAgents` and loading them with
`launchctl bootstrap gui/$(id -u) <plist>`.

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
