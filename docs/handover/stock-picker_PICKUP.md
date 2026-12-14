# stock-picker — pickup instructions

> Standing instructions for whoever picks up **stock-picker**. Read this first, then
> `docs/handover/stock-picker_HANDOVER.md` (the current state from the last developer).
> This file changes only when *how we work here* changes; the handover changes every shift.
> Last reviewed: 2026-12-14.

## 1. What this repo is

A personal ASX value-investing tool: a Next.js app in `web/` for research reports, valuations, screener, watchlist and portfolio, plus scheduled data jobs. See `CLAUDE.md` (investment philosophy, report format) and `web/scripts/README.md` (jobs).

## 2. Read order

1. This file.
2. `docs/handover/stock-picker_HANDOVER.md`: live state, in-progress work, next steps, scripts still to run.
3. The latest reviews in `web/docs/`, only the ones the handover names (e.g. `cost-of-equity-review-2026-12-12.md`, `filings-review-2026-12-12.md`). There is no `docs/current-state.md` or backlog: the handover is the current state.

## 3. Start-of-shift checks (in order)

1. `git -C /Users/christophermccallum/Personal-Vibe-Coding/Github/stock-picker fetch --prune && git -C /Users/christophermccallum/Personal-Vibe-Coding/Github/stock-picker status`. Sandbox off for the fetch. Pass: `main` is clean and level with `origin/main`.
2. `cd web && npx vitest run`, in the main checkout. Pass: all test files pass (500 passed, 1 skipped at 2026-12-12).
3. `cd web && npx tsc --noEmit --incremental false`. Pass: no output.
4. `launchctl list | grep stockpicker`, sandbox off. Pass: the jobs in section 7 are listed with last exit `0`. Each job's last result is also on the app's Refresh Status page. If `com.stockpicker.data` shows `1`, read `tail -30 web/scripts/refresh-data.log`: "Sharesight … invalid_grant" means the owner must reconnect Sharesight in the app (quotes still refresh).
5. `cd web && sqlite3 data/stock-picker.db "select status, count(*) from filing_facts group by status"`. Shows how many extracted filing figures still need review (`auto`).

## 4. Environment and access

- **Secrets:** `web/.env.local`. Never read, print or commit any `.env*` file.
- **Database:** `web/data/stock-picker.db` (SQLite, git-ignored). Downloaded report PDFs are in `web/data/filings/<CODE>/`, also git-ignored.
- **Dev server:** `cd web && npm run dev` (http://localhost:3000). In Claude, start it with `preview_start`, not Bash.
- **npm:** installs need `npm install --legacy-peer-deps`. The `@visx` packages expect React ≤18 and the app runs React 19.
- **Sandbox:**
  - Git writes, `npm install`, network jobs (`refresh-filings.ts`, Yahoo) and writes under `web/data` and `web/scripts` need the sandbox off.
  - Heredocs inside `$(...)` are blocked. Use script files in the scratchpad.
- **Browser pane sign-ins:** the owner signs in to Morningstar Investor (premium.morningstar.com.au) and CommSec themselves. Never type passwords.
  - CommSec is a trading account: read-only, never place trades.
  - Morningstar capture runbook: `web/docs/morningstar-capture.md`.
- **Next.js 16:** read `web/node_modules/next/dist/docs/` before writing Next code (`web/AGENTS.md`).

## 5. How we work here

- **The owner approves in chat:** commits, pushes, merges, installing launchd jobs, and anything paid or signed-in. Ask before each one.
- **Never:**
  - run direct live OpenCode or Ollama test calls;
  - send notifications outside the app (no email, Slack or macOS notifications; in-app only);
  - install launchd jobs from a worktree.
- **Sessions:** one coordinator per repo. Sub-sessions each work in their own worktree under `.claude/worktrees/`. The coordinator reviews and merges, with the owner's yes.
- **Model versions:** change a version whenever its formula, inputs or eligibility policy changes.
  - DCF: `MODEL_VERSION` in `web/src/lib/valuation/model-template.ts` (now `dcf-v7`).
  - Sector models: `web/src/lib/valuation/sector-versions.ts` (now `bank-ri-v2`).
  - Keep older versions recognised in `report-sensitivity.ts`.
- **Filing figures:** extracted figures start as `auto`. Only `confirmed` figures reach valuations. Review them on `/filings`, or delegate a strict check against the saved PDFs.
- **Data-source terms:** Morningstar and CommSec are paid sites whose terms likely restrict automated collection. Use them lightly, for personal use, on request.

## 6. Cross-repo work (workstreams)

- **This repo's workstreams and roles:** `fable-workstreams/REGISTRY.md` (none recorded for stock-picker as of 2026-12-14).
- **What this repo owns and never owns:** its row in `fable-workstreams/BOUNDARIES.md`, if one is added.
- **History:** none.

**Other dependencies:** none. This is a personal tool, not part of the Fable repos' programmes.

## 7. Standing scheduled tasks / watchers

launchd jobs. Each plist is in `web/scripts/`, and they're installed by `web/scripts/install-launchd.sh`, run from the main checkout. The Mac must be awake. A job's failures show on Refresh Status and the app banner.

| Job | Cadence (local time) | Runs |
| --- | --- | --- |
| `com.stockpicker.refresh` | 01:30, 07:30, 13:30, 19:30 | `scripts/refresh-due.ts` |
| `com.stockpicker.data` | 06:30, 18:30 | `scripts/refresh-data.ts` |
| `com.stockpicker.news` | 07:00 | `scripts/refresh-news.ts` |
| `com.stockpicker.screen` | 03:00 | `scripts/screen-universe.ts` |
| `com.stockpicker.filings` | 04:15 | `scripts/refresh-filings.ts`. In the repo, but **not installed** as of 2026-12-12 (see the handover). |

No Claude scheduled tasks are recorded for this repo.

## 8. Invariants

- Only `confirmed` filing figures reach valuations. Check: `sqlite3 web/data/stock-picker.db "select status,count(*) from filing_facts group by status"` and the `/filings` page.
- Every published report's sidecar names the model version that produced it (`MODEL_VERSION` in `web/src/lib/valuation/model-template.ts`, sector versions in `sector-versions.ts`), and older versions stay recognised in `report-sensitivity.ts`.
- Nothing trades: CommSec is read-only, and notifications stay in-app.
- No secrets in Git: `web/.env.local` and `web/data/` are git-ignored.

## 9. How to verify

- Tests: `cd web && npx vitest run` (main checkout or worktree). Pass: all files pass (48 files, 500 passed, 1 skipped at 2026-12-13).
- Types: `cd web && npx tsc --noEmit --incremental false`. Pass: no output apart from sandbox certificate noise.
- App: `preview_start` the dev server (`cd web && npm run dev`, http://localhost:3000) and open the changed page.
- Scheduled jobs: section 3 check 4, plus the app's Refresh Status page.
