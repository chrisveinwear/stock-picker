/** Diagnostic market regression. The discount policy still uses the reported beta. */
export const ASX_BENCHMARK = "STW.AX";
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
