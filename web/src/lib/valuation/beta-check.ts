/** 60-month market regression. Since dcf-v6 its shrunk estimate sets the discount-rate beta. */
import { MODEL_TEMPLATE } from "./model-template";
export const ASX_BENCHMARK = "STW.AX";

export type AdjustedBeta = { value: number; raw: number; weight: number; basis: "regression" | "provider" };
/**
 * A single-stock beta is a noisy estimate, so it is pulled toward the market mean of 1.
 * The regression is weighted by its own precision against the cross-sectional prior
 * (Vasicek). Without a usable regression, the provider beta takes the Blume weights.
 */
export function adjustedBeta(check: { beta: number | null; standardError: number | null } | null | undefined,
  providerBeta: number | null): AdjustedBeta | null {
  const { mean, standardDeviation } = MODEL_TEMPLATE.betaPrior;
  const prior = standardDeviation ** 2;
  if (check?.beta != null && Number.isFinite(check.beta) && check.standardError != null && Number.isFinite(check.standardError)) {
    const weight = prior / (prior + check.standardError ** 2);
    return { value: weight * check.beta + (1 - weight) * mean, raw: check.beta, weight, basis: "regression" };
  }
  if (providerBeta != null && Number.isFinite(providerBeta)) {
    const weight = 2 / 3;
    return { value: weight * providerBeta + (1 - weight) * mean, raw: providerBeta, weight, basis: "provider" };
  }
  return null;
}
export type MonthlyPrice = {month:string; adjusted:number};
export type BetaEvidence = {benchmark:string; currency:string; stock:MonthlyPrice[]; market:MonthlyPrice[]};
function ordinal(month:string) {
  const [y,m] = month.split("-").map(Number);
  return y*12 + m-1;
}
export function checkBeta(evidence: BetaEvidence | null | undefined, asOf:string) {
  const stock = new Map(evidence?.stock.map(p=>[p.month,p.adjusted]));
  const market = new Map(evidence?.market.map(p=>[p.month,p.adjusted]));
  const months = [...stock.keys()].filter(m=>/^\d{4}-(0[1-9]|1[0-2])$/.test(m) &&
    market.has(m) && ordinal(m) < ordinal(asOf.slice(0,7)) && ordinal(asOf.slice(0,7))-ordinal(m) <= 61).sort();
  const returns: {month:string; x:number; y:number}[] = [];
  for (let i=1; i<months.length; i++) {
    const a=months[i-1], b=months[i];
    if (ordinal(b)-ordinal(a)!==1) continue;
    const values = [stock.get(a),stock.get(b),market.get(a),market.get(b)];
    if (!values.every(v=>v!=null && Number.isFinite(v) && v>0)) continue;
    returns.push({month:b,x:market.get(b)!/market.get(a)!-1,y:stock.get(b)!/stock.get(a)!-1});
  }
  const n=returns.length;
  const meta={benchmark:evidence?.benchmark ?? ASX_BENCHMARK, observations:n, from:returns[0]?.month ?? null,
    through:returns.at(-1)?.month ?? null, currency:evidence?.currency ?? null};
  const unavailable={...meta,beta:null,rSquared:null,standardError:null};
  if (n<36 || !meta.through || ordinal(asOf.slice(0,7))-ordinal(meta.through)>2) return unavailable;
  const meanX=returns.reduce((sum,r)=>sum+r.x,0)/n, meanY=returns.reduce((sum,r)=>sum+r.y,0)/n;
  let xx=0,xy=0,yy=0;
  for (const r of returns) {
    const x=r.x-meanX,y=r.y-meanY;
    xx+=x*x;xy+=x*y;yy+=y*y;
  }
  if (!(xx>0 && yy>0)) return unavailable;
  const beta=xy/xx;
  return {...meta,beta,rSquared:Math.min(1,xy*xy/(xx*yy)),standardError:Math.sqrt(Math.max(0,yy-beta*xy)/(n-2)/xx)};
}
