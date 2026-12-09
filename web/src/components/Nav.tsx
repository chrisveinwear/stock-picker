"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";

const links = [
  { href: "/", label: "Dashboard", icon: "⬛" },
  { href: "/research", label: "Research", icon: "📋" },
  { href: "/screen", label: "Screener", icon: "🔎" },
  { href: "/entry", label: "Entry Prices", icon: "🎯" },
  { href: "/news", label: "News", icon: "📰" },
  { href: "/picks", label: "Watch List", icon: "👁" },
  { href: "/watchlist", label: "Action Alerts", icon: "🔔" },
  { href: "/portfolio", label: "Portfolio", icon: "💼" },
  { href: "/metals", label: "Metals", icon: "◆" },
  { href: "/settings", label: "Settings", icon: "⚙" },
  { href: "/refresh-status", label: "Refresh Status", icon: "↻" },
];

// Desktop: fixed-width left sidebar. Mobile (<md): a horizontally scrolling
// top bar so page content gets the full viewport width.
export default function Nav() {
  const pathname = usePathname();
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
        </Link>
      ))}
    </nav>
  );
}
