import { expect, it } from "vitest";
import { checkBeta } from "./beta-check";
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
