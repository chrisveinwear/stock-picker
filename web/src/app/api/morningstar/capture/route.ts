import { NextRequest, NextResponse } from "next/server";
import { decodePayload, saveCapture } from "@/lib/morningstar-capture";

export const dynamic = "force-dynamic";

/**
 * Save a Morningstar Investor capture. The browser extractor hands it over as a
 * gzip+base64url string in /morningstar/receive's URL hash; that page posts it here.
 */
export async function POST(req: NextRequest) {
  let body: { gz?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Body must be JSON." }, { status: 400 });
  }
  if (typeof body.gz !== "string" || !body.gz || body.gz.length > 3_000_000) {
    return NextResponse.json({ error: "Expected { gz } with the capture." }, { status: 400 });
  }
  let payload;
  try {
    payload = decodePayload(body.gz);
  } catch (e) {
    return NextResponse.json({ error: `Could not read the capture: ${(e as Error).message}` }, { status: 400 });
  }
  try {
    const summary = saveCapture(payload);
    return NextResponse.json({ ok: true, sentAt: payload.sentAt ?? null, ...summary });
  } catch (e) {
    return NextResponse.json({ error: `Could not save the capture: ${(e as Error).message}` }, { status: 500 });
  }
}
