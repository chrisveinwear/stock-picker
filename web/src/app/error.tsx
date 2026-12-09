"use client"; // Error boundaries must be Client Components

import { useEffect } from "react";

export default function Error({
  error,
  unstable_retry,
}: {
  error: Error & { digest?: string };
  unstable_retry: () => void;
}) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <div className="max-w-xl space-y-4 rounded-lg border border-red-500/30 bg-red-500/5 p-6">
      <h1 className="text-xl font-bold">This page could not be loaded</h1>
      <p className="text-sm text-zinc-300">
        Something failed while preparing it. Your data has not been changed.
      </p>
      {error.message && (
        <pre className="overflow-x-auto whitespace-pre-wrap rounded bg-zinc-950 p-3 text-xs text-zinc-400">{error.message}</pre>
      )}
      {error.digest && <p className="text-xs text-zinc-600">Reference {error.digest} — search the server log for this to find the cause.</p>}
      <div className="flex gap-3">
        <button
          onClick={() => unstable_retry()}
          className="rounded-md bg-zinc-800 px-3 py-1.5 text-sm text-zinc-100 hover:bg-zinc-700"
        >
          Try again
        </button>
        {/* A full page load, so a broken client state is discarded too. */}
        {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
        <a href="/" className="rounded-md px-3 py-1.5 text-sm text-zinc-400 hover:text-zinc-100">Go to the dashboard</a>
      </div>
    </div>
  );
}
