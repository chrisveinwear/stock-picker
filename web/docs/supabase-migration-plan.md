# Moving stock-picker's database to Supabase: plan

> **Status: PLAN, decisions recorded, waiting for the owner's go-ahead to start.** No code is written, no migration is run and no data is copied until the owner says yes. The owner approves each paid item, each commit and push, and each `--apply`.
> First written 2026-12-28 by Claude, from the code on `main` at `91c0038` and a read-only copy of `web/data/stock-picker.db` taken that day. Revised the same day with the owner's answers to section 10.

## 0. Summary

**Goal:** the app runs on any of the owner's Macs, and every Mac sees the same data.

**The plan (owner's decisions, section 10):**

- **Database:** Supabase Postgres, Free plan, in the owner's personal project `qjqtadidwiobyfllzefm`, reached through Drizzle's `postgres-js` driver.
- **App:** each Mac runs the Next.js app on itself, on `127.0.0.1`. There's no hosting and no public URL; Vercel isn't part of this plan (section 6.3).
- **Login:** none. The localhost-only guard stays (Q7, confirmed by the owner).
- **Jobs:** every scheduled job, with AI or without, runs on **one "worker Mac"**: the Mac that runs them today. A Postgres lock stops two Macs from ever running the same job.
- **Report markdown:** Postgres is the source of truth, so every Mac sees the same reports. Only the worker Mac writes the git copy.
- **Filing PDFs:** move to a Google Drive folder on the owner's personal Google account, synced to every Mac by Google Drive for desktop. Only the worker Mac writes there.
- **Secrets:** each Mac's macOS login keychain. This is a recorded exception to the team's Secret Manager rule, because this is a personal project (section 7).
- **Dates:** converted to Postgres `timestamptz` and `date` in this migration.
- **SQLite:** keeps running the live app on `main` until a single cutover. Rollback means going back to the pre-cutover tag and the untouched SQLite file.

**Effort:** about 10.5–14.5 working days of Claude-assisted work, plus a week of watching after cutover (section 9). Converting the dates now (Q9) accounts for about 2.5–4 of those days.

**Cost:** A$0/month on the Supabase Free plan, plus the personal Google Drive storage the PDFs use (970 MB). Supabase Pro (about US$25/month) is the upgrade only if the project ever pauses.

## 1. What exists today (survey)

### 1.1 Database setup

- `web/src/db/index.ts` opens `web/data/stock-picker.db` with `better-sqlite3`, sets WAL and `foreign_keys`, and wraps it in `drizzle-orm/better-sqlite3`.
- Every call to `getDb()` also runs `recoverReportExports`, and on report reads `repairMissingExports`. These are synchronous calls that write files to disk (`web/src/db/report-archive.ts`).
- `web/drizzle.config.ts` names `dialect: "sqlite"`, but there is **no `drizzle/` migrations folder**. The schema is built at run time by "ensure" functions:

| Where | Creates or alters |
| --- | --- |
| `src/db/report-archive.ts` | `valuation_migrations`, `valuation_builds`, `valuation_runs`, `report_exports`. Adds `research_reports.valuation_run_id` and `fair_value`, the partial unique index `research_current_revision`, and a one-off data migration ("canonical-fair-value") |
| `src/lib/ai/call-log.ts` | `ai_calls` (raw SQL, not in any Drizzle schema) |
| `src/lib/alerts.ts` | adds `alert_log.read`, `confidence`, `detail` |
| `src/lib/filings/schema.ts` | `filing_documents`, `filing_facts`, `filing_source_checks` (Drizzle tables kept outside `db/schema.ts`) |
| `src/lib/portfolio-schema.ts` | `holding_facts`, `closed_positions`, `portfolio_cash_flows`, `price_market_times` |
| `src/lib/morningstar-capture.ts` | `morningstar_stocks`, `morningstar_forecasts`, `morningstar_screen`, `morningstar_research` |
| `src/lib/screener/store.ts` | `screen_runs`, `screen_results`, adds `passing_tickers` |

### 1.2 Data volume (read-only copy, 2026-12-28)

- **Database:** 24 MB, 30 tables, about 4,900 rows.
- **Biggest tables by content:**
  - `valuation_runs`: 201 rows, about 17 MB of markdown, sidecar and replay JSON.
  - `valuation_builds`: 16 rows, about 6 MB of gzipped source.

| Table | Rows | Table | Rows |
| --- | --- | --- | --- |
| ai_calls | 689 | news_items | 508 |
| alert_log | 102 | portfolio_holdings | 21 |
| closed_positions | 0 | portfolio_cash_flows | 0 |
| filing_documents | 129 | price_cache | 34 |
| filing_facts | 1,488 (auto 914 / confirmed 523 / rejected 51) | price_market_times | 26 |
| filing_source_checks | 25 | report_exports | 0 |
| fund_transactions | 35 | research_reports | 328 (184 with no valuation run) |
| holding_facts | 0 | screen_results | 200 |
| metal_transactions | 76 | screen_runs | 18 |
| morningstar_data | 220 | stock_picks | 0 |
| morningstar_forecasts | 20 | valuation_assumptions | 0 |
| morningstar_research | 87 | valuation_builds | 16 |
| morningstar_screen | 199 | valuation_migrations | 1 |
| morningstar_stocks | 21 | valuation_runs | 201 |
| news_fetch_state | 27 | watchlist | 28 |

### 1.3 SQLite-specific features in use

| Feature | Where | Count |
| --- | --- | --- |
| Synchronous `.all()` / `.get()` / `.run()` / `.values()` and raw `$client.prepare()` / `.exec()` | 64 files (49 app/lib, 12 scripts, 3 db) | about 250 call sites |
| Sync transactions `db.transaction(() => …)` | report-archive (3, with `.immediate()`), research generate (2), research delete, portfolio/[id], valuation assumptions (2), alerts, filings store, morningstar-capture, news-intel, backfill-thresholds | 14 |
| `.immediate()` (write lock taken at BEGIN) | `src/db/report-archive.ts` | 3 |
| `lastInsertRowid`, `.changes`, `.pluck()` | call-log, filings store, others | 12 |
| `PRAGMA table_info`, `sqlite_master` probes | report-archive, alerts, ensure functions, validate scripts | 9 |
| Defaults `datetime('now')` (`YYYY-MM-DD HH:MM:SS` UTC text) and `strftime('%Y-%m-%dT%H:%M:%fZ','now')` | `db/schema.ts` (15 columns), `ai_calls.ts` | 16 |
| Code that builds a cutoff in that exact text format and compares strings | `src/lib/alerts.ts:64` and `:124` (`sqliteTimestamp`), `api/research/generate/route.ts:302` | 2 places |
| Dates and times stored as text (section 3.1) | 21 tables | about 50 columns |
| Booleans stored as `integer({ mode: "boolean" })` | watchlist, alert_log, news_items | 6 columns |
| JSON stored as `text` (`metrics_json`, `analysis_json`, `replay_json`, `sidecar_json`, `passing_tickers` …) | several tables | about 10 columns |
| `real` columns (8-byte float in SQLite) | almost every money and ratio column | many |
| Self-referencing foreign key `valuation_runs.parent_id`; partial unique index | report archive | 2 |

Not in use: `json_extract`, `GLOB`, `COLLATE NOCASE`, `INSERT OR REPLACE`. The upserts already use `ON CONFLICT`, which Postgres supports.

### 1.4 Tests

16 test files open in-memory SQLite: `src/db/report-archive.test.ts`, `alerts`, `news-intel`, `filings`, `screener`, `morningstar-capture`, `refresh-queue`, `portfolio-accuracy`, `financial-workflows`, `sector-publish`, `verified-report`, `verified-gold-report`, `quote-fallback`, `list-input`, `ai/gateway`, `valuation/forecast-validation`.

### 1.5 State kept on local disk (outside the database)

| Path | What | In git? |
| --- | --- | --- |
| `web/reports/<TICKER>/<date>.md` and `.valuation.json` | Report exports and valuation sidecars, read by `src/lib/report-store.ts` and `src/lib/valuation/store.ts` with `fs`. 535 files, 12 MB | Partly: 429 tracked, the rest untracked |
| `web/data/filings/<CODE>/*.pdf` | Downloaded annual and half-year reports: 130 files, 970 MB, largest 153 MB. The app never serves them; the filings job reads them | No (git-ignored) |
| `web/data/*-refresh-status.json` | Job status, read by the banner and Refresh Status page (`src/lib/job-status.ts`) | No |
| `web/data/refresh-jobs.lock` | One-job-at-a-time lock (`src/lib/job-lock.ts`) | No |
| `web/data/sharesight-tokens.json` | Sharesight OAuth tokens, rotated by the app (`src/lib/sharesight.ts`). **A secret: not opened for this plan** | No |
| `web/data/filings-sources.json` | Investor-centre URLs per ticker (configuration) | No |
| `web/scripts/*.log` | Job logs | Some are untracked |

### 1.6 Jobs and AI

- **launchd jobs:** `refresh` (`refresh-due.ts`), `data` (`refresh-data.ts`), `news` (`refresh-news.ts`) and `screen` (`screen-universe.ts`), plus `filings` (`refresh-filings.ts`), which is not installed.
- **AI transports** (`src/lib/ai/transports/`): `claude-cli`, `ollama` and `opencode-cli`, which are local programs, and `openrouter` and `opencode-http`, which are HTTP.
  - The report writer, the news classifier and the filings extractor default to the local CLIs.
- **`/api/research/generate`** has `maxDuration = 900` and runs the Claude CLI inside the web request. That works on any Mac with the CLI installed and signed in.
- **`src/proxy.ts`, using `src/lib/request-guard.ts`,** refuses any request whose Host is not loopback. That's the app's only protection, and it stays (section 7).

## 2. Target setup

| Item | Choice |
| --- | --- |
| Project | `qjqtadidwiobyfllzefm`: Free plan, the owner's personal Supabase account. Confirm the region is Sydney (`ap-southeast-2`) under Project Settings → General: every page load from every Mac crosses this distance, and a region can't be changed later |
| Driver | `drizzle-orm/postgres-js` with the `postgres` package |
| App and job connection (every Mac) | **Session pooler** (Supavisor, port 5432 on the `pooler.supabase.com` host). It works on IPv4 home and office networks, and allows prepared statements. A small pool (`max: 5`) per Mac |
| Migration connection | **Direct** (port 5432, `db.qjqtadidwiobyfllzefm.supabase.co`) for `drizzle-kit migrate`. The direct host is IPv6-only; on an IPv4-only network use the session pooler instead |
| Database role | A dedicated `stock_picker_app` login role that owns the app's tables and can do nothing else. The Macs never get the `postgres` superuser password. Migrations run as `postgres`, from the worker Mac only |
| Settings on each Mac | Secrets from the keychain (section 7): `DATABASE_URL` everywhere, `DIRECT_URL` on the worker only. Plain settings in `~/.config/stock-picker/config.json` (outside the repo): `FILINGS_DIR` (section 5), and `STOCKPICKER_WORKER=1` on the worker only |
| Staging | A second free project, `stock-picker-staging`, for building and dry runs (Q13). `qjqtadidwiobyfllzefm` stays clean for production |
| Tier | **Free:** 500 MB database (we use 24 MB). Projects pause after about a week with no activity; the worker Mac's twice-daily data job should keep it active, but that isn't guaranteed. No downloadable backups, so the worker Mac takes its own nightly `pg_dump` (section 6.2). **Pro** (about US$25/month) only if it ever pauses |

## 3. Schema conversion

1. **Write one Postgres schema.** Write `web/src/db/schema.pg.ts` with `pgTable`, folding in every table that is now created at run time: the filings tables, `ai_calls`, the portfolio-accuracy tables, the Morningstar-capture tables, the screener tables and the report-archive tables. drizzle-kit then owns the whole schema. Delete the ensure functions in the cutover phase.
2. **Map the types:**

| SQLite (Drizzle) | Postgres (Drizzle) | Note |
| --- | --- | --- |
| `integer().primaryKey({ autoIncrement: true })` | `integer().primaryKey().generatedByDefaultAsIdentity()` | "By default" lets the copy insert the existing ids; then `setval` each sequence to `max(id)` |
| `integer` | `integer` | Values checked: none exceed 2^31 |
| `real` | **`doublePrecision`** | **Not** Postgres `real`, which is a 4-byte float and would lose precision on money and share counts |
| `integer({ mode: "boolean" })` | `boolean` | The copy maps 0/1 to false/true |
| `text` timestamps | **`timestamp({ withTimezone: true, mode: "date" })`** (`timestamptz`), default `now()` | The owner's Q9 decision. Code receives JS `Date` objects (section 3.1) |
| `text` calendar dates | **`date({ mode: "string" })`** | Code keeps receiving `"YYYY-MM-DD"` strings, so little code changes |
| `news_items.published_at` | stays `text` | It holds relative strings such as "3 hours ago", not dates |
| `text` JSON | `text` | Switching to `jsonb` is optional later; the dry run checks that every value parses |
| `text` primary keys, unique indexes, partial unique index `research_current_revision` | same | Postgres supports partial indexes |
| Self-referencing `valuation_runs.parent_id` | same | The copy inserts parents first (ordered by `created_at`) |
| `sqlite_sequence`, `valuation_migrations` | dropped | `valuation_migrations` held a one-off flag that has already run; drizzle's own journal replaces it |

3. **Configure drizzle-kit.** Add `web/drizzle.pg.config.ts` with `dialect: "postgresql"`, `out: "./drizzle/pg"` and `dbCredentials.url = DIRECT_URL`.
4. **Generate and apply the first migration.** `npx drizzle-kit generate` produces `drizzle/pg/0000_*.sql`. Review it by hand, commit it, then run `npx drizzle-kit migrate` against staging. Later changes are new generated migrations, never `push` against production.
5. **Enable RLS.** The same migration turns on Row Level Security for every table, with no policies, and grants the tables to `stock_picker_app` (section 7).

### 3.1 Dates and times (Q9: convert now)

The survey of every date-like column in the copy (2026-12-28):

| Kind | Columns | Values today |
| --- | --- | --- |
| **Calendar dates → `date`** (about 20) | `research_reports.report_date`, `valuation_runs.report_date`, `metal_transactions.date`, `fund_transactions.date`, `portfolio_cash_flows.date`, `morningstar_data.as_of_date`, `morningstar_stocks.as_of` / `close_date` / `latest_note_date`, `morningstar_forecasts.as_of` / `estimates_as_of`, `morningstar_screen.as_of`, `morningstar_research.date`, `screen_runs.universe_as_of`, `screen_results.latest_statement_date`, `holding_facts.price_date`, `closed_positions.first_bought_date`, `portfolio_holdings.bought_date`, `stock_picks.bought_date` / `sold_date` | All clean `YYYY-MM-DD` or null |
| **Timestamps → `timestamptz`** (about 30) | the 15 `datetime('now')` defaults (`created_at`, `updated_at`, `added_at`, `triggered_at`, `fetched_at`, `imported_at` …), `ai_calls.ts`, `valuation_runs.created_at`, `screen_runs.started_at` / `finished_at`, `screen_results.screened_at`, `*.captured_at`, `filing_*.fetched_at` / `extracted_at` / `reviewed_at` / `checked_at`, `news_fetch_state.*`, `holding_facts.synced_at`, `closed_positions.closed_at`, `price_market_times.market_time` | Two formats: SQLite's `YYYY-MM-DD HH:MM:SS` (UTC) and ISO `…T…Z`. Two oddities: `portfolio_holdings.updated_at` mixes both formats (1 row of 21), and `price_market_times.market_time` has 1 date-only value of 26 |

**Code changes the conversion needs:**

- **`src/lib/alerts.ts`:** `sqliteTimestamp()` and the 24-hour de-dupe cutoff (line 124) go. The cutoff becomes a `Date` (`gte(alertLog.triggeredAt, new Date(Date.now() - 86_400_000))`) or `now() - interval '24 hours'` in SQL. Delete the format helper.
- **`src/app/api/research/generate/route.ts:302`:** the same change for its de-dupe cutoff.
- **Every read of a timestamp column now gets a `Date`, not a string.** Each read site gets checked for code that slices, `localeCompare`s, regex-matches or JSON-serialises the value: job status, refresh queue, news fetch pointers, screen runs, filings review, Morningstar captures, Refresh Status and the "updated at" text in the UI.
  - Server components that pass these values to client components must serialise them, as ISO strings, explicitly.
  - Every write site stops building ISO strings and passes `new Date()`, or uses the `now()` default.
- **`date` columns** stay strings in code, because of `mode: "string"`. Watch only for comparisons with timestamps.
- **The copy script** parses both timestamp formats as UTC, and the one date-only `market_time` as midnight UTC. The dry run lists any value it can't parse.
- **Tests:** add cases for the alert de-dupe window and for a timestamp round trip.

**Effort for Q9:** about 2–3 days in the code (phase 2c) plus about half a day in the copy script and tests, so 2.5–4 days in all. Leaving dates as text would have been close to zero.

## 4. Code changes: sync to async

The work splits so that `main` and SQLite keep working throughout:

- **Phase 2a, on `main` (safe, no behaviour change):** Drizzle's SQLite query builders can be awaited, so every builder chain changes from `.all()`, `.get()`, `.run()` to `await …`, with `.get()` becoming `(await q.limit(1))[0]`. Every function that touches the database becomes `async`, and its callers `await` it.
  - SQLite tests keep passing, which proves the refactor.
  - Sync transactions and raw `$client` calls stay as they are in 2a, because better-sqlite3 transactions can't be async.
- **Phase 2b, on a `supabase-migration` branch:**
  - Swap the driver.
  - Change the 14 transactions to `await db.transaction(async tx => …)`.
  - Rewrite the raw `$client.prepare` / `exec` calls with Drizzle builders or `sql\`…\``.
  - Replace `lastInsertRowid` with `.returning({ id })` and `.changes` with the length of `returning`.
  - Delete the `PRAGMA` and `sqlite_master` probes and the ensure functions.
  - Replace `.immediate()` with `SELECT pg_advisory_xact_lock(<key>)` at the start of the transaction. This keeps report publishing serialised, now across Macs too.
- **Phase 2c, on the same branch:** the date and time conversion (section 3.1).

### 4.1 Files affected and size

Size is a rough guide: S is under 10 changed sites, M is 10–25, L is a rewrite.

| File | Size | What changes |
| --- | --- | --- |
| `src/db/index.ts` | M | postgres-js client; no pragmas; export recovery inside `getDb()` runs only on the worker Mac (section 5); start-up check that the database's migrations match this checkout's (section 9.3) |
| `src/db/report-archive.ts` | **L** | Raw SQL throughout, three `.immediate()` transactions, file writes. Rewritten with Drizzle and an advisory lock; file export only on the worker |
| `src/lib/news-intel.ts` | L | 25 sites, a transaction, fetch-pointer timestamps |
| `src/lib/morningstar-capture.ts` | L | 22 sites, run-time ALTERs, a transaction, capture timestamps |
| `src/lib/yahoo-finance.ts` | M | 21 sites (cache reads and writes, `fetched_at` freshness check) |
| `src/lib/filings/store.ts`, `filings/schema.ts`, `filings/facts.ts`, `filings/pipeline.ts`, `scripts/refresh-filings.ts` | M, S, S, M, S | `lastInsertRowid`, a transaction, ensure function, timestamps; PDF folder from `FILINGS_DIR` (section 5) |
| `src/lib/alerts.ts` | M | 17 sites, ALTERs, a transaction, the de-dupe cutoff (section 3.1) |
| `src/lib/screener/store.ts` | M | raw DDL, 14 sites, run timestamps |
| `src/lib/job-status.ts`, `src/lib/job-lock.ts` | M, S | files become the `job_runs` table and an advisory lock (sections 5, 6.2) |
| `src/lib/sharesight.ts` | S | token file becomes the encrypted `oauth_tokens` table (section 7) |
| `src/lib/portfolio-schema.ts` | S | delete (moves to migrations) |
| `src/lib/ai/call-log.ts` | S | raw DDL, `lastInsertRowid`, `ts` |
| `src/lib/portfolio-report-loader.ts`, `research-alerts.ts`, `refresh-queue.ts`, `valuation/publish-equity.ts`, `morningstar.ts`, `digest-loader.ts` | S–M | await calls; timestamps in `refresh-queue.ts` |
| `src/lib/watchlist.ts`, `report-history.ts`, `display-name.ts`, `portfolio-consensus.ts`, `valuation/store.ts`, `valuation/commodity.ts`, `valuation/assumptions.ts`, `screener/report-thresholds.ts`, `screener/entry-loader.ts`, `report-store.ts` | S | await calls; `valuation/store.ts` and `report-store.ts` read from the database (section 5) |
| `src/app/api/research/generate/route.ts` | M–L | Two transactions, 9 sites, the de-dupe cutoff. The Claude CLI still runs in the request, on whichever Mac you're using |
| `src/app/api/{portfolio,portfolio/[id],watchlist,watchlist/[id],valuation/assumptions,research/valuation,research/delete,metals/transactions,metals/transactions/maxwell-mirror,portfolio/fund-transactions,sharesight/sync,sharesight/cost-check,picks,picks/[id],filings/facts/[id],metals,metals/transactions/[id],ai/usage}/route.ts` | S each | await calls; three have transactions |
| `src/app/{page,research/page,screen/page,filings/page,refresh-status}` pages | S each | await; serialise `Date` values passed to client components |
| `scripts/*.ts` (12 files) | S–M | await; `validate-equity-publication.ts` and `validate-forecasts.ts` read `sqlite_master` and need rewriting |
| 16 test files (section 1.4) | M overall | Move from in-memory SQLite to **PGlite** (`@electric-sql/pglite` with `drizzle-orm/pglite`): real Postgres in the same process, with no server, so `npx vitest run` stays offline. Each test applies `drizzle/pg` migrations to a fresh PGlite |
| `package.json` | S | add `postgres` and `@electric-sql/pglite`; remove `better-sqlite3` after cutover. Installs need `--legacy-peer-deps` |

In total, about 64 source files and 16 test files. Most of the edits are mechanical; the real work is `report-archive.ts`, `news-intel.ts`, `morningstar-capture.ts`, the transactions in `research/generate`, and the date audit.

### 4.2 Performance to watch

SQLite answers in microseconds inside the same process. Postgres in Sydney answers in a few milliseconds per round trip from each Mac. Pages that run many small queries one after another, such as the dashboard and research list, need those queries batched with `Promise.all` or joins. Each page gets measured before and after against staging.

## 5. Files

Every Mac must see the same reports, job status and tokens.

| Files | Decision | Why |
| --- | --- | --- |
| **Report markdown and sidecars** (`web/reports/`) | **Postgres is the source of truth** (Q5). Every Mac reads `valuation_runs.markdown` and `sidecar_json`, which is already canonical for the 201 revisioned reports. The 184 older `research_reports` rows with no run get their markdown imported into a new `report_documents` table, keyed by `(ticker, report_date)`. `report-store.ts` and `valuation/store.ts` read from the database instead of the filesystem | 12 MB of text, half of it already in the database |
| Git copy of reports | **Kept as an export, written by the worker Mac only.** It works through `report_exports` and writes `web/reports/`, as today. Other Macs never write report files, so their checkouts don't drift. A report generated on another Mac lands in the database and is exported at the worker's next run | Keeps git history and diffs |
| **Filing PDFs** | **A Google Drive folder on the owner's personal Google account** (Q6), synced to every Mac by Google Drive for desktop. Details below | Every Mac can open the PDFs that a figure was read from |
| Job status JSONs | New table **`job_runs`** (job, Mac name, started, finished, status, error, counts). `job-status.ts` reads and writes it | The banner and Refresh Status page on every Mac show the worker's runs |
| Job lock (`refresh-jobs.lock`) | **`pg_try_advisory_lock`** in the database (section 6.2) | A file lock only works on one machine |
| `sharesight-tokens.json` | The encrypted **`oauth_tokens`** table (section 7) | Every Mac's Sync button and the worker's data job need the latest rotating token |
| `filings-sources.json` | Committed to the repo as configuration | It isn't secret; only the worker reads it |
| Logs | Stay on the worker Mac; job summaries go to `job_runs` | |

### 5.1 Filing PDFs in Google Drive

- **Folder:** `My Drive/stock-picker/filings/<CODE>/<date>-<slug>.pdf` on the **personal** Google account, the same account as the Supabase project. Not the work (Fable) account.
- **The path is a setting, because it differs on each Mac.** Google Drive for desktop mounts at `~/Library/CloudStorage/GoogleDrive-<account>/My Drive/`, and the account name is part of the path.
  - Each Mac sets `FILINGS_DIR` in `~/.config/stock-picker/config.json`.
  - `filing_documents.file_path` changes from `data/filings/…` (relative to `web/`) to a path relative to `FILINGS_DIR`. The copy script rewrites the 129 existing paths.
  - If `FILINGS_DIR` is missing or unreadable, the filings job stops with a clear error. The rest of the app doesn't need the folder.
- **Online-only files:** Drive for desktop "streams" files by default. A PDF shows in Finder but downloads only when opened. So:
  - **Worker Mac:** mark the `filings` folder *Available offline* (right-click → Offline access), so extraction never waits on, or times out during, a download.
  - **Other Macs:** leave it streaming. A PDF downloads when you open it to check a figure. The app never reads the PDFs, so it's never slowed by them.
- **Size:** 970 MB across 130 files today, growing by a few hundred MB a year. A free personal Google account has 15 GB, shared with Gmail and Photos. The owner should check free space before the move. The 153 MB file is well within Drive's limits.
- **Write conflicts:** only the worker Mac's filings job writes there.
  - New PDFs are written to a local temporary folder outside Drive, checked against their `sha256`, then moved into the Drive folder in one step. Drive never syncs a half-written file.
  - Other Macs only read. Nothing in the app writes or deletes in that folder.
  - If Drive ever creates a conflict copy such as `name (1).pdf`, the job ignores any file not recorded in `filing_documents`.
  - When the job reads a file, a mismatched `sha256` means it downloads the file again from `filing_documents.url`.
- **Moving the worker role** no longer needs a copy step: the new worker Mac only sets `FILINGS_DIR` and marks the folder *Available offline*.
- **One-off move:** the owner copies `web/data/filings/` into the Drive folder in Finder and waits for "Up to date". The copy script then rewrites the paths, and the read-back checks that every recorded file exists in `FILINGS_DIR` with the right `sha256`.

## 6. Where the app and the jobs run

### 6.1 App: on each Mac

- Each Mac has a checkout of the repo and runs the app on `127.0.0.1`.
- **A per-Mac launchd agent** (`com.stockpicker.app`) keeps `next start` running at login, so the app is always at http://127.0.0.1:3000. `npm run dev` still works for development.
- **Every Mac runs the same code version.** A Mac on old code against a newer schema could write bad data. So the app and the jobs check at start-up that the database's applied migrations match the checkout's `drizzle/pg` journal. If they don't, they refuse to start and say to `git pull` (section 9.3).
- **`/api/research/generate` stays as it is:** it runs the Claude CLI in the request on whichever Mac you're using, which needs the CLI signed in. Two Macs publishing the same ticker at once are kept apart by the advisory lock (section 4).
- **What a Mac-only app can't do:** no phone or tablet access, and a Mac must be on to use the app.

### 6.2 Jobs: on one worker Mac

**The worker is the Mac that runs the jobs today** (Q4). It runs every scheduled job:

| Job | Schedule | Notes |
| --- | --- | --- |
| `refresh` (research reports) | 01:30, 07:30, 13:30, 19:30 | Claude CLI |
| `data` (Sharesight, quotes, alerts) | 06:30, 18:30 | |
| `news` (fetch and classify) | 07:00 | Claude CLI, Ollama or OpenCode |
| `screen` (nightly universe screen) | 03:00 | |
| `filings` (download and extract) | 04:15 | Reads and writes `FILINGS_DIR`. Installing it still needs the owner's yes |
| New `backup` | nightly | `pg_dump` to `~/Backups/stock-picker/`, keeping 30 days. Free has no downloadable backups |

**Two safeguards, so two Macs never run the same job:**

1. **The jobs are installed on one Mac only.** `install-launchd.sh` refuses to run unless `STOCKPICKER_WORKER=1` is set in that Mac's config, and the PICKUP file records which Mac is the worker.
2. **A Postgres lock as backstop.** `job-lock.ts` swaps its lock file for `pg_try_advisory_lock(<key>)` on a session connection.
   - If another Mac, or a stray manual run, holds the lock, the job logs "already running on <Mac>" and exits 0.
   - The lock is freed automatically if the process or its connection dies, which replaces today's takeover of a crashed run's lock.
   - Today's "only one job at a time" rule becomes one global key shared by all jobs.

**Changing the worker Mac:**

1. Uninstall the jobs on the old Mac.
2. Set `STOCKPICKER_WORKER=1`, `FILINGS_DIR` and `DIRECT_URL` on the new Mac, and mark the Drive folder *Available offline*.
3. Run the installer there.

### 6.3 Not in this plan: Vercel (possible later addition, for phone access)

The owner decided: Macs only, no Vercel. This is recorded only so the option isn't lost.

**What Vercel is:** a hosting company made by the authors of Next.js. Every push to `main` builds the app and serves it at a public address that a phone can open, even while every Mac is off. Hobby is free for personal use.

**What adding it later would take** (about 2–3.5 days):

- **A login.** Google sign-in through Supabase Auth.
- **Queued AI work.** Vercel can't run the Claude CLI, so "generate report" would queue the job for the worker Mac.
- **Hosted secrets** in Vercel's settings, and the transaction pooler (port 6543).

Nothing in this plan blocks it.

## 7. Security

- **No login while the app runs only on the Macs** (Q7, confirmed by the owner). `proxy.ts` and `request-guard.ts` keep refusing any request whose Host isn't loopback, and keep same-origin and JSON-only for writes.
  - A login would only stop someone who is already using your Mac account. They could reach the database from that account anyway, since its credentials are in the keychain.
  - Google sign-in through Supabase Auth would cost about 1 day: a Google OAuth client in a personal Google Cloud project, redirect URLs for `127.0.0.1:3000`, `@supabase/ssr`, a session check in `proxy.ts`, and a `/login` page. It becomes worth doing only if Vercel is added.
- **The real exposure is the database.** It's on the internet at Supabase, and its connection string sits on each Mac. Anyone holding that string can read and change all the data. So:
  - **A least-privilege role.** The Macs use `stock_picker_app`, which can only work with the app's own tables. They never get the `postgres` password or the `service_role` key.
  - **Row Level Security on for every table, with no policies,** and the Data API (PostgREST) **turned off** for the `public` schema. The public `anon` key then reads nothing, and nothing in the app uses it.
  - **Supabase account security:** two-factor on the owner's personal Supabase account.
  - **Revoking a lost or sold Mac:** change the `stock_picker_app` password in Supabase, then update the keychain item on the remaining Macs. A short runbook goes in PICKUP.

### 7.1 Secrets: the macOS keychain (owner's Q8 decision)

- **Exception to the team rule, to record in `DECISIONS.md` and PICKUP §4:** "stock-picker is a personal project on the owner's personal accounts. Its secrets live in each Mac's login keychain, not Google Secret Manager. Secret Manager runs under the owner's work (Fable) Google account, and work and personal shouldn't mix."
- **Where:** each Mac's login keychain, one generic-password item per secret. The service is `stock-picker`, and the account is the variable's name:
  - `DATABASE_URL` on every Mac;
  - `DIRECT_URL` on the worker only;
  - `SHARESIGHT_CLIENT_ID` and `SHARESIGHT_CLIENT_SECRET`;
  - `FINNHUB_API_KEY`, `FIRECRAWL_API_KEY` and `OPENROUTER_API_KEY` (the exact names come from the code's `process.env` reads, listed during phase 6);
  - `TOKEN_ENCRYPTION_KEY`.
- **Reading at start-up:** a small loader, `web/scripts/with-secrets.sh`.
  - For each name in a fixed list, it runs `security find-generic-password -s stock-picker -a <NAME> -w`, exports the value, then `exec`s the command it wraps.
  - The `next start` agent, `npm run dev` (through a `dev:secrets` script) and every launchd job run through it.
  - Values go only into the process environment: never into a file, a log or the terminal.
  - A missing secret stops start-up with its name, not its value.
- **One-time setup for each new Mac** (owner, about 10 minutes; documented in PICKUP):
  1. Clone the repo and run `npm install --legacy-peer-deps` in `web/`.
  2. For each secret: `security add-generic-password -U -s stock-picker -a <NAME> -w`. With no value after `-w`, the command prompts for it, so the value never appears in the shell history. Paste each value from the Supabase dashboard or the provider's site.
  3. Write `~/.config/stock-picker/config.json` with `FILINGS_DIR`, plus `STOCKPICKER_WORKER=1` on the worker only.
  4. Run the app through the loader once. On first use, macOS asks whether `security` may read each item: choose **Always Allow**, so the launchd jobs don't stall later on a prompt nobody sees.
  5. Run `web/scripts/install-app-agent.sh` (the `next start` agent), and on the worker only `install-launchd.sh`.
- **Keychain caveats:**
  - The login keychain is unlocked while you're logged in, so the launchd jobs (LaunchAgents in your session) can read it.
  - If the keychain is set to lock on sleep or after a delay, a job that runs while it's locked fails and shows on Refresh Status. Keep the default, unlocked while logged in.
  - Rotation means updating the item on each Mac: re-run `add-generic-password -U`.
- **Retiring `web/.env.local`:** the owner moves each value into the keychain by hand. Claude never reads the file. Once the app runs from the keychain, the owner deletes it.

### 7.2 Sharesight tokens

**Decision: the encrypted `oauth_tokens` table in the database, not the keychain.**

- Sharesight rotates the refresh token on every refresh. The worker's data job refreshes it, and so does the Sync button on whichever Mac you're using (`/api/sharesight/sync`). If the token lived in the worker Mac's keychain, the other Macs' Sync button would stop working, and the copies would drift out of date after the first rotation.
- Tokens are encrypted in the app (AES-256-GCM) with `TOKEN_ENCRYPTION_KEY` from each Mac's keychain, so the database alone doesn't reveal them.
- Refreshes run under `SELECT … FOR UPDATE` on the row, so two Macs never refresh at once.
- RLS is on with no policies; only `stock_picker_app` can read the table.
- The owner reconnects Sharesight once after cutover. The old `sharesight-tokens.json` isn't migrated or opened. The data job is failing with `invalid_grant` anyway.

## 8. Moving the data

**Script:** `web/scripts/2027-XX-XX-migrate-sqlite-to-supabase.ts` (a dated one-off, following `/fable-dev-practices:data-script`).

1. **Dry run (default; changes nothing):**
   1. Copy `stock-picker.db` to a snapshot, so the live file is never opened for writing.
   2. Read every table in foreign-key order and convert each row:
      - 0/1 to booleans;
      - both timestamp formats to UTC `Date`s, and dates to `YYYY-MM-DD` (section 3.1);
      - every JSON text value parsed;
      - `real` values checked as finite;
      - filing paths rewritten relative to `FILINGS_DIR`.
   3. Print, per table: source rows, rows that would be inserted, rows skipped with the reason, every unparseable date, and 3 sample rows.
   4. Check that the target tables exist and are empty.
   5. Exit non-zero on any conversion error.
2. **`--apply` (run by the owner, against staging first, then production):**
   1. Insert in batches of 500, one transaction per table, parents before children.
   2. `valuation_runs` goes in by `created_at`, so that `parent_id` resolves.
   3. Then `setval` every identity sequence to `max(id)`.
   4. Refuse to run if a target table isn't empty, unless `--truncate-first` is given.
3. **Read-back (`--verify`, read-only, straight after `--apply`):**
   - Row count per table, source against target. Every count must match, except the skipped cache tables.
   - Checksums:
     - `sum(id)` per table;
     - `sum(ounces)` per `(account, metal)` in `metal_transactions`;
     - `sum(units)` per `(ticker, account)` in `fund_transactions`;
     - `sum(shares)` and `sum(avg_cost*shares)` in `portfolio_holdings`;
     - `filing_facts` by status: **914 / 523 / 51**;
     - md5 of `markdown || sidecar_json` per `valuation_runs.id`;
     - `research_reports` with and without a run: **144 / 184**.
   - Dates: min and max of every converted column, source against target, so a timezone shift would show up.
   - Every `filing_documents` row's file exists in `FILINGS_DIR` with a matching `sha256`.
   - 20 random rows per table compared field by field.
   - App-level checks against staging, on two Macs:
     - `/portfolio` totals match the SQLite app to the cent;
     - `/research` lists 328 reports;
     - `/filings` shows 914 to review;
     - the latest CBA report renders the same.

**Cache tables:**

| Table | Treatment |
| --- | --- |
| `price_cache`, `price_market_times` | **Not copied** (Q10). Refilled by the first data job |
| `report_exports` | Not copied (empty; it's a queue) |
| `sqlite_sequence`, `valuation_migrations` | Not copied |
| `news_fetch_state` | Copied, so news isn't refetched from the beginning |
| `screen_results`, `screen_runs`, `ai_calls`, `valuation_builds` | Copied |
| Everything else | Copied |

The copy runs at cutover (section 9), after the launchd jobs are stopped, so that SQLite doesn't change during it.

## 9. Order of work, effort, risks and rollback

### 9.1 Phases

Effort is Claude-assisted working time, with the owner's reviews on top.

| # | Phase | Where | Effort | Done when |
| --- | --- | --- | --- | --- |
| 0 | Owner: confirm `qjqtadidwiobyfllzefm` is in Sydney; create `stock-picker-staging`; create the `stock_picker_app` password; check Google Drive free space; record the decisions and the keychain exception in DECISIONS.md | owner | 1–2 h | Decisions recorded |
| 1 | Postgres schema plus first migration: tables, `timestamptz`/`date` types, RLS, app-role grants. Applied to staging | branch | 1–1.5 days | `drizzle-kit migrate` clean on staging; table list matches section 1.2 |
| 2a | Async refactor on SQLite | `main`, PR | 1–1.5 days | `vitest` and `tsc` pass; app checked page by page on SQLite |
| 2b | Driver swap, transactions, raw SQL, ensure functions removed, advisory lock on publish, migration-version check at start-up | branch | 2–2.5 days | `tsc` clean against the pg schema |
| 2c | Date and time conversion: alert and generate cutoffs, every timestamp read and write site, serialising to client components | branch | 2–3 days | `tsc` clean; no string handling of timestamp columns left (grep) |
| 3 | Tests on PGlite, plus the new date tests | branch | 1–1.5 days | `npx vitest run`: same pass count as on SQLite (500 passed, 1 skipped, or the latest count) plus the new tests |
| 4 | Copy script, with date parsing and path rewriting: dry run, then `--apply` and `--verify` against **staging** | branch; owner runs `--apply` | 1–1.5 days | All read-back checks pass on staging |
| 5 | Shared state into the database (`report_documents`, `job_runs`, encrypted `oauth_tokens`); worker-only report export; `FILINGS_DIR` and the Drive move | branch; owner copies the PDFs to Drive | 1–1.5 days | Report pages render from the database; Refresh Status reads `job_runs`; filings job reads from Drive |
| 6 | Per-Mac setup: `with-secrets.sh`, keychain setup runbook, `com.stockpicker.app` agent; tested on a second Mac against staging | branch; owner on each Mac | 0.5 day | Both Macs show the same staging data; no secrets file on disk |
| 7 | Jobs on the worker: advisory-lock `job-lock.ts`, worker guard in `install-launchd.sh`, nightly `pg_dump` | branch | 0.5 day | Each job runs once against staging and shows in `job_runs`; a second run from the other Mac exits with "already running" |
| 8 | **Cutover** (below), then a week of watching | owner and Claude | 0.5 day, plus about 7 days of checks | Production on Supabase; jobs green for 7 days |

**Total:** about 10.5–14.5 working days, plus the watch week.

- Converting dates now (Q9) accounts for about 2.5–4 of those days.
- Google sign-in, if the owner chooses it over no login, would add about 1 day.

**Cutover steps:**

1. Tag `main` as `pre-supabase`.
2. On the worker Mac, run `install-launchd.sh --uninstall`.
3. Take the final SQLite snapshot.
4. Production: run `drizzle-kit migrate`, then the copy dry run, `--apply` (owner) and `--verify`.
5. Merge the branch (owner).
6. `git pull` on every Mac and run the keychain setup.
7. Reinstall the jobs on the worker Mac only.
8. Owner reconnects Sharesight in the app.
9. Make the SQLite file read-only (`chmod 444`) and keep it for 30 days.

### 9.2 Interaction with the open data work (Q12)

- **Filings review (914 `auto`):** carry on in SQLite before cutover. The copy brings the statuses over.
- **dcf-v7 and bank-ri-v2 regeneration:** run it after cutover, never between phase 4 and the end of cutover, because it rewrites every report. Running it after cutover also exercises the worker.

### 9.3 Risks

| Risk | Mitigation |
| --- | --- |
| Precision loss from Postgres `real` | Map to `doublePrecision`; read-back sums to the cent |
| Timestamp conversion shifts times or breaks string handling | Both source formats parsed as UTC; min and max compared per column; grep for string handling of timestamp columns; tests for the alert de-dupe window |
| Report publish race (lost `.immediate()` lock), now possible from two Macs | `pg_advisory_xact_lock` per publish; a concurrency test on PGlite |
| A Mac on old code writes against a newer schema | Start-up migration check refuses to run and says to `git pull` |
| Two Macs run the same job | Jobs installed on the worker only, plus `pg_try_advisory_lock` |
| Two Macs refresh the Sharesight token at once | `SELECT … FOR UPDATE` on the `oauth_tokens` row |
| A filings run waits on online-only Drive files | Folder marked *Available offline* on the worker; `sha256` check, and a fresh download from the URL on mismatch |
| Drive syncs a half-written PDF, or makes a conflict copy | Write to local temp, then move in one step; only the worker writes; unrecorded files ignored |
| Pages slower from round trips | Measure on staging; batch queries; Sydney region |
| Free project pauses or has no backups | The worker's daily jobs keep it active; nightly `pg_dump`; upgrade to Pro if it pauses even once |
| Connection string leaks from a Mac | Least-privilege role, keychain not files, RLS on, Data API off; rotate the role password if a Mac is lost |
| Keychain locked when a job runs, or a hidden permission prompt | "Always Allow" at setup; keychain left unlocked while logged in; failures show on Refresh Status |
| No internet means no app (SQLite worked offline) | Accepted. The nightly `pg_dump` can be restored to a local Postgres in an emergency |

### 9.4 Rollback

- **Before cutover:** nothing to roll back. `main` and SQLite are untouched apart from the phase-2a refactor, which is tested on SQLite.
- **After cutover, within 30 days** (Q11):
  1. Check out `pre-supabase` on the worker Mac.
  2. `chmod 644` the SQLite file.
  3. Copy the PDFs back from Drive to `web/data/filings/`.
  4. Reinstall the launchd jobs.

  Anything written to Supabase after cutover would be lost; there's no reverse copy. Quotes, news and reports can be regenerated. Manual edits (portfolio, watchlist, picks, filing reviews) would need re-entry.

## 10. Owner's decisions (2026-12-28)

| # | Question | Decision |
| --- | --- | --- |
| Q1 | Supabase tier | **Free.** Project `qjqtadidwiobyfllzefm` (personal account) |
| Q2 | Where the app runs | **On the owner's Macs, no Vercel.** Vercel is only a possible later addition for phone access (section 6.3) |
| Q3 | Where the AI jobs run | **On the Mac** (the worker) |
| Q4 | Which Mac is the worker | **The Mac that runs the jobs today, for every job including those without AI** (confirmed; no GitHub Actions) |
| Q5 | Report markdown | **Postgres as the source of truth; git copy written by the worker only** (default) |
| Q6 | Filing PDFs | **A Google Drive folder on the personal account**, synced by Google Drive for desktop; only the worker writes (section 5.1) |
| Q7 | Login | **None** while the app runs only on the Macs (section 7; confirmed) |
| Q8 | Secrets | **The macOS login keychain on each Mac**, recorded as an exception to the Secret Manager rule. Sharesight tokens go in the encrypted database table (section 7) |
| Q9 | Date columns | **Convert to `timestamptz` and `date` now** (section 3.1) |
| Q10 | Cache tables | **Don't copy `price_cache` or `price_market_times`** (default) |
| Q11 | Rollback | **Keep SQLite read-only for 30 days; no reverse copy** (default) |
| Q12 | Timing against the open data work | **Filings review in SQLite now; dcf-v7 regeneration after cutover** (default) |
| Q13 | Staging | **A second free project for staging; `qjqtadidwiobyfllzefm` stays production** (default) |
| Q14 | App always running on each Mac | **Yes, a per-Mac launchd agent** (confirmed) |

**Still open:** none. The owner confirmed Q4, Q7 and Q14 on 2026-12-28.

## 11. Not covered here

- Converting JSON text to `jsonb` (a follow-up after cutover).
- Hosting on Vercel for phone access (section 6.3).
- Free data feeds and the Sharesight client-credentials fix (handover §4 step 8).
