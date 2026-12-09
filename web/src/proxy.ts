import { NextResponse, type NextRequest } from "next/server";
import { checkRequest } from "@/lib/request-guard";

/**
 * Runs before every page and API route (Next 16 "proxy", formerly middleware).
 * The rules live in lib/request-guard.ts: localhost-only Host, same-origin for
 * anything that changes data, and JSON bodies only.
 */
export function proxy(request: NextRequest) {
  const refusal = checkRequest({
    method: request.method,
    pathname: request.nextUrl.pathname,
    header: (name) => request.headers.get(name),
  });
  if (refusal) return NextResponse.json({ error: refusal.error }, { status: refusal.status });
  return NextResponse.next();
}

export const config = {
  // Everything except build assets, which carry no data.
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
