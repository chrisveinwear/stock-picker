# Cost of equity vs Morningstar — 2026-12-12

**Question:** our fair values are more than 30% below Morningstar's for 10 of the 16 stocks we both value. Is our cost of equity the reason?

**Answer:** only partly. For most stocks our rate is within one percentage point of Morningstar's, so the gap comes from the cash-flow side of the model. The rate matters for the high-beta names: CBA, James Hardie and Dexus, plus Brambles and Telstra.

## Method

- **Inputs:** each stock's latest stored valuation run (`valuation_runs.replay_json`, the 2026-12-12 runs).
- **Replay:** re-run through `valueEquitySnapshot` with the discount rate pinned to the cost of equity that Morningstar states in its Fair Value section. The pin sets the policy floor and ceiling to that rate.
- **Everything else unchanged:** cash flows, growth, margins and terminal values.
- **Read-only:** nothing was saved.

| Stock | Our rate | Our FV | FV at Morningstar's rate | Morningstar FV | Gap now | Gap at Morningstar's rate |
|---|---:|---:|---:|---:|---:|---:|
| CBA | 11.7% | 55.34 | 83.51 (8.6%) | 108.00 | −49% | −23% |
| JHX | 11.8% | 14.19 | 20.31 (9.1%) | 45.00 | −68% | −55% |
| TLS | 8.1% | 3.09 | 4.20 (6.5%) | 5.40 | −43% | −22% |
| BXB | 9.3% | 19.49 | 28.74 (7.0%) | 27.50 | −29% | +5% |
| DXS | 10.9% | 6.91 | 12.39 (7.2%) | 8.30 | −17% | +49% |
| A2M | 9.3% | 4.42 | 4.96 (8.4%) | 8.00 | −45% | −38% |
| CKF | 9.2% | 5.93 | 6.53 (8.5%) | 11.50 | −48% | −43% |
| ORA | 9.6% | 0.97 | — | 2.30 | −58% | — |
| EDV | 8.9% | 2.80 | — | 5.10 | −45% | — |
| EBO | 8.2% | 13.76 | — | 26.00 | −47% | — |
| SPK | 8.6% | 1.73 | — | 3.00 | −42% | — |
| RDX | 9.3% | 2.75 | — | 4.40 | −38% | — |
| CSL | 8.9% | 136.69 | — | 165.00 | −17% | — |
| NHF | 8.1% | 6.69 | — | 7.10 | −6% | — |
| APA | 8.1% | 10.74 | — | 9.70 | +11% | — |
| ING | 8.4% | 4.01 | — | 3.50 | +14% | — |

"—" means Morningstar's analysis text doesn't state a rate for that stock. AMC, DMP, NEM, STO and WDS have no operating fair value on our side, so they aren't compared.

## Why our rate is higher where it is

- **The formula:** our rate is CAPM, the RBA 10-year yield (4.76%) plus beta × 5.5%, then bounded to 8–16%.
- **CBA, James Hardie and Dexus** get 1.2–1.3 betas from a 60-month regression against STW, which pushes the rate to 10.9–11.8%.
- **Morningstar's rates sit in a narrow 6.5–9.1% band.** That's consistent with a house rate adjusted only a little for each company's systematic risk, rather than with a raw regression beta.

## What drives the rest of the gap (cash flows, not the rate)

- **James Hardie: an acquisition mismatch.**
  - Net debt (A$6.9b) and the share count (582m, up from 434m) are both after the Azek purchase.
  - The base cash flow is a 2023–2026 median, mostly from before the deal: FY23 free cash flow was only US$8m because of heavy capex.
  - Forward EPS (2.15) against trailing EPS (0.81) shows the earnings step-up the model misses.
- **a2 Milk, Collins Foods, Orora, Endeavour, EBOS, Spark, Redox:** at a similar rate we're still 38–58% below. The likely causes are a low base owner-earnings figure (a median over years with heavy capex or one-offs), the 4% default growth, and margin fades. Each needs a per-stock look at the base cash flow against the confirmed filing figures, which are now available for most of them.

## Options for the rate (owner decision)

1. **Keep CAPM as is.** Most rates already match Morningstar's to within about a point. Fix the cash-flow issues first.
2. **Shrink beta further toward 1.0 for large, established companies.** For example, cap the beta at 1.0 when the stock is in the ASX 50 and has a wide moat. This mainly moves CBA, from 11.7% to about 10.3%, and Dexus. It is a modest change.
3. **Use a house rate band like Morningstar's:** 7.5% for low systematic risk, 8.5% average, 9.5% high, chosen per stock. It's simpler and comparable with Morningstar, but it gives up the market-measured beta.

**Recommendation: option 1 now, plus option 2's cap for banks.**
- A bank's regression beta mixes leverage effects that its sector model already handles separately.
- Then fix James Hardie's base period (use only the periods after the deal when the share count has jumped more than 20%).
- Then review base owner earnings for the seven stocks above.
