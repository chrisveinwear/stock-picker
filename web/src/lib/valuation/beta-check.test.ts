import { expect, it } from "vitest";
import { adjustedBeta, checkBeta } from "./beta-check";

it("shrinks a regression beta toward 1 by its precision and falls back to a Blume-adjusted provider beta",()=>{
  // Prior sd 0.3: a standard error of 0.3 gives the estimate and the prior equal weight.
  expect(adjustedBeta({beta:0.5,standardError:0.3},0.1)).toMatchObject({value:expect.closeTo(0.75,12),weight:expect.closeTo(0.5,12),basis:"regression"});
  // A precise estimate is trusted; a noisy one is pulled almost all the way to 1.
  expect(adjustedBeta({beta:0.3,standardError:0.1},null)!.value).toBeCloseTo(0.37,12);
  expect(adjustedBeta({beta:1.7,standardError:0.9},null)!.value).toBeCloseTo(1.07,12);
  expect(adjustedBeta({beta:null,standardError:null},0.4)).toMatchObject({value:expect.closeTo(0.6,12),basis:"provider"});
  expect(adjustedBeta(null,null)).toBeNull();
});
it("recovers a known market slope from paired adjusted monthly returns, excludes the current month and gaps",()=>{
  const stock=[],market=[]; let s=100,m=100;
  for (let i=0;i<62;i++) {
    const month=new Date(Date.UTC(2020,i,1)).toISOString().slice(0,7), change=(i%5-2)/100;
    s*=1+2*change; m*=1+change; stock.push({month,adjusted:s}); market.push({month,adjusted:m});
  }
  const evidence={benchmark:"STW.AX",currency:"AUD",stock,market};
  expect(checkBeta(evidence,"2025-02-15")).toMatchObject({observations:60,beta:expect.closeTo(2,10),through:"2025-01"});
  expect(checkBeta({...evidence,stock:stock.filter(r=>r.month!=="2022-01")},"2025-02-15").observations).toBe(58);
  expect(checkBeta({...evidence,stock:stock.slice(-12)},"2025-02-15").beta).toBeNull();
});
