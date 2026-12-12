# stock-picker — handover, 2026-12-12

> Status: **ACTIVE**. This file covers **stock-picker only** and is overwritten every shift.
> Read `docs/handover/stock-picker_PICKUP.md` first (how to work here), then this.
> This is the first handover in this format: there is no previous version to carry forward.
> There is no `docs/current-state.md` or backlog: this file is the current state. Written by Claude
> (handover helper session `local_6f1c8dde-e0cd-49cf-a0bb-795c1d24e55d`) on 2026-12-12.

## 1. Live now

| What | State |
| --- | --- |
| `main` | Head `89604ba` (refresh-filings `--add-url`). This handover's PR follows. |
| Open PRs | none |
| Deployed | Nothing is deployed: a local app on the owner's Mac (`cd web && npm run dev`). |
| Scheduled tasks / watchers | launchd jobs `com.stockpicker.{refresh,data,news,screen}` are installed (`~/Library/LaunchAgents`). `com.stockpicker.filings` is in the repo but **not installed**. Cadences are in PICKUP section 7. |
| Local processes | none. The Newmont and Woodside `--add-url` downloads finished: 2 documents each are registered (checked in `filing_documents` at handover). |

### Running elsewhere at handover

none. There is no CI, and no remote jobs were started.

### Session tree at handover

The handover was run from a helper session (`local_6f1c8dde-e0cd-49cf-a0bb-795c1d24e55d`, "Run /dev-handover:handover for stock-picker"), started by the coordinator below.

```
Coordinator "Spot Picker GitHub sync"           local_1abbe75d-d7c3-49fa-8f7e-aeaf09d78f7b   wip: code all on main (89604ba, clean); open data work is next steps 1–2 → stays open; resume there or start fresh from this file
├── Verify all extracted filing figures         local_09622274-4697-4f9d-8f44-66688a4fc171   done (no branch; DB statuses + web/docs/filings-review-2026-12-12.md, c65b62b) → archived
├── Company report PDF pipeline                 local_93a007fc-3272-46dd-9773-a9ba17353d4b   done, merged 296880a → archived
├── Sector models: banks, REITs, infra, miners  local_59829690-8fc0-41b5-8400-9e4ec321857b   not reached (usage limit); branch merged 203c789 → archived
├── Weekly digest page and small UI fixes       local_d694bd68-b046-4201-9ce8-30d2ac7fb923   not reached (usage limit); branch merged 79820e8 → archived
├── Portfolio accuracy and reporting            local_b9c759cb-f83c-496e-93cf-e715404f0130   not reached (usage limit); branch merged d8099b7 → archived
├── Schedule, safety and app hardening          local_6eb7ce68-c2d3-4119-bb30-de920e290cbb   not reached (usage limit); branch merged 62089dd → archived
├── Valuation model corrections                 local_432687d4-ad4a-4819-a71f-6e8e0cbd17f3   not reached (usage limit); branch merged 0c5bba1 → archived
├── Alerts and in-app notifications             local_dccb6b52-1d70-4f27-9331-bf9c5acba039   not reached (usage limit); branch merged 33f5d78 → archived
└── Screener and entry-price view               local_dabe08c2-030a-4533-b620-d9201c9081c9   not reached (usage limit); branch merged 483c0ad → archived
```

The "not reached" sessions hit the 5-hour usage limit and couldn't reply. Their branches were all merged before this shift, so nothing is lost.

Machine: the owner's Mac (`/Users/christophermccallum/Personal-Vibe-Coding/Github/stock-picker`).

## 2. Done this cycle (evidence for every line)

All of this is on `origin/main`. The test suite passed at `89604ba`: `cd web && npx vitest run` gave 48 files, 500 passed, 1 skipped, on 2026-12-12. Nothing is deployed (local app).

- **Equity models:**
  - Model corrections: `1d4bc18` (dcf-v6, incentive-v3).
  - Sector models for banks, insurers, REITs and infrastructure: `c544e09`.
  - The valuation card shows sector-model details: `89a57c7`.
- **App features:**
  - Alerts and in-app inbox: `9232678`.
  - ASX screener and distance-to-entry pages: `0721be7`.
  - Portfolio accuracy: `e0779f8`, `03df972`.
  - Schedule hardening and stale-data banner: `96498c9`.
  - Weekly digest at `/digest`: `b89932b`.
- **Reports:** regenerated on dcf-v6 and incentive-v3: `6c5b537`.
- **Morningstar Investor capture, `/morningstar` overview and research-page card:** `579267e`.
  - Captured for 21 tickers, plus the full 199-stock screen and 82 research notes. That data is in the local DB.
  - Runbook: `web/docs/morningstar-capture.md`.
- **Company-reports pipeline:** `73851bd`, merged in `296880a`. Investor-centre discovery, PDF extraction with quoted sources, and the `/filings` review page.
  - Investor-page addresses fixed for 9 companies, plus a `pdfLinkPattern` source option: `64439b0`.
  - `--add-url` option to download one known PDF address: `89604ba`. Used for Newmont and Woodside: 2 documents each registered (local DB).
  - Filings are now held for 20 companies.
- **Filing figure review:** `web/docs/filings-review-2026-12-12.md` (`c65b62b`). 523 confirmed, 51 rejected, 10 left open.
- **Cost of equity vs Morningstar:** `web/docs/cost-of-equity-review-2026-12-12.md`.
  - Owner decision: keep CAPM, and cap a bank's beta at 1.0 (`bank-ri-v2`, `e6376e9`). CBA's rate falls from 11.7% to 10.3%, and its replayed fair value rises from A$55.34 to A$65.63.
- **dcf-v7:** cash-flow years from before a share issuance of more than 20% are set aside, and the model abstains if fewer than two remain (`0fc13b0`). Effect on replayed runs:
  - James Hardie now abstains.
  - Orora and Redox each lose one early year.
  - AMC, NEM and SKC were already without a value.

## 3. In progress (not merged)

none. No WIP branches. The work still open is data work in the local DB, listed in sections 4 and 5.

## 4. Next steps, in order

1. **Check the unreviewed filing figures.** 914 figures in `filing_facts` have status `auto` (checked at handover): the new ones from today's refresh passes and the Newmont/Woodside `--add-url` downloads, plus the 10 the first review left open.
   - Check each one against its saved PDF, the same way as `web/docs/filings-review-2026-12-12.md`:
     - the quote is on the cited page;
     - the value matches the quote, including scale, sign, currency, period and definition;
     - set the status through `setFactStatus` (the store function the PATCH route uses).
   - Write the results to `web/docs/filings-review-<date>.md`.
   - Done when: no `auto` figures remain without a recorded reason. Needs: nothing.
   - Ready to start: **yes**.
   - Files/area: `web/src/lib/filings/`, `web/data/filings/`.
2. **Regenerate valuations and reports under dcf-v7 and bank-ri-v2.** The published reports still show the old numbers: for example, CBA is A$55.34 on bank-ri-v1, and James Hardie still shows a value.
   - Run section 5 #2.
   - Done when: every equity report's sidecar shows `dcf-v7` or a sector `-v2`/`-v1` version as appropriate, and `/morningstar` shows the new gaps.
   - Needs: the owner's yes (it rewrites every report). Best run after step 1, so confirmed figures are used.
   - Ready to start: **yes** (step 1 first is recommended).
   - Files/area: `web/reports/`, `web/scripts/refresh-report.ts`.
3. **Review the base owner-earnings for stocks still far below Morningstar.** At a similar discount rate we're still 38–58% lower for a2 Milk, Collins Foods, Orora, Endeavour, EBOS, Spark and Redox.
   - Compare each base cash flow (`baseOwnerEarnings`/`baseBasis` in the sidecar) with the confirmed filing figures, and find the driver (low base, 4% default growth, or margin fade).
   - Done when: there is a per-stock finding, and a proposed model change for the owner's yes.
   - Needs: the owner's yes for any model change.
   - Ready to start: **yes** (better after step 2).
   - Area: `web/src/lib/valuation/inputs.ts`, `web/docs/cost-of-equity-review-2026-12-12.md`.
4. **Fix the extractor mistakes found in the review.**
   - `web/docs/filings-review-2026-12-12.md` lists eight patterns:
     - underlying or deck figures stored as statutory ones;
     - capex that is PP&E-only or accrual-based instead of cash;
     - sales or total income stored as revenue;
     - profit from continuing operations only, or before attribution;
     - bracketed negatives stored with the wrong sign;
     - restated figures.
   - Tighten the prompts and checks in `web/src/lib/filings/extract.ts` and `facts.ts`.
   - Done when: the tests cover each pattern, and a re-extraction of a sample shows fewer rejections.
   - Needs: nothing. Ready to start: **yes**.
5. **Fetch the reports left over.** Telstra still has 12 newer-format documents to fetch, Transurban 10, Orora 2 or more and SkyCity 1. Each run fetches four per company, and extraction uses the Claude CLI.
   - Run section 5 #3 until nothing is left.
   - Done when: the log shows no "more new document(s) left".
   - Needs: nothing. Ready to start: **yes**.
6. **Add reports for companies the pipeline can't download:**
   - **Collins Foods:** a script-drawn announcements list.
   - **EBOS:** its investor site gave an SSL 525 error on 2026-12-12.
   - **Inghams:** robots.txt disallows the site.
   - **BHP and Santos:** 403 errors.

   Use `--add-file` with PDFs the owner saves, or `--add-url` where the file host allows it. For James Hardie, the quarterly PDFs are on `s21.q4cdn.com`, but dcf-v7 abstains until two post-Azek years exist (FY27 ends 31 March 2027).
   - Done when: each company has its latest annual and half-year results registered, or a recorded reason it can't.
   - Needs: the owner's yes per download via the browser. Ready to start: **yes**.
7. **Install the filings launchd job.** `web/scripts/install-launchd.sh` from the main checkout installs `com.stockpicker.filings` (04:15 daily). Do a dry run first with `--dry-run`.
   - Done when: `launchctl list | grep stockpicker.filings` shows it.
   - Needs: the owner's yes. Ready to start: **yes**.
8. **Free data feeds** (planned, not built): ASIC short interest, RBA yields as a stored series, iShares IOZ holdings, and FRED commodity prices. Plus the Sharesight client-credentials fix.
   - Done when: each feed has a job, a table and a page or card.
   - Needs: the owner's go-ahead on scope. Ready to start: **no** (scope not agreed).

## 5. Scripts and commands still to run

| # | Command (exact) | Where / how | Needs yes? | Expected result | Why it's not done yet |
| --- | --- | --- | --- | --- | --- |
| 1 | none: the Newmont/Woodside `--add-url` downloads finished before handover (see section 2). | | | | |
| 2 | `TICKERS=<comma list or omit> EQUITIES_ONLY=1 node --import tsx <scratch>/refresh-all.ts`, a loop over `generate()` from `scripts/refresh-report.ts`. Or regenerate each report from the app's report page. | `web/`, sandbox off (network) | **yes** (rewrites every report) | One `OK <ticker>` line per report, and the new sidecars on dcf-v7 / bank-ri-v2 | Waiting on next step 1, and on the owner's yes |
| 3 | `node --import tsx scripts/refresh-filings.ts --ticker TLS --ticker TCL --ticker SKC --ticker ORA` | `web/`, sandbox off | no | Up to 4 new documents per company per run | Each run is capped at four new documents per company |

## 6. Owed checks

- After next step 2, open `/morningstar` and the CBA research page. Pass: CBA's fair value is about A$65, with the beta-cap note. James Hardie shows as withheld, with the share-issuance reason.
- After next step 1, run `sqlite3 web/data/stock-picker.db "select status,count(*) from filing_facts group by status"`. Pass: `auto` is 0, or each remaining one has a reason in the review doc.
- The two APA profit figures (#77, #78) are left open: Yahoo is about 27–30m lower and the gap is unexplained. Check against APA's statutory accounts.

## 7. Waiting on decisions / others

- **Owner:**
  - Approve regenerating all reports (next step 2).
  - Approve installing the filings launchd job (next step 7).
  - Agree the scope for the free data feeds (next step 8).
  - EODHD trial (about US$60 a month) to test its ASX coverage: not decided.
  - CommSec sign-in in the browser pane (for market depth): not done.
  - Sector 50% sensitivity limit and concession dates: still open from earlier sessions.
  - Franking stated only in words: treat it as 100% franked? The filings session recommends yes.
  - Collins Foods, EBOS and Inghams: save the latest annual and half-year PDFs by hand for `--add-file` (next step 6)? Recommended: yes, latest two only.
- **Others:** none.

## 8. Known, not actioned

- **Our fair values are 38–58% below Morningstar's** for several stocks even at Morningstar's rate. This is cash-flow driven (next step 3).
- **SPK/EBO fair-value currency (A$ vs NZ$)** is unverified on the Morningstar card.
- **`publish-equity.ts:56`** has an ESLint warning for an unused `date`. It's pre-existing.
- **Old worktrees:** eight merged worktrees and their local branches remain under `.claude/worktrees/` until step 5 of this handover removes them.

## 9. Cross-repo: channel state and dependencies

none

## 10. Changes to how we work

First pickup file written: `docs/handover/stock-picker_PICKUP.md`. It covers:
- the start-of-shift checks;
- the sandbox notes;
- the model-version rule;
- the filing-figure review rule;
- the launchd jobs.
