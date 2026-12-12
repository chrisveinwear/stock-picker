/**
 * Warning for headlines stored without an impact rating, worded as on the News
 * page. Client-safe (no database imports): the dashboard panel uses it.
 */
export type NewsHealthSummary = { unclassified: number; classifierError: string | null };

export function unratedNewsWarning(health: NewsHealthSummary | null | undefined): { headline: string; detail: string; signIn: boolean } | null {
  if (!health || health.unclassified <= 0) return null;
  const n = health.unclassified;
  return {
    headline: `${n} recent news item${n > 1 ? "s have" : " has"} not been rated for impact.`,
    detail: health.classifierError
      ? `Impact and thesis flags below are missing for them. The last rating attempt failed: ${health.classifierError.replace(/\.$/, "")}.`
      : "Impact and thesis flags below are missing for them until the next news refresh rates them.",
    signIn: !!health.classifierError && /signed in|login/i.test(health.classifierError),
  };
}
