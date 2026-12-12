"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";

type Problem = { key: string; state: string; problem: string };

/**
 * App-wide warning when a scheduled job is overdue, stalled, has never run, or
 * failed on its last run. Checks on every page change and every five minutes,
 * so a tab left open still notices. Shows nothing when all is well or when the
 * check itself cannot be made.
 */
export default function StaleDataBanner() {
  const pathname = usePathname();
  const [problems, setProblems] = useState<Problem[]>([]);

  useEffect(() => {
    let cancelled = false;
    const check = async () => {
      try {
        const res = await fetch("/api/refresh-status", { cache: "no-store" });
        if (!res.ok) return;
        const data = (await res.json()) as { problems?: Problem[] };
        if (!cancelled) setProblems(data.problems ?? []);
      } catch { /* server restarting — keep the last known state */ }
    };
    check();
    const timer = setInterval(check, 5 * 60_000);
    return () => { cancelled = true; clearInterval(timer); };
  }, [pathname]);

  if (!problems.length || pathname.startsWith("/refresh-status")) return null;
  const neverInstalled = problems.every((p) => p.state === "never" || p.state === "unscheduled");

  return (
    <div role="alert" className="mb-4 rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm text-amber-200">
      <p className="font-medium">
        {neverInstalled
          ? "Automatic refresh is not set up — the figures here only change when you refresh by hand."
          : "Some data may be out of date."}
      </p>
      {problems.some((p) => p.state !== "never") && (
        <ul className="mt-1 list-disc space-y-0.5 pl-5 text-amber-200/90">
          {problems.map((p) => <li key={p.key}>{p.problem}.</li>)}
        </ul>
      )}
      <Link href="/refresh-status" className="mt-1 inline-block underline underline-offset-2 hover:text-amber-100">
        {neverInstalled ? "How to turn it on" : "See what ran and what failed"}
      </Link>
    </div>
  );
}
