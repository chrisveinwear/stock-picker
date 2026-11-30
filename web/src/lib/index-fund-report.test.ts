import { afterEach, expect, it, vi } from "vitest";
import { issuerNav } from "./index-fund-report";

const html = `<div id="fundHeader"><header><abbr>IOO</abbr>
<span class="product-title-main">iShares Global 100 ETF</span>
<li data-col="fundHeader.multipleListingNav.navAmount"><span>NAV as of 27-Nov-2026</span>
<span class="header-nav-data">AUD198.47</span></li></header></div>`;

afterEach(() => vi.useRealTimers());

it("accepts only the identified fund's recent AUD net asset value", () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-11-30T06:00:00Z"));
  expect(issuerNav(html, "IOO.AX")).toEqual({ date: "2026-11-27", value: 198.47 });
  expect(issuerNav(html, "IOZ.AX")).toBeNull();
  for (const [old, replacement] of [
    ["AUD", "USD"], ["198.47", "0"], ["27-Nov", "27-Oct"], ["27-Nov", "01-Dec"],
    ["navAmount", "navAmountChange"], ["Global 100", "Global 100 Hedged"],
  ]) expect(issuerNav(html.replace(old, replacement), "IOO.AX")).toBeNull();
});
