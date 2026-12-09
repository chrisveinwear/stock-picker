"use client"; // Error boundaries must be Client Components

/**
 * Shown when the root layout itself fails, so it cannot rely on the layout's
 * styles or navigation and brings its own <html> and <body>.
 */
export default function GlobalError({
  error,
  unstable_retry,
}: {
  error: Error & { digest?: string };
  unstable_retry: () => void;
}) {
  return (
    <html lang="en">
      <body style={{ background: "#09090b", color: "#f4f4f5", fontFamily: "system-ui, sans-serif", padding: "2rem" }}>
        <title>Stock Picker — something went wrong</title>
        <h1 style={{ fontSize: "1.25rem", fontWeight: 700 }}>Stock Picker could not start this page</h1>
        <p style={{ color: "#a1a1aa", fontSize: "0.875rem" }}>Your data has not been changed.</p>
        {error.message && (
          <pre style={{ whiteSpace: "pre-wrap", color: "#a1a1aa", fontSize: "0.75rem" }}>{error.message}</pre>
        )}
        <button
          onClick={() => unstable_retry()}
          style={{ marginTop: "1rem", padding: "0.4rem 0.8rem", background: "#27272a", color: "#f4f4f5", border: 0, borderRadius: 6, cursor: "pointer" }}
        >
          Try again
        </button>
      </body>
    </html>
  );
}
