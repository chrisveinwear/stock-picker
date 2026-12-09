import Link from "next/link";

export default function NotFound() {
  return (
    <div className="max-w-xl space-y-4 rounded-lg border border-zinc-800 p-6">
      <h1 className="text-xl font-bold">Page not found</h1>
      <p className="text-sm text-zinc-400">
        There is nothing at this address. If you followed a link to a research report, it may have been deleted or the ticker may have changed.
      </p>
      <div className="flex gap-4 text-sm">
        <Link href="/" className="text-emerald-400 hover:underline">Dashboard</Link>
        <Link href="/research" className="text-emerald-400 hover:underline">Research reports</Link>
      </div>
    </div>
  );
}
