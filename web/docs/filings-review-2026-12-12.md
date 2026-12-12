# Company-report figures review — 2026-12-12

I reviewed all 584 figures that `refresh-filings.ts` left at `status='auto'` across 18 companies. Each one was checked against the saved PDF only. No company websites were fetched.

Statuses were set through `setFactStatus` in `src/lib/filings/store.ts`, which also stamps `reviewed_at`.

## Method

- **Quote check.** I extracted every saved PDF with `pdfPages`, the same extraction the pipeline uses. A script confirmed that each figure's quote appears on its cited page. All 584 matched.
- **Value check.** I then read each figure in its surrounding page text, often with the whole document beside it. I checked:
  - the scale (m/bn), the sign and the currency (USD for CSL, BXB, AMC and STO; NZD for SPK and SKC);
  - the period: FY or half, the right year, and which column of a two-column table;
  - the metric: statutory or underlying, attributable or before attribution, group or segment, cash or accrual.
- **Rules applied:**
  - **Confirmed:** every check held. A rounded duplicate from a deck was confirmed when it agreed to rounding with the statutory figure. A labelled figure was confirmed when its label correctly described the line.
  - **Rejected:** the quote supports a different metric or basis than the one stored. Also rejected: a figure superseded by a restatement, and a duplicate whose sign or basis conflicts with the confirmed figure for the same metric and period. Confirming both values of a conflicting pair would make `latestOf()` pick one arbitrarily.
  - **Left `auto`:** the page cannot settle the question. The reasons are listed below.

## Counts

| Company | Confirmed | Rejected | Left auto | Total |
|---|---:|---:|---:|---:|
| A2M | 12 | 1 | 0 | 13 |
| AMC | 10 | 0 | 0 | 10 |
| APA | 10 | 0 | 2 | 12 |
| BXB | 23 | 1 | 0 | 24 |
| CBA | 25 | 7 | 3 | 35 |
| CSL | 18 | 3 | 0 | 21 |
| DMP | 14 | 0 | 0 | 14 |
| DXS | 36 | 1 | 2 | 39 |
| EDV | 15 | 4 | 0 | 19 |
| GNG | 20 | 0 | 0 | 20 |
| NHF | 25 | 12 | 0 | 37 |
| ORA | 32 | 3 | 0 | 35 |
| RDX | 24 | 0 | 0 | 24 |
| SKC | 14 | 2 | 3 | 19 |
| SPK | 22 | 8 | 0 | 30 |
| STO | 84 | 5 | 0 | 89 |
| TCL | 104 | 0 | 0 | 104 |
| TLS | 35 | 4 | 0 | 39 |
| **Total** | **523** | **51** | **10** | **584** |

## Yahoo-flagged figures (>2% apart)

None of the gaps was a currency problem: the filing and Yahoo used the same currency in every case. Every gap except APA's is a difference in definition.

| ID | Co. | Metric | Outcome | Why the numbers differ |
|---|---|---|---|---|
| 470 | A2M | capex FY26 | rejected | Definition. The filing's 86.4 includes NZ$2.1m of investment property. Yahoo's 73.5 is PP&E only. |
| 77, 78 | APA | NPAT FY26/FY25 | auto | Unexplained. The gap is a steady ~27–30m in both years, which suggests a different attribution or significant-items basis. The deck does not show which. |
| 507, 508, 515 | CSL | capex FY25/FY24/FY26 | rejected | Definition, not USD vs AUD (both are USD). The deck's capex is PP&E only (FY25 deck footnote 14). Yahoo includes intangibles. |
| 36, 55 | DXS | NPAT FY26 | auto | Definition. Yahoo's 610.4 is profit attributable to the Trust (the parent) only. The filing's 482.2 is stapled-group profit including external NCI; the attributable figure is 482.9. |
| 37, 56 | DXS | NPAT FY25 | confirmed | Definition. Yahoo's 156.5 is Trust-only; 136.1 is correct for stapled security holders. |
| 341, 355 | SKC | capex FY26 | rejected | Definition, not NZD (both are NZD). The filing's 95.4 is accrual capex excluding capitalised interest; cash capex is 113.7, which matches Yahoo's 113.6. |
| 362, 363 | SPK | BAU capex | rejected | Definition. Spark's BAU capex is accrual-based and excludes spectrum. Yahoo uses cash payments. |
| 372, 382 | SPK | capex FY25 | confirmed | Definition. Yahoo's 440 = the cash-flow figure of 430 + 10 of spectrum. |
| 257 | STO | capex FY25 | rejected | Definition. The highlights page's "$2.4b" is a rounded management capex figure. Cash payments for E&E 121 + oil & gas 1,918 + other PP&E 17 = 2,056, which matches Yahoo's 2.06bn. |

## Rejected (51)

- **A2M #470** — The capex of 86.4 comes from a narrative line where the PDF merged two columns. The figure includes investment property, so it does not fit the PP&E + intangibles definition.
- **BXB #493** — 1H25 revenue of US$3,371.7m is the originally reported value. It was later restated for hyperinflation.
- **CBA #6** — The FY26 loan impairment expense is stored as −788. It comes from an "(expense)/benefit" row, so the sign is wrong. The same figure is confirmed as #15 (+788).
- **CBA #11, #12, #19, #20, #28, #29** — These are "Statutory NPAT – continuing operations". The attributable statutory total is confirmed instead (#3, #4).
  - FY26: 10,911 vs 10,866
  - FY25: 10,133 vs 10,116
  - FY24: 9,481 vs 9,394
  - 1H26: 5,412; 1H25: 5,142
- **CSL #507, #508, #515** — The capex is PP&E only (see the Yahoo table above).
- **DXS #47** — Office occupancy of 93.8% is the strict as-at figure. The headline basis is 95.7% (#68, confirmed), and keeping both would conflict.
- **EDV #522, #523, #536, #537** — "Total Group Sales" / "Group Sales" come from the Q1 trading update and the H1 deck. They are sales only, not statutory total revenue, and #523 has no period end.
- **NHF #427, #428** — The highlights chart's "Total revenue" is underlying operating revenue.
- **NHF #436, #437, #445, #446** — The deck's "Total income" is on a management basis. For example, deck insurance revenue is 3,685.7 against 3,657.7 in the statutory statement.
- **NHF #438, #439, #447, #448** — The deck's NPAT is profit before attribution. Profit attributable to owners is 187.5 (#429) and 199.8 (#430).
- **NHF #442, #451** — The deck's insurance revenue does not equal the AASB 17 statement figure.
- **ORA #324, #329** — The 1H19 sales revenue (2,306 / 2,305.5) was superseded by the restated 1,620.2 (#315) after the fibre divestment.
- **ORA #325** — The deck line is labelled "UNDERLYING NPAT". The statutory figure is #331.
- **SKC #341, #355** — The capex is accrual-based, excluding capitalised interest (see the Yahoo table above).
- **SPK #358, #359, #366, #377** — "Operating revenues and other gains" includes gains such as the NZ$278m data-centre sale gain. Operating revenues were 3,637 for FY26 and 3,623 for FY25.
- **SPK #362, #363** — The BAU capex is accrual-based and excludes spectrum.
- **SPK #364, #365** — These are net debt at hedged rates. The carrying-value net debt (#373, #374) is confirmed instead, because it is available for every year.
- **STO #242, #243** — The Investor Day range of "production and sales 101–111 mmboe" was superseded by the half-year production guidance of 99–105.
- **STO #251, #252** — "Product sales" (4,939 / 5,381) excludes Revenue – other (143 / 137). Total revenue for 2025 is 5,082.
- **STO #257** — The highlights capex figure is management-basis (see the Yahoo table above).
- **TLS #396, #397** — Net debt is stored negative (−17,301 / −16,445) because the note shows it in brackets. The positive figures are confirmed (#408, #409, #425).
- **TLS #410, #411** — These are "Total income", which includes other income. Revenue excluding finance income is 22,937 / 23,125.

## Left `auto` (10)

- **APA #77, #78** — "Statutory NPAT" of 234 / 129 is printed in a five-year table as including significant items. Yahoo has 207 / 99, a consistent gap of about 27–30m in both years. The deck does not show NPAT attributable to securityholders, so I can't tell which figure fits the metric. Checking the APA annual report's income statement would settle this.
- **CBA #16, #24, #33** — NTA per share of 41.94 / 41.19 / 42.24 are bare numbers on a bar chart with several unlabelled values. They are plausible, but the text can't tie each value to its bar.
- **DXS #36, #55** — 482.2 is profit for the year including external NCI. Profit attributable to stapled holders is 482.9. They are close (0.2%) but are not the same metric.
- **SKC #342, #353, #354** — "Cash from operations" (121.7, plus 45.2 for FY25) is a line from a sources-and-uses chart that moves interest into another line. The deck does not show statutory net cash from operating activities.

## Extraction mistakes worth fixing in the extractor

1. **Deck / management-basis figures stored as statutory.** This covers NHF total income, NPAT and insurance revenue, CBA continuing-operations NPAT, ORA underlying NPAT, CSL and Spark capex, and the STO highlights capex. Suggested fix: prefer financial-statement pages (income statement, cash-flow statement, notes) for `revenue`, `netProfit`, `operatingCashFlow` and `capex`. Treat results-deck values as labelled or secondary unless they match a statement line.
2. **Capex taken from a single measure.** CSL's PP&E-only capex, SKC's and Spark's accrual capex and the merged A2M line all differ from capex as defined (cash payments for PP&E + intangibles). The cash-flow statement gives the components; Santos and Transurban were extracted correctly as labelled components. A summed, unlabelled capex built from the cash-flow lines would match Yahoo in every flagged case.
3. **"Sales", "total income" and "revenue and other gains" taken as revenue.** This happened at EDV, STO, TLS and SPK. Suggested fix: add a negative keyword list ("and other gains", "total income", "product sales", "group sales") unless the line is the statement total.
4. **Continuing operations or profit before attribution taken as attributable NPAT.** This happened at CBA and NHF. Suggested fix: require "attributable to (equity holders / owners / shareholders)" for unlabelled `netProfit`.
5. **Sign taken from presentation brackets.** This happened with CBA's impairment row and Telstra's net debt. Suggested fix: normalise metrics that are positive by definition (`netDebt`, expense metrics) to absolute values, or flag them when the stored sign differs from other facts for the same metric.
6. **Superseded comparatives.** BXB's restated half and ORA's pre-divestment revenue were stored next to the restated values. When a later document restates a period, the extractor could mark the older figure as superseded instead of leaving two conflicting values.
7. **Bare chart numbers used as quotes.** CBA's NTA chart is an example. A quote made only of numbers (no row label) should not auto-propose a value.
8. **Guidance ranges that mix measures.** STO's "Production and sales 101–111" was stored as production guidance. Ranges whose wording names two measures should be skipped or labelled.

Weak document titles ("Open", "Presentation") did not cause wrong periods in this batch. Every period was checked against the PDF content, and the column mapping in two-column tables was right in every case I checked.
