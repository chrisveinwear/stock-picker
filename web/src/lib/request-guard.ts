/**
 * Request checks applied to every route by src/proxy.ts.
 *
 * The app has no login: it is a single-user tool served on the loopback
 * address. What it must refuse is a request the owner did not make — another
 * web page open in the same browser posting to localhost, or a hostile domain
 * re-pointed at 127.0.0.1 (DNS rebinding).
 *
 * 1. Every request: the Host header must name this machine.
 * 2. Requests that change something (any method except GET/HEAD/OPTIONS under
 *    /api, plus the few GET routes listed below): the browser must say the
 *    request came from this app's own pages.
 * 3. Requests with a body: the body must be declared as JSON. A cross-site
 *    HTML form cannot send that type, and route handlers only parse JSON.
 *
 * Scheduled scripts call route handlers in-process and never pass through here.
 * Pure functions only, so the rules can be tested without a server.
 */

export type GuardInput = {
  method: string;
  pathname: string;
  /** Lower-case header lookup, e.g. `name => request.headers.get(name)`. */
  header: (name: string) => string | null;
};

export type GuardRefusal = { status: 403 | 415; error: string };

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/** GET routes that change stored state and so get the same-origin check. */
const STATE_CHANGING_GETS = new Set(["/api/sharesight/exchange"]);

/** Routes that accept a file upload as the raw body, with the types they take. */
const UPLOAD_TYPES: Record<string, string[]> = {
  "/api/morningstar": [
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "text/csv",
  ],
};

/** Host name without the port, lower-cased; brackets kept on IPv6 literals. */
function hostName(host: string): string {
  const value = host.trim().toLowerCase();
  if (value.startsWith("[")) return value.slice(0, value.indexOf("]") + 1);
  return value.split(":")[0];
}

export function isLoopbackHost(host: string | null): boolean {
  if (!host) return false;
  const name = hostName(host);
  return name === "localhost" || name === "127.0.0.1" || name === "[::1]" || name.endsWith(".localhost");
}

function mediaType(contentType: string | null): string {
  return (contentType ?? "").split(";")[0].trim().toLowerCase();
}

function hasBody(header: GuardInput["header"]): boolean {
  if (header("transfer-encoding")) return true;
  const length = header("content-length");
  return length !== null && length.trim() !== "" && length.trim() !== "0";
}

/** Null when the request may proceed, otherwise the response to send. */
export function checkRequest({ method, pathname, header }: GuardInput): GuardRefusal | null {
  const host = header("host");
  if (!isLoopbackHost(host)) {
    return { status: 403, error: "This app only answers requests addressed to localhost." };
  }
  if (!pathname.startsWith("/api/")) return null;

  const verb = method.toUpperCase();
  const changesState = !SAFE_METHODS.has(verb) || STATE_CHANGING_GETS.has(pathname);
  if (!changesState) return null;

  // Browsers attach Sec-Fetch-Site to every request and Origin to every
  // non-GET request. Command-line clients send neither and are let through:
  // they already run as the owner on this machine.
  const site = header("sec-fetch-site");
  if (site && site !== "same-origin" && site !== "none") {
    return { status: 403, error: "Cross-site requests are not allowed." };
  }
  const origin = header("origin");
  if (origin !== null) {
    let originHost: string | null = null;
    try { originHost = new URL(origin).host.toLowerCase(); } catch { /* "null" or malformed */ }
    if (!originHost || originHost !== host!.trim().toLowerCase()) {
      return { status: 403, error: "Cross-site requests are not allowed." };
    }
  }

  if (!SAFE_METHODS.has(verb) && hasBody(header)) {
    const type = mediaType(header("content-type"));
    const allowed = ["application/json", ...(UPLOAD_TYPES[pathname] ?? [])];
    if (!allowed.includes(type)) {
      return { status: 415, error: `Content-Type must be ${allowed.join(" or ")}.` };
    }
  }
  return null;
}
