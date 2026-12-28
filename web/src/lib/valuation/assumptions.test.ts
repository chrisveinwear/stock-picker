import { expect, it, vi } from "vitest";
import { DEFAULTS, isExplicit, resolveAssumptions, resolveAssumptionsFromRows } from "./assumptions";
vi.mock("@/db",() => ({getDb:() => {throw Error("database unavailable");}}));

it("applies global, sector and ticker overrides deterministically with original provenance",() => {
  const rows = [
    {scope:"A.AX",key:"stage1Growth",value:0.08},
    {scope:"Industrials",key:"stage1Growth",value:0.07},
    {scope:"global",key:"stage1Growth",value:0.06,note:"Reviewed",updatedAt:"2026-10-01"},
    {scope:"A.AX",key:"exitMultiple",value:11}, {scope:"A.AX",key:"exitMultipleEbit",value:10},
  ];
  const a=resolveAssumptionsFromRows("A.AX","Industrials",rows);
  expect(a.stage1Growth).toMatchObject({value:0.08,source:"ticker"});
  expect(a.exitMultiple.value).toBe(11);
  expect(resolveAssumptionsFromRows("B.AX","Industrials",rows).stage1Growth).toMatchObject({value:0.07,source:"sector"});
  const global=resolveAssumptionsFromRows("B.AX",null,rows).stage1Growth;
  expect(global).toMatchObject({value:0.06,source:"global",note:"Reviewed",updatedAt:"2026-10-01",scope:"global"});
  expect(isExplicit(global)).toBe(true);
  expect(isExplicit(a.terminalGrowth)).toBe(false);
  expect(resolveAssumptionsFromRows("A.AX","Industrials",[...rows].reverse())).toEqual(a);
});

it("rejects malformed or contradictory effective policies and propagates storage failures",async () => {
  for (const [key,value] of [["unknown",1],["marginOfSafety",1],["riskFreeRate",NaN],
    ["discountRateFloor",0.2],["terminalRoe",0.01],["stage1GrowthMin",0.12],["betaFloor",3]] as const) {
    expect(() => resolveAssumptionsFromRows("A.AX",null,[{scope:"global",key,value}])).toThrow();
  }
  expect(resolveAssumptionsFromRows("A.AX",null,[]).terminalRoe.value).toBe(DEFAULTS.terminalRoe);
  await expect(resolveAssumptions("A.AX")).rejects.toThrow("database unavailable");
});
