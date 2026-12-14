# stock-picker — handover, 2026-12-14

> Status: **ACTIVE**. This file covers **stock-picker only** and is overwritten every shift.
> Read `docs/handover/stock-picker_PICKUP.md` first (how to work here), then this.
> The previous version is `docs/handover/archive/stock-picker_HANDOVER_2026-12-12.md`; its open items are
> carried forward below or closed with a reason.
> This file is the current state (`docs/current-state.md` is retired; this repo has no backlog file).
> Written by Claude (coordinator `local_677e7bb1-c22b-4fc0-b9ad-481349ac2e52`) on 2026-12-14 13:25 AEST.

## 1. Live now

| What | State |
| --- | --- |
| `main` | Head `d7f8981` (merge of PR #3, the 2026-12-12 handover). No code changed this shift. This handover's PR follows. |
| Open PRs | none apart from this handover's |
| Deployed | Nothing deployed: a local app on the owner's Mac. |
| Scheduled tasks / watchers | launchd `com.stockpicker.{refresh,news,screen}` last exit 0. **`com.stockpicker.data` last exit 1**: Sharesight token refresh fails with `invalid_grant` (log `web/scripts/refresh-data.log`, 2026-12-12 and 2026-12-13 20:30Z runs); quotes, metals and alerts still refresh. `com.stockpicker.filings` still not installed. |
| Local processes | none |

### Running elsewhere at handover

none. There is no CI and nothing was started this shift.

### Session tree at handover

```
Coordinator stock-picker 2026-12-13   local_677e7bb1-c22b-4fc0-b9ad-481349ac2e52   board shown, no rows approved, no sub-sessions started → archived after handover
```

Started by the `/pickup all` fan-out session `local_01cd1c1c-1d4d-4f62-920d-0c6b907558e7` (not in this repo).
The 2026-12-12 tree: `get_session local_1abbe75d-d7c3-49fa-8f7e-aeaf09d78f7b → "not found"`,
`get_session local_6f1c8dde-e0cd-49cf-a0bb-795c1d24e55d → "not found"` (2026-12-13). Their code is all on `main`.

Machine: the owner's Mac (`/Users/christophermccallum/Personal-Vibe-Coding/Github/stock-picker`).

## 2. Done this cycle (evidence for every line)

- Pickup start-of-shift checks, 2026-12-13: `main` level with `origin/main` and clean; `npx vitest run` 48 files, 500 passed, 1 skipped; `tsc --noEmit` clean; `filing_facts` auto 914 / confirmed 523 / rejected 51 (same on 2026-12-14).
- Found the data-job failure (Sharesight `invalid_grant`), which the previous handover didn't record. Added a note to PICKUP section 3 check 4.
- PICKUP brought to the current layout: section 6 is now the workstreams pointer, sections 8 (Invariants) and 9 (How to verify) added.
- No feature work: the owner did not pick board rows before handover.

Boundary: any code this shift that another repo owns? no

## 3. In progress (not merged)

none. No WIP branches. The fable-dev-practices v0.1.2 conventions block for `CLAUDE.md` was drafted but **not written** (no branch, no PR): see section 4 step 9.

## 4. Next steps, in order

All carried forward from the 2026-12-12 handover (full text in the archive copy) unless marked new.

1. **Check the unreviewed filing figures** (914 `auto`, including the 10 left open and APA #77/#78). Check each against its saved PDF as in `web/docs/filings-review-2026-12-12.md`: quote on the cited page; value matches (scale, sign, currency, period, definition); set status via `setFactStatus`. Write `web/docs/filings-review-<date>.md`. The DB is git-ignored in the main checkout (`web/data/stock-picker.db`), so a worktree session must point at that file. Done when no `auto` figure remains without a recorded reason. Files: `web/src/lib/filings/`, `web/data/filings/`. **Ready to start: yes.**
2. **Regenerate valuations and reports under dcf-v7 and bank-ri-v2** (section 5 #2). Done when every equity sidecar shows the new versions and `/morningstar` shows the new gaps. Needs the owner's yes (rewrites every report); run after step 1. Files: `web/reports/`, `web/scripts/refresh-report.ts`. **Ready to start: yes** (after step 1).
3. **Review base owner-earnings for stocks 38–58% below Morningstar** (A2M, CKF, ORA, EDV, EBO, SPK, RDX): compare `baseOwnerEarnings`/`baseBasis` with confirmed filing figures, find the driver (low base, 4% default growth, margin fade). Done when there's a per-stock finding and a proposed model change for the owner's yes. Area: `web/src/lib/valuation/inputs.ts`. **Ready to start: yes** (better after step 2).
4. **Fix the extractor mistakes** listed in `web/docs/filings-review-2026-12-12.md` (underlying vs statutory, capex basis, sales vs revenue, continuing-ops/attribution, bracket signs, restatements) in `web/src/lib/filings/extract.ts` and `facts.ts`, with a test per pattern; test re-extraction on a copy of the DB. **Ready to start: yes.**
5. **Fetch the leftover reports** (Telstra 12, Transurban 10, Orora 2+, SkyCity 1): section 5 #3 until the log shows no "more new document(s) left". **Ready to start: yes.**
6. **Add reports for Collins Foods, EBOS, Inghams, BHP, Santos** via `--add-file` (owner-saved PDFs) or `--add-url`. James Hardie waits for two post-Azek years (FY27 ends 31 March 2027). Needs the owner's yes per browser download. **Ready to start: yes.**
7. **Install the filings launchd job**: `web/scripts/install-launchd.sh --dry-run`, then the real run, from the main checkout. Done when `launchctl list | grep stockpicker.filings` shows it. Needs the owner's yes. **Ready to start: yes.**
8. **Free data feeds** (ASIC short interest, RBA yields, IOZ holdings, FRED commodities) plus the Sharesight client-credentials fix. **Ready to start: no** (scope not agreed).
9. **New: adopt fable-dev-practices v0.1.2 conventions block in `CLAUDE.md`.** Requested by the claude-plugins coordinator (`local_e77d9582-11fc-42af-b441-36c44e8ff1f9`, owner's "Yes, send to all", 2026-12-14). Run `/fable-dev-practices:adopt-conventions`: it inserts the block before "## Web App". The PICKUP TODO line is no longer needed once this handover merges (PICKUP now has §8). Conflicts to list, not edit: secrets live in `web/.env.local` (not Secret Manager); PICKUP §5 has the owner approve every commit/push/merge (stricter, kept); `main` has no required checks. Needs the owner's yes on the diff. Stops at a PR; then reply to the claude-plugins coordinator with the PR URL. **Ready to start: yes.**
10. **New: reconnect Sharesight** so `com.stockpicker.data` exits 0 (owner only; see section 7).

## 5. Scripts and commands still to run

| # | Command (exact) | Where / how | Needs yes? | Expected result | Why it's not done yet |
| --- | --- | --- | --- | --- | --- |
| 1 | `TICKERS=<comma list or omit> EQUITIES_ONLY=1 node --import tsx <scratch>/refresh-all.ts` (a loop over `generate()` from `scripts/refresh-report.ts`), or regenerate each report from the app | `web/`, sandbox off | **yes** | One `OK <ticker>` per report; sidecars on dcf-v7 / bank-ri-v2 | Waiting on step 1 and the owner's yes |
| 2 | `node --import tsx scripts/refresh-filings.ts --ticker TLS --ticker TCL --ticker SKC --ticker ORA` | `web/`, sandbox off | no | Up to 4 new documents per company per run | Board rows not picked this shift |
| 3 | `bash web/scripts/install-launchd.sh --dry-run`, then without `--dry-run` | main checkout, sandbox off | **yes** | `com.stockpicker.filings` listed | Owner's yes not given |

## 6. Owed checks

- After step 2: `/morningstar` and the CBA page show CBA ≈ A$65 with the beta-cap note; James Hardie withheld with the share-issuance reason.
- After step 1: `filing_facts` `auto` is 0, or each remaining one has a reason in the review doc.
- APA profit figures #77, #78: check against APA's statutory accounts (Yahoo ~27–30m lower, unexplained).
- After Sharesight is reconnected: the next `com.stockpicker.data` run (06:30 / 18:30) exits 0 and the log has no `invalid_grant`.

## 7. Waiting on decisions / others

- **Owner:**
  - Which pickup-board rows to run (shown 2026-12-13, not answered before handover).
  - Reconnect Sharesight in the app (data job failing since at least 2026-12-12 20:30Z).
  - Approve the conventions block diff (step 9).
  - Approve regenerating all reports (step 2) and installing the filings job (step 7).
  - Scope for the free data feeds (step 8).
  - EODHD trial (~US$60/month); CommSec sign-in in the browser pane; sector 50% sensitivity limit and concession dates; franking stated only in words → treat as 100% (recommended yes); save Collins Foods/EBOS/Inghams PDFs by hand (recommended yes, latest two).
- **Others:** the claude-plugins coordinator is waiting for the conventions PR URL (step 9).

## 8. Known, not actioned

- Our fair values are 38–58% below Morningstar's for several stocks (step 3).
- SPK/EBO fair-value currency (A$ vs NZ$) unverified on the Morningstar card.
- `publish-equity.ts:56` ESLint warning (unused `date`), pre-existing.
- 2 remote branches already merged into `main` (repo-status), safe to delete; not deleted this shift.
- The old merged worktrees the 2026-12-12 handover mentioned are gone: `git worktree list` showed only the main checkout on 2026-12-13.

## 9. Cross-repo: board inbox snapshot and dependencies

none. stock-picker is in no workstream (PICKUP section 6) and has no dependencies on other repos.

## 10. Changes to how we work

- PICKUP section 3 check 4: what a `com.stockpicker.data` exit 1 means (Sharesight). Written.
- PICKUP section 6 replaced with the workstreams pointer; sections 8 and 9 added. Written.
