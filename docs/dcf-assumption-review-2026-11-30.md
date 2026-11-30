# Equity assumption review, 2026-11-30

The 22 archived models sourced beta from Yahoo Finance when available. In v2, 19 betas hit a policy bound, 0 were missing and 19 costs of equity were raised to the rate floor. 16 EPS growth estimates hit the upper bound, 1 hit the lower bound and 3 used the configured fallback. In v3, 0 rates hit the rate floor and 3 revenue growth rates hit a bound. 0 models qualified for automatic thresholds. The revised reports published 10 research estimates and withheld 12 fair values.

19 revised models share the same 8.123% discount rate because their raw betas reached the same beta bound. Their common rate comes from policy. The company risks in the business table still need separate assessment.

## Risk and discount rate

Each rate cell shows CAPM at the original vendor beta, CAPM after applying the beta policy and the final model rate. CAPM is the risk-free yield plus beta times the equity risk premium. Beta is dimensionless. In the regression, a beta of 0.163 corresponds to a fitted return change of 0.163% per 1% benchmark move. The captured values and transformation match that convention. The raw and applied columns identify every fallback or clamp.

V2 used a risk-free rate of 4.3% and a market premium of 5.5%. V3 used 4.823% (RBA FCMYGBAG10D, observed 2026-11-25, published 2026-11-27) and a premium of 5.5%. The v3 beta bounds were 0.6–2.5 and the discount-rate bounds were 8%–16%.

The Australian government yield is a dated observation. The equity risk premium is a standing model assumption. [RBA government bond yields, table F2](https://www.rba.gov.au/statistics/tables/csv/f2-data.csv)

| Issuer | v2 Yahoo β → applied | v2 CAPM → after β → applied | v3 Yahoo β → applied | v3 CAPM → after β → applied |
| --- | --- | --- | --- | --- |
| A2M | 0.259 → 0.6 | 5.725% → 7.6% → 8% (floor) | 0.259 → 0.6 | 6.248% → 8.123% → 8.123% |
| AMC | 0.538 → 0.6 | 7.259% → 7.6% → 8% (floor) | 0.538 → 0.6 | 7.782% → 8.123% → 8.123% |
| APA | 0.352 → 0.6 | 6.236% → 7.6% → 8% (floor) | 0.352 → 0.6 | 6.759% → 8.123% → 8.123% |
| BXB | 0.425 → 0.6 | 6.637% → 7.6% → 8% (floor) | 0.425 → 0.6 | 7.161% → 8.123% → 8.123% |
| CKF | 0.492 → 0.6 | 7.006% → 7.6% → 8% (floor) | 0.492 → 0.6 | 7.529% → 8.123% → 8.123% |
| CSL | 0.079 → 0.6 | 4.735% → 7.6% → 8% (floor) | 0.079 → 0.6 | 5.258% → 8.123% → 8.123% |
| DMP | 1.073 → 1.073 | 10.202% → 10.202% → 10.202% | 1.073 → 1.073 | 10.725% → 10.725% → 10.725% |
| DXS | 0.784 → 0.784 | 8.612% → 8.612% → 8.612% | 0.784 → 0.784 | 9.135% → 9.135% → 9.135% |
| EBO | 0.163 → 0.6 | 5.196% → 7.6% → 8% (floor) | 0.163 → 0.6 | 5.72% → 8.123% → 8.123% |
| EDV | 0.365 → 0.6 | 6.307% → 7.6% → 8% (floor) | 0.365 → 0.6 | 6.831% → 8.123% → 8.123% |
| GNG | 0.514 → 0.6 | 7.127% → 7.6% → 8% (floor) | 0.514 → 0.6 | 7.65% → 8.123% → 8.123% |
| ING | 0.184 → 0.6 | 5.312% → 7.6% → 8% (floor) | 0.184 → 0.6 | 5.835% → 8.123% → 8.123% |
| JHX | 1.115 → 1.115 | 10.433% → 10.433% → 10.433% | 1.115 → 1.115 | 10.956% → 10.956% → 10.956% |
| NEM | 0.573 → 0.6 | 7.451% → 7.6% → 8% (floor) | 0.573 → 0.6 | 7.975% → 8.123% → 8.123% |
| NHF | 0.132 → 0.6 | 5.026% → 7.6% → 8% (floor) | 0.132 → 0.6 | 5.549% → 8.123% → 8.123% |
| ORA | 0.381 → 0.6 | 6.396% → 7.6% → 8% (floor) | 0.381 → 0.6 | 6.919% → 8.123% → 8.123% |
| RDX | -0.438 → 0.6 | 1.891% → 7.6% → 8% (floor) | -0.438 → 0.6 | 2.414% → 8.123% → 8.123% |
| SKC | 0.046 → 0.6 | 4.553% → 7.6% → 8% (floor) | 0.046 → 0.6 | 5.076% → 8.123% → 8.123% |
| SPK | 0.194 → 0.6 | 5.367% → 7.6% → 8% (floor) | 0.194 → 0.6 | 5.89% → 8.123% → 8.123% |
| STO | -0.096 → 0.6 | 3.772% → 7.6% → 8% (floor) | -0.096 → 0.6 | 4.295% → 8.123% → 8.123% |
| TLS | 0.151 → 0.6 | 5.131% → 7.6% → 8% (floor) | 0.151 → 0.6 | 5.654% → 8.123% → 8.123% |
| WDS | -0.2 → 0.6 | 3.2% → 7.6% → 8% (floor) | -0.2 → 0.6 | 3.723% → 8.123% → 8.123% |

The captured field is Yahoo Finance quoteSummary.summaryDetail.beta for the matched listing symbol. The provider did not supply the benchmark, sample dates, frequency, currency convention or standard error with this number. Repeated low betas are genuine provider observations here. Their suitability as company discount-rate inputs still requires evidence.

## Market beta cross-check

A separate AUD adjusted-return comparison with STW.AX is available for 21 of 22 listings. This checks the provider number using a different calculation on price data from the same vendor. STW is an investable Australian equity benchmark. A regression against it measures AUD listing sensitivity to that benchmark. Its differences from Yahoo’s beta can reflect methodology, sample window, benchmark, listing currency or data quality.

| Issuer | Yahoo β | Regression β | SE | R² | Months | Estimate window |
| --- | --- | --- | --- | --- | --- | --- |
| A2M | 0.259 | 0.47 | 0.437 | 1.96% | 60 | 2021-11 to 2026-10 |
| AMC | 0.538 | 0.409 | 0.203 | 6.54% | 60 | 2021-11 to 2026-10 |
| APA | 0.352 | 0.428 | 0.184 | 8.53% | 60 | 2021-11 to 2026-10 |
| BXB | 0.425 | 0.724 | 0.233 | 14.28% | 60 | 2021-11 to 2026-10 |
| CKF | 0.492 | 0.571 | 0.313 | 5.43% | 60 | 2021-11 to 2026-10 |
| CSL | 0.079 | 0.467 | 0.331 | 3.31% | 60 | 2021-11 to 2026-10 |
| DMP | 1.073 | 1.281 | 0.434 | 13.05% | 60 | 2021-11 to 2026-10 |
| DXS | 0.784 | 1.156 | 0.172 | 43.86% | 60 | 2021-11 to 2026-10 |
| EBO | 0.163 | 0.417 | 0.219 | 5.88% | 60 | 2021-11 to 2026-10 |
| EDV | 0.365 | 0.635 | 0.206 | 14.07% | 60 | 2021-11 to 2026-10 |
| GNG | 0.514 | 0.626 | 0.33 | 5.85% | 60 | 2021-11 to 2026-10 |
| ING | 0.184 | 0.317 | 0.304 | 1.84% | 60 | 2021-11 to 2026-10 |
| JHX | 1.115 | 1.692 | 0.357 | 27.92% | 60 | 2021-11 to 2026-10 |
| NEM | 0.573 | — | — | — | 35 | 2023-12 to 2026-10 |
| NHF | 0.132 | 0.169 | 0.231 | 0.91% | 60 | 2021-11 to 2026-10 |
| ORA | 0.381 | 0.743 | 0.3 | 9.57% | 60 | 2021-11 to 2026-10 |
| RDX | -0.438 | 0.286 | 0.539 | 0.76% | 39 | 2023-08 to 2026-10 |
| SKC | 0.046 | 0.3 | 0.329 | 1.42% | 60 | 2021-11 to 2026-10 |
| SPK | 0.194 | 0.553 | 0.199 | 11.8% | 60 | 2021-11 to 2026-10 |
| STO | -0.096 | 0.198 | 0.246 | 1.11% | 60 | 2021-11 to 2026-10 |
| TLS | 0.151 | 0.286 | 0.116 | 9.39% | 60 | 2021-11 to 2026-10 |
| WDS | -0.2 | 0.104 | 0.281 | 0.24% | 60 | 2021-11 to 2026-10 |

The standard error is the regression’s sampling uncertainty under its return-error assumptions. Low R² indicates limited explanatory power for this listing. The cost of equity uses the recorded policy beta.

A market beta is unavailable for NEM (35 paired months). The regression requires 36 valid paired returns and a recent observation. Each observation uses successive completed calendar months.

The two beta measures have different signs for RDX (R² 0.76%), STO (R² 1.11%), WDS (R² 0.24%). The low explanatory power warrants testing a peer beta and an alternative benchmark before selecting an issuer rate. [STW adjusted-price history](https://finance.yahoo.com/quote/STW.AX/history/)

## EPS and growth

EPS is per share. The v2 sidecars preserve normalized quote-currency EPS and omit the original quote EPS and P/Es. The v2 growth column reconstructs forward/trailing − 1 for a positive pair. V3 retains the original provider fields and the reconciled listing-currency pair. P/E consistency is an internal check using the same provider. Use a filed EPS and independently dated consensus with the same period, earnings definition, share basis and currency to establish forecast quality.

| Issuer | v2 EPS trailing / forward | v2 EPS growth → applied | v3 raw EPS trailing / forward | v3 checked EPS trailing / forward | v3 EPS growth | v3 FY sales growth → applied (intervals) |
| --- | --- | --- | --- | --- | --- | --- |
| A2M | 0.25 / 0.30271 | 21.09% → 12% (cap) | 0.25 / 0.30271 | 0.25 / 0.30271 | 21.09% | 5.17% → 5.17% (observed, 3) |
| AMC | 3.37 / 5.99435 | 77.87% → 12% (cap) | 3.37 / 6.0058 | 3.37 / 6.0058 | 78.21% | 10.04% → 10.04% (observed, 3) |
| APA | 0.16 / 0.26944 | 68.4% → 12% (cap) | 0.16 / 0.26944 | 0.16 / 0.26944 | 68.4% | 5.02% → 5.02% (observed, 3) |
| BXB | 1.03 / 1.17068 | 13.66% → 12% (cap) | 1.03 / 1.17068 | 1.03 / 1.17068 | 13.66% | 6.65% → 6.65% (observed, 4) |
| CKF | 0.4 / 0.62017 | 55.04% → 12% (cap) | 0.4 / 0.62017 | 0.4 / 0.62017 | 55.04% | 4.81% → 4.81% (observed, 3) |
| CSL | — / 9.43186 | — → 4% (default) | -7.9 / 9.43186 | — / 9.43186 | — | 5.04% → 5.04% (observed, 3) |
| DMP | — / 1.43613 | — → 4% (default) | -1.42 / 1.43613 | — / 1.43613 | — | -3.09% → -3.09% (observed, 3) |
| DXS | 0.55 / 0.57358 | 4.29% → 4.29% (observed) | 0.55 / 0.57358 | 0.55 / 0.57358 | 4.29% | 4.57% → 4.57% (observed, 3) |
| EBO | 1.15 / 1.3458 | 17.03% → 12% (cap) | 1.15 / 1.3458 | 1.15 / 1.3458 | 17.03% | 9.94% → 9.94% (observed, 1) |
| EDV | 0.03 / 0.19874 | 562.47% → 12% (cap) | 0.03 / 0.19874 | 0.03 / 0.19874 | 562.47% | 1.28% → 1.28% (observed, 3) |
| GNG | 0.23 / 0.313 | 36.09% → 12% (cap) | 0.23 / 0.313 | 0.23 / 0.313 | 36.09% | 2.95% → 2.95% (observed, 3) |
| ING | 0.09 / 0.19227 | 113.63% → 12% (cap) | 0.09 / 0.19227 | 0.09 / 0.19227 | 113.63% | 4.77% → 4.77% (observed, 4) |
| JHX | 0.84 / 2.1636 | 157.57% → 12% (cap) | 0.84 / 2.1636 | 0.84 / 2.1636 | 157.57% | 4.21% → 4.21% (observed, 3) |
| NEM | 12.48 / 13.52364 | 8.36% → 8.36% (observed) | 13.04 / 13.52364 | 13.04 / 13.52364 | 3.71% | 21.34% → 12% (cap, 3) |
| NHF | 0.38 / 0.49731 | 30.87% → 12% (cap) | 0.38 / 0.49731 | 0.38 / 0.49731 | 30.87% | 5.5% → 5.5% (observed, 3) |
| ORA | — / 0.11459 | — → 4% (default) | -0.5 / 0.11459 | — / 0.11459 | — | 6.49% → 6.49% (observed, 3) |
| RDX | 0.17 / 0.19367 | 13.92% → 12% (cap) | 0.17 / 0.19367 | 0.17 / 0.19367 | 13.92% | 6.95% → 6.95% (observed, 3) |
| SKC | 0.02 / 0.03408 | 70.4% → 12% (cap) | 0.02 / 0.03408 | 0.02 / 0.03408 | 70.4% | -0.93% → -0.93% (observed, 3) |
| SPK | 0.22 / 0.11836 | -46.2% → -5% (floor) | 0.22 / 0.11836 | 0.22 / 0.11836 | -46.2% | -2.99% → -2.99% (observed, 3) |
| STO | 0.33 / 0.98192 | 197.55% → 12% (cap) | 0.33 / 0.98192 | 0.33 / 0.98192 | 197.55% | -8.38% → -5% (floor, 3) |
| TLS | 0.2 / 0.22903 | 14.51% → 12% (cap) | 0.2 / 0.22903 | 0.2 / 0.22903 | 14.51% | 0.77% → 0.77% (observed, 3) |
| WDS | 2.37 / 2.94497 | 24.26% → 12% (cap) | 2.37 / 2.94497 | 2.37 / 2.94497 | 24.26% | -5.82% → -5% (floor, 3) |

A dash denotes a missing or inapplicable value. A loss moving to positive EPS produces no percentage growth. V3 uses the median annual revenue growth across comparable successive fiscal periods in its operating model. A one-year earnings rebound, a small EPS denominator, an acquisition or a cut in finance costs can all produce an EPS growth figure that differs materially from recurring sales growth.

The largest archived EPS growth figures were EDV 562.47% from 0.03 trailing EPS to 0.199 forward, STO 197.55% from 0.33 trailing EPS to 0.982 forward, JHX 157.57% from 0.84 trailing EPS to 2.164 forward. Each forecast needs a bridge from recurring trailing earnings into the analyst estimate. The captured fields omit the EPS estimate’s fiscal end, adjustments, dispersion and revision history.

## Cash base, profitability and business fit

Amounts below are millions. Cash bases use the listing currency. Latest annual income shows original provider and accepted model amounts, each with its statement currency. The accepted income can be continuing attributable profit when discontinued operations make consolidated profit inconsistent with continuing sales. The v2 base mixed positive earnings and cash proxies, including forward earnings when available. V3 keeps signed amounts on a comparable basis. Across this cohort, 2 bases reconcile to filing-backed common-holder cash, 1 to filing-backed group cash, 19 to OCF plus signed capex, and 0 to an earnings proxy. OCF plus capex omits financing, leases and non-common claims. The earnings proxy also omits working-capital cash movements.

Issuer filings support the latest annual OCF for 22/22 listings, profit for 22/22, comparable sales for 19/22 and capex for 18/22. The provider’s standardized or direct-method OCF matched the filed currency and exact latest total (within one cent) in 21/22 cases. The period counts below show where both the OCF and capex lines in the selected historical median were filing-backed. Vendor capex can omit separately classified intangible or property purchases. Net debt funding, business acquisitions, disposals and minority claims require separate reconciliation before treating residual cash as available to common holders.

| Issuer / provider industry | v2 base → v3 base | Latest annual income, provider → accepted | Cash evidence | Output and observed issues | Company-specific check |
| --- | --- | --- | --- | --- | --- |
| A2M / Packaged Foods | 150.6 → 122.6 AUD | 113.6 NZD → 207.5 NZD (2026-06-30) | OCF + capex (1/4 periods with filed OCF and capex) [Filed facts](https://assets-au-01.kc-usercontent.com/bca3e5d5-83bd-02bf-1c27-acb036630e5b/34913ff7-ef71-4f17-bdad-f8dc25ec4433/FY26%20Annual%20Report.pdf) | Screen | Separate volume, selling price and mix in infant nutrition. Reconcile working capital to cash. |
| AMC / Packaging & Containers | 1,628.4 → 1,228.9 AUD | 1,106 USD → 1,106 USD (2026-06-30) | OCF + capex (1/4 periods with filed OCF and capex) [Filed facts](https://www.sec.gov/Archives/edgar/data/1748790/000174879026000022/amcr-20260630.htm) | Withheld, newer financial period | Separate acquired sales from organic packaging growth. Match earnings and equity units across changes in shares. |
| APA / Utilities - Regulated Gas | 253.3 → 190 AUD | 207 AUD → 207 AUD (2026-06-30) | OCF + capex (1/4 periods with filed OCF and capex) [Filed facts](https://admin.apa.com.au/media/no3bvy1y/fy26-annual-report.pdf) | Withheld | The stapled infrastructure interests require an estimate of distributions supported by regulated and contracted assets. Parent unitholder earnings and group operating cash cover different claims. [Issuer classification](https://admin.apa.com.au/media/no3bvy1y/fy26-annual-report.pdf) |
| BXB / Specialty Business Services | 999.6 → 1,523.4 AUD | 954 USD → 954 USD (2026-06-30) | Filed common cash [Filed facts](https://www.brambles.com/Content/cms/FY26-Results/pdf/Brambles-FY26-Full-Year-Statutory-Accounts.pdf) | Screen | Test pallet additions, disposal proceeds and net debt issuance through the cycle before extrapolating cash. |
| CKF / Restaurants | 74.7 → 94.7 AUD | 44.2 AUD → 47.1 AUD (2026-05-03) | OCF + capex (1/4 periods with filed OCF and capex) [Filed facts](https://www.marketindex.com.au/data-api/api/v1/announcements/XASX%3ACKF%3A2A1680269/pdf/inline/fy26-appendix-4e-and-annual-report) | Screen | Bridge restaurant-level trading and rent to group earnings and lease-adjusted cash. |
| CSL / Biotechnology | 3,452.8 → 2,805 AUD | -2,579 USD → -2,579 USD (2026-06-30) | OCF + capex (1/4 periods with filed OCF and capex) [Filed facts](https://investors.csl.com/pdf/be88bd1b-9d53-409a-9d6e-43da41dae1d5/CSL-Statutory-Accounts-for-FY2026.pdf) | Withheld, loss or missing margin | Assess the bridge from the reported loss to positive forward EPS, including exceptional charges and R&D. |
| DMP / Restaurants | 88.2 → 125 AUD | -134.2 AUD → -134.2 AUD (2026-06-28) | OCF + capex (1/4 periods with filed OCF and capex) [Filed facts](https://www.dominospizzaenterprises.com/s/260826-FY26-Appendix-4E-Annual-Report-85ay.pdf) | Withheld, loss or missing margin | Separate restaurant closures and underlying store economics before using a loss-to-profit forecast. |
| DXS / REIT - Office | 648.5 → 687 AUD | 610.4 AUD → 610.4 AUD (2026-06-30) | OCF + capex (1/4 periods with filed OCF and capex) [Filed facts](https://www.dexus.com/content/dam/dexus/documents/corporate/sustainability/sustainability-reports/2026/dxs-2026-annual-report.pdf) | Withheld, property model required | Use property NAV, like-for-like net operating income, AFFO, gearing and interest cover for an office REIT. |
| EBO / Medical Distribution | 304.4 → 20.2 AUD | 274 NZD → 225.2 AUD (2026-06-30) | Filed group cash [Filed facts](https://announcements.asx.com.au/asxpdf/20260819/pdf/072x0szmtg5cm1.pdf) | Screen, minority allocation open, cash sign reversal | Allocate consolidated cash to ordinary holders and separate acquisitions and working capital in distribution. |
| EDV / Beverages - Wineries & Distilleries | 531.9 → 594 AUD | 52 AUD → 52 AUD (2026-06-28) | OCF + capex (1/4 periods with filed OCF and capex) [Filed facts](https://cdn-api.markitdigital.com/apiman-gateway/ASX/asx-research/1.0/file/2924-03124517-2A1691227) | Screen | Reconcile the low trailing EPS and retail margin recovery with store-level economics and financing costs. |
| GNG / Other Industrial Metals & Mining | 36.1 → 30.7 AUD | 39 AUD → 39 AUD (2026-06-30) | OCF + capex (1/4 periods with filed OCF and capex) [Filed facts](https://cdn-api.markitdigital.com/apiman-gateway/ASX/asx-research/1.0/file/2924-03124838-6A1339854) | Withheld, newer financial period, contracting model required | Engineering and construction contracts require a backlog, contract-margin and working-capital forecast. The generic operating DCF is withheld. [Issuer classification](https://www.gres.com.au/news/article/24082026-120/fy26-results-guidance-and-equity-raising.aspx) |
| ING / Farm Products | 157.6 → 103.7 AUD | 34.6 AUD → 34.6 AUD (2026-06-27) | Filed common cash [Filed facts](https://wcsecure.weblink.com.au/pdf/ING/03146483.pdf) | Screen | Test feed costs, working capital and lease payments against the filed 52-week cash series. |
| JHX / Building Materials | 717.1 → 424 AUD | 104 USD → 104 USD (2026-03-31) | OCF + capex (1/4 periods with filed OCF and capex) [Filed facts](https://www.sec.gov/Archives/edgar/data/1159152/000115915226000045/jhx-20260331.htm) | Screen, newer financial period | Separate acquisition and housing-cycle effects and match outstanding shares to each earnings period. |
| NEM / Gold | 2,946.8 → 3,036.7 AUD | 7,085 USD → 7,085 USD (2025-12-31) | OCF + capex (0/4 periods with filed OCF and capex) [Filed facts](https://www.sec.gov/Archives/edgar/data/1164727/000116472726000010/nem-20251231.htm) | Withheld, newer financial period, resource route selected | Use mine lives, production, sustained capital spending, gold prices and currency scenarios. |
| NHF / Insurance - Specialty | 198.8 → 179.6 AUD | 187.5 AUD → 187.5 AUD (2026-06-30) | OCF + capex (1/4 periods with filed OCF and capex) [Filed facts](https://www.nib.com.au/docs/2026-annual-report) | Withheld, financial-sector model required | Assess reserve adequacy and regulatory surplus available to equity before valuing insurance distributions. |
| ORA / Packaging & Containers | 109 → 92.8 AUD | -616.6 AUD → -616.6 AUD (2026-06-30) | OCF + capex (1/4 periods with filed OCF and capex) [Filed facts](https://cdn-api.markitdigital.com/apiman-gateway/ASX/asx-research/1.0/file/2924-03120634-3A698716) | Withheld, loss or missing margin | Bridge the statutory loss to continuing packaging earnings and cash after portfolio changes. |
| RDX / Industrial Distribution | 94.2 → 98.2 AUD | 91.9 AUD → 91.9 AUD (2026-06-30) | OCF + capex (1/4 periods with filed OCF and capex) [Filed facts](https://wcsecure.weblink.com.au/pdf/RDX/03127288.pdf) | Screen | Validate the negative provider beta against available trading history. Review inventory funding and distribution margins. |
| SKC / Resorts & Casinos | 24.1 → -40.7 AUD | 18.2 NZD → 18.2 NZD (2026-06-30) | OCF + capex (1/4 periods with filed OCF and capex) [Filed facts](https://www.skycityentertainmentgroup.com/media/wombx0ml/skycity-annual-report-2026.pdf) | Withheld, cash sign reversal, nonpositive base | Test casino capex, debt service and cash available after reinvestment across loss and recovery years. |
| SPK / Telecom Services | 294.4 → 229.7 AUD | 499 NZD → 486 NZD (2026-06-30) | OCF + capex (0/4 periods with filed OCF and capex) [Filed facts](https://investors.sparknz.co.nz/FormBuilder/_Resource/_module/gXbeer80tkeL4nEaF-kwFA/doc/FY26_Annual_Report.pdf) | Screen | Reconcile the forecast EPS decline with recurring telecom earnings, network investment and NZD/AUD. |
| STO / Oil & Gas E&P | 1,488.9 → 1,234.2 AUD | 818 USD → 818 USD (2025-12-31) | OCF + capex (0/4 periods with filed OCF and capex) [Filed facts](https://announcements.asx.com.au/asxpdf/20260218/pdf/06wflhknb5p46h.pdf) | Withheld, newer financial period, resource route selected | Model field lives, commodity price decks, sustaining capital and debt service. Test the negative beta. |
| TLS / Telecom Services | 2,644.2 → 3,191 AUD | 2,241 AUD → 2,241 AUD (2026-06-30) | OCF + capex (1/4 periods with filed OCF and capex) [Filed facts](https://cdn-api.markitdigital.com/apiman-gateway/ASX/asx-research/1.0/file/2924-03120551-3A698698) | Screen | Separate network investment and lease obligations from cash available to ordinary shareholders. |
| WDS / Oil & Gas E&P | 3,970.3 → 1,348.9 AUD | 2,718 USD → 2,718 USD (2025-12-31) | OCF + capex (0/4 periods with filed OCF and capex) [Filed facts](https://www.sec.gov/Archives/edgar/data/844551/000162828026010858/exhibit152-2025annualrep.htm) | Withheld, cash sign reversal, newer financial period, resource route selected | Test field-decline, commodity and development-capital scenarios, and the negative provider beta. |

A screen is a calculated value with an evidence or calibration gate still open. A withheld model has no published fair value. Source verification of cash at one or two dates establishes a historical input. Selecting a defensible required return, recurring growth and terminal economics still requires business-specific evidence and forecast validation.

## Cash observations behind the base

V2 captured the following four candidate components, rounded here to millions of listing currency. Its owner earnings and free-cash-flow medians could come from different sets of years. A dash denotes a component omitted from that issuer’s v2 base. The v3 column gives the signed observations actually included in the median, in millions of original statement currency. The valuation-date FX rate is in listing currency per unit of statement currency.

| Issuer | v2 forward net income / margin-based estimate | v2 historical owner earnings / FCF | v3 selected period and signed cash | Currency and FX |
| --- | --- | --- | --- | --- |
| A2M | 220.4 / 160.5 | 140.8 / 122.6 | 2023-06-30 100.9 · 2024-06-30 235.2 · 2025-06-30 197.5 · 2026-06-30 46.7 | NZD × 0.82196 AUD/NZD |
| AMC | 2,768.5 / 1,801.5 | 1,455.4 / 1,228.9 | 2023-06-30 735 · 2024-06-30 829 · 2025-06-30 810 · 2026-06-30 1,229 | USD × 1.4996 AUD/USD |
| APA | 359.1 / 242.1 | 264.5 / 190 | 2023-06-30 26 · 2024-06-30 60 · 2025-06-30 320 · 2026-06-30 407 | AUD × 1 AUD/AUD |
| BXB | 1,554.9 / 1,278 | 136.2 / 721.2 | 2025-06-30 1,400.8 · 2026-06-30 630.9 | USD × 1.4996 AUD/USD |
| CKF | 73.5 / 29.6 | 76 / 94.7 | 2023-04-30 70.6 · 2024-04-30 93.6 · 2025-04-27 113.5 · 2026-05-03 95.7 | AUD × 1 AUD/AUD |
| CSL | 4,526.2 / 4,102.9 | 2,740.5 / 2,802.8 | 2023-06-30 909 · 2024-06-30 1,506 · 2025-06-30 2,544 · 2026-06-30 2,235 | USD × 1.4996 AUD/USD |
| DMP | 136.1 / 16.1 | 51.4 / 125 | 2023-06-30 103.1 · 2024-06-30 146.8 · 2025-06-30 91.4 · 2026-06-28 191.8 | AUD × 1 AUD/AUD |
| DXS | 610.1 / — | — / 687 | 2023-06-30 762.9 · 2024-06-30 611.1 · 2025-06-30 798.1 · 2026-06-30 471.7 | AUD × 1 AUD/AUD |
| EBO | 281.4 / 257.1 | 340.4 / 327.5 | 2025-06-30 -148 · 2026-06-30 188.4 | AUD × 1 AUD/AUD |
| EDV | 356.9 / 469.7 | 697 / 594 | 2023-06-30 359 · 2024-06-30 791 · 2025-06-30 816 · 2026-06-28 397 | AUD × 1 AUD/AUD |
| GNG | 59.6 / 35.7 | 36.5 / 30.7 | 2023-06-30 10.3 · 2024-06-30 25.5 · 2025-06-30 35.8 · 2026-06-30 59.4 | AUD × 1 AUD/AUD |
| ING | 71.5 / 52.9 | 243.8 / 283.4 | 2025-06-28 67 · 2026-06-27 140.3 | AUD × 1 AUD/AUD |
| JHX | 1,258.5 / 1,014.9 | 303.3 / 419.4 | 2023-03-31 7.8 · 2024-03-31 445.4 · 2025-03-31 359.6 · 2026-03-31 205.9 | USD × 1.4996 AUD/USD |
| NEM | 14,053.7 / 2,856.8 | 1,609.8 / 3,036.7 | 2022-12-31 1,089 · 2023-12-31 97 · 2024-12-31 2,961 · 2025-12-31 7,299 | USD × 1.4996 AUD/USD |
| NHF | 244 / 210.2 | 187.5 / 179.6 | 2023-06-30 194.4 · 2024-06-30 208.5 · 2025-06-30 112.1 · 2026-06-30 164.7 | AUD × 1 AUD/AUD |
| ORA | 139.9 / 91.8 | 125.3 / 92.8 | 2023-06-30 60.6 · 2024-06-30 126.8 · 2025-06-30 106.1 · 2026-06-30 79.4 | AUD × 1 AUD/AUD |
| RDX | 101.7 / 88.7 | 90.1 / 98.2 | 2023-06-30 131.6 · 2024-06-30 112.1 · 2025-06-30 42.7 · 2026-06-30 84.4 | AUD × 1 AUD/AUD |
| SKC | 37.6 / 10.7 | — / — | 2023-06-30 17.2 · 2024-06-30 -107.2 · 2025-06-30 -118.7 · 2026-06-30 8 | NZD × 0.82196 AUD/NZD |
| SPK | 224.4 / 359.1 | 452.1 / 229.7 | 2023-06-30 319 · 2024-06-30 174 · 2025-06-30 240 · 2026-06-30 669 | NZD × 0.82196 AUD/NZD |
| STO | 3,189 / 1,743.6 | 1,082.7 / 1,234.2 | 2022-12-31 2,851 · 2023-12-31 889 · 2024-12-31 449 · 2025-12-31 757 | USD × 1.4996 AUD/USD |
| TLS | 2,529.8 / 2,085.2 | 2,758.5 / 3,191 | 2023-06-30 2,932 · 2024-06-30 1,985 · 2025-06-30 3,450 · 2026-06-30 3,649 | AUD × 1 AUD/AUD |
| WDS | 5,598.7 / 4,985.7 | 2,955 / 1,348.9 | 2022-12-31 5,675 · 2023-12-31 854 · 2024-12-31 945 · 2025-12-31 -782 | USD × 1.4996 AUD/USD |

Of 19 issuer-periods with an independently filed OCF total and a provider direct-method total, 17 matched currency and agreed within 1%. 2 had a different or unlabelled provider currency. 0 differed materially in the same currency. The model used the filed amounts.

EBO, 2025-06-30 — the direct-method provider currency could not be matched to the filed currency.

EBO, 2026-06-30 — the direct-method provider currency could not be matched to the filed currency.

## Reproduction

The comparison uses matching dated, hashed v2 and v3 archive records for each issuer. The saved v3 build hash is `d15c961eb638027f7391ead5039525be0f97083248bf8bfe3169287096ca025f`. V2 omitted its build fingerprint. Quotes and assumptions come from the frozen snapshots. No network call is made by the review script. Each model is evaluated at its own recorded capture time on 2026-11-30.

From the web directory, supply a SQLite archive containing the dated valuation runs. The optional v2 directory cross-checks each original sidecar against its database copy.

```sh
node --import tsx scripts/review-assumption-bounds.ts --db /path/to/stock-picker.db --date 2026-11-30 --output ../docs/dcf-assumption-review-2026-11-30.md
```
