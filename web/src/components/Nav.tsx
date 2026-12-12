"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";

const links = [
  { href: "/", label: "Dashboard", icon: "⬛" },
  { href: "/inbox", label: "Inbox", icon: "📥" },
  { href: "/digest", label: "Weekly Digest", icon: "🗓" },
  { href: "/research", label: "Research", icon: "📋" },
  { href: "/screen", label: "Screener", icon: "🔎" },
  { href: "/entry", label: "Entry Prices", icon: "🎯" },
  { href: "/morningstar", label: "Morningstar", icon: "★" },
  { href: "/news", label: "News", icon: "📰" },
  { href: "/picks", label: "Watch List", icon: "👁" },
  { href: "/watchlist", label: "Action Alerts", icon: "🔔" },
  { href: "/portfolio", label: "Portfolio", icon: "💼" },
  { href: "/metals", label: "Metals", icon: "◆" },
  { href: "/filings", label: "Company Reports", icon: "📄" },
  { href: "/settings", label: "Settings", icon: "⚙" },
  { href: "/refresh-status", label: "Refresh Status", icon: "↻" },
];

/** Unread inbox entries. Refreshed on navigation, every minute, and when the inbox page changes something. */
function useUnreadAlerts(pathname: string) {
  const [unread, setUnread] = useState(0);
  useEffect(() => {
    let cancelled = false;
    const load = () => fetch("/api/alerts/log?count=1", { cache: "no-store" })
      .then(res => res.ok ? res.json() : null)
      .then(data => { if (!cancelled && typeof data?.unread === "number") setUnread(data.unread); })
      .catch(() => {});
    void load();
    const timer = setInterval(load, 60_000);
    window.addEventListener("alert-inbox-changed", load);
    return () => { cancelled = true; clearInterval(timer); window.removeEventListener("alert-inbox-changed", load); };
  }, [pathname]);
  return unread;
}

// Desktop: fixed-width left sidebar. Mobile (<md): a horizontally scrolling
// top bar so page content gets the full viewport width.
export default function Nav() {
  const pathname = usePathname();
  const unread = useUnreadAlerts(pathname);
  return (
    <nav className="sticky top-0 z-30 flex shrink-0 items-center gap-1 overflow-x-auto border-b border-zinc-800 bg-zinc-900 px-3 py-2 md:static md:w-52 md:flex-col md:items-stretch md:overflow-visible md:border-b-0 md:border-r md:p-4">
      <div className="mr-2 shrink-0 px-1 md:mb-6 md:mr-0 md:px-2">
        <h1 className="text-sm font-bold text-zinc-100 tracking-tight">Stock Picker</h1>
        <p className="hidden text-xs text-zinc-500 mt-0.5 md:block">ASX Value Investor</p>
      </div>
      {links.map((l) => (
        <Link
          key={l.href}
          href={l.href}
          className={cn(
            "flex shrink-0 items-center gap-2 whitespace-nowrap rounded-md px-2.5 py-1.5 text-sm transition-colors md:gap-2.5 md:px-3 md:py-2",
            pathname === l.href || (l.href !== "/" && pathname.startsWith(l.href))
              ? "bg-zinc-800 text-zinc-100 font-medium"
              : "text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800/50"
          )}
        >
          <span className="text-base">{l.icon}</span>
          {l.label}
          {l.href === "/inbox" && unread > 0 && (
            <span className="ml-auto rounded-full bg-sky-500 px-1.5 py-0.5 text-[11px] font-semibold leading-none text-zinc-950"
              aria-label={`${unread} unread`}>
              {unread > 99 ? "99+" : unread}
            </span>
          )}
        </Link>
      ))}
    </nav>
  );
}
