import { NextResponse } from "next/server";
import { getResearchAlerts } from "@/lib/research-alerts";
import { checkAlerts } from "@/lib/alerts";

export const dynamic = "force-dynamic";

export async function POST() {
  try {
    const snapshot = await getResearchAlerts();
    const triggered = await checkAlerts(snapshot);
    return NextResponse.json({ triggered: triggered.length, alerts: triggered, snapshot });
  } catch (err) {
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
