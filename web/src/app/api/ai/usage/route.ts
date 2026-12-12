import { getDb } from "@/db";
import { recentCalls, sqliteCallLog, startOfToday } from "@/lib/ai/call-log";
import { dailyCapUsd } from "@/lib/ai/gateway";
import { ladderFor, type Role } from "@/lib/ai/models";
import { CLAUDE_BINARY, claudeAvailable } from "@/lib/ai/transports/claude-cli";

const ROLES: Role[] = ["reportWriter", "newsClassifier", "commentary", "goldThesis", "filingsExtractor"];

/** Today's AI spend, recent calls, each job's model ladder and what is set up. */
export async function GET() {
  const db = getDb().$client;
  const log = sqliteCallLog(db);
  const body = {
    todaySpendUsd: log.spendSince(startOfToday()),
    dailyCapUsd: dailyCapUsd(),
    calls: recentCalls(db, 50),
    ladders: Object.fromEntries(ROLES.map(role => [role, ladderFor(role).map(p => ({ id: p.id, label: p.label }))])),
    setup: [
      { name: "Claude Code CLI", ok: claudeAvailable(), detail: claudeAvailable() ? CLAUDE_BINARY : "not found (set CLAUDE_BINARY)" },
      { name: "OpenRouter key", ok: Boolean(process.env.OPENROUTER_API_KEY), detail: process.env.OPENROUTER_API_KEY ? "set" : "OPENROUTER_API_KEY not set" },
      { name: "OpenCode paid key", ok: Boolean(process.env.OPENCODE_API_KEY), detail: process.env.OPENCODE_API_KEY ? "set" : "OPENCODE_API_KEY not set (free models still work)" },
    ],
  };
  return Response.json(body, { headers: { "Cache-Control": "no-store" } });
}
