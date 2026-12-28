import { NextResponse } from "next/server";
import { getAlertLog, dismissAlert, markAlertRead, unreadAlertCount } from "@/lib/alerts";

export const dynamic = "force-dynamic";

/** Inbox entries (dismissed ones left out) and the unread count. `?count=1` returns the count only. */
export async function GET(req: Request) {
  try {
    const unread = await unreadAlertCount();
    if (new URL(req.url).searchParams.has("count")) return NextResponse.json({ unread });
    return NextResponse.json({ entries: await getAlertLog(), unread });
  } catch (err) {
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}

/** Body: { action: "read" | "dismiss", id } for one entry, or { action, all: true } for every entry. */
export async function PATCH(req: Request) {
  try {
    const body = (await req.json().catch(() => null)) as { id?: unknown; all?: unknown; action?: unknown } | null;
    const action = body?.action ?? "dismiss";
    const id = body?.all === true ? undefined : body?.id;
    if ((action !== "read" && action !== "dismiss") || (body?.all !== true && !(Number.isInteger(id) && (id as number) > 0))) {
      return NextResponse.json({ error: "Expected an action of read or dismiss, with an id or all: true." }, { status: 400 });
    }
    if (action === "read") await markAlertRead(id as number | undefined);
    else await dismissAlert(id as number | undefined);
    return NextResponse.json({ ok: true, unread: await unreadAlertCount() });
  } catch (err) {
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
