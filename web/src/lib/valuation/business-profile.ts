import profiles from "../../../filings/business-profiles.json";

export type BusinessProfile = typeof profiles[number];
/** Point-in-time, issuer-sourced classification for listings where a vendor label is misleading. */
export function businessProfileAsOf(ticker:string, asOf:string) {
  return profiles.filter(p=>p.ticker===ticker && p.publishedAt<asOf.slice(0,10))
    .sort((a,b)=>b.publishedAt.localeCompare(a.publishedAt))[0] ?? null;
}
