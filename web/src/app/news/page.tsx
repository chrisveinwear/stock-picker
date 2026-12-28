import AnnouncementAlerts from "@/components/AnnouncementAlerts";
import { getNewsHealth, type NewsHealth } from "@/lib/news-intel";

export const dynamic = "force-dynamic";

async function readHealth(): Promise<NewsHealth | null> {
  try {
    return await getNewsHealth();
  } catch {
    return null; // the list below still loads on its own
  }
}

export default async function NewsPage() {
  const health = await readHealth();
  return (
    <div className="space-y-6 max-w-5xl">
      <div>
        <h1 className="text-2xl font-bold">News</h1>
        <p className="text-zinc-400 text-sm mt-1">
          Material ASX announcements and high-impact news across your holdings &amp; watchlist
        </p>
      </div>

      {health && health.unclassified > 0 && (
        <div role="alert" className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-4 text-sm text-amber-200">
          <p className="font-medium">
            {health.unclassified} recent news item{health.unclassified > 1 ? "s have" : " has"} not been rated for impact.
          </p>
          <p className="mt-1 text-amber-200/90">
            The list below only shows items rated high-impact or relevant to a thesis, so unrated items are missing from it.
            {health.classifierError
              ? ` The last rating attempt failed: ${health.classifierError}.`
              : " They will be rated on the next news refresh."}
          </p>
          {health.classifierError && /signed in|login/i.test(health.classifierError) && (
            <p className="mt-1 text-amber-200/90">
              Open Terminal, run <code>claude</code> and sign in, then refresh the news.
            </p>
          )}
          <details className="mt-2">
            <summary className="cursor-pointer">Show the unrated headlines</summary>
            <ul className="mt-2 space-y-1 text-zinc-300">
              {health.items.map((item) => (
                <li key={item.id}>
                  <span className="font-medium">{item.ticker.replace(".AX", "")}</span>{" · "}
                  {item.url
                    ? <a href={item.url} target="_blank" rel="noopener noreferrer" className="hover:underline">{item.title}</a>
                    : item.title}
                  {item.publishedAt && <span className="text-zinc-500"> · {item.publishedAt.slice(0, 10)}</span>}
                </li>
              ))}
              {health.unclassified > health.items.length && (
                <li className="text-zinc-500">and {health.unclassified - health.items.length} more</li>
              )}
            </ul>
          </details>
        </div>
      )}

      {/* Material announcement alerts (high-impact / thesis-relevant news) */}
      <AnnouncementAlerts />
    </div>
  );
}
