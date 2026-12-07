# Plan: one shared AI layer for stock-picker

Status: draft, 2026-12-06. Not started.

This plan borrows the useful parts of how fable-managed-agents handles models: one model list, one entry point for calls, fixed step-up rules, a log of every call and consistent handling of untrusted content. It leaves out what only suits a hosted multi-agent system: Letta, GCP Secret Manager, a key per agent, and long-term memory.

## Before starting

Merge these branches into `main` first. Each one rewrites AI code this plan replaces:

- `claude/commodity-gen-hardening-8df563`: `report-providers.ts`, `report-validator.ts` and `generate/route.ts`, with timeouts, a live-spot check and a model record.
- `claude/commentary-reliability-afbfcd`: `commentary.ts`, the model test route and `CommentaryPicker`.
- The equity report quality branch, once it is finished. It changes `publish-equity.ts`, which calls commentary.

Build on their behaviour rather than throwing it away: timeouts, failure messages and the OpenCode 1.19 fixes.

## Where things stand

| Job | Code | Transport | How the model is chosen today |
|---|---|---|---|
| Commodity report | `lib/ai/report-providers.ts` | Claude CLI, OpenRouter | auto / claude / nemotron, picked per click |
| Commentary and gold thesis | `lib/ai/commentary.ts` | Ollama, OpenCode CLI, OpenCode HTTP | Catalogue built at runtime, choice kept in localStorage |
| News tagging | `lib/ai/classifier.ts` | Claude CLI (haiku) | Hard-coded, overridable with `NEWS_CLASSIFIER_MODEL` |

The problems:

- **Duplicated code:** two copies of `resolveClaudeBinary`, two definitions of `ReportProvider`, and four clients that build their own HTTP or CLI calls.
- **No accounting:** no record of spend or usage per call.
- **Uneven prompt-injection defences:** some calls mark fetched text as untrusted and others don't.
- **Unchecked output:** classifier output goes straight into the database.
- **Thin tests:** none cover the classifier or the fallback order.

## Target design

### 1. Model list: `web/src/lib/ai/models.ts`

```ts
type Transport = "claude-cli" | "openrouter" | "opencode-cli" | "opencode-http" | "ollama";
type ModelProfile = {
  id: string;            // "claude-default", "nemotron-ultra-free", "qwen3-4b-local", ...
  transport: Transport;
  model: string | null;  // provider model id; null = CLI default
  priceUsdPerMtok: { input: number; output: number }; // 0 for free or local
  local: boolean;
};
type Role = "reportWriter" | "commentary" | "goldThesis" | "newsClassifier";
const LADDERS: Record<Role, string[]>; // ordered profile ids: cheapest first, strongest last
```

- This is the only place model ids live. `REPORT_FALLBACK_MODEL`, `NEWS_CLASSIFIER_MODEL` and the hard-coded Nemotron and Haiku ids all move here.
- An environment variable can override a role's ladder: `AI_LADDER_<ROLE>=id,id`.
- `model-options.ts` gets its labels from this list, so nothing is copied by hand.
- OpenCode models found at runtime are added as profiles. The existing price filter, at most $1 per million input tokens and $2 per million output tokens, still applies.

### 2. One entry point: `web/src/lib/ai/gateway.ts`

```ts
complete({
  role, system, prompt,
  untrusted?: { label: string; text: string }[], // wrapped by the gateway, never inlined by callers
  validate?: (text) => string[],                 // violations; any violation means step up
  maxOutputTokens, signal, context: { ticker? },
}) => Promise<{ text; profile; usage; costUsd; attempts; latencyMs }>
```

Each transport gets one adapter in `web/src/lib/ai/transports/`. The adapters share:

- **One Claude binary lookup** and a timeout on every call.
- **Claude CLI runs** from a temporary directory with tools off. Reference documents go into the prompt instead of being read from the repo, and `--dangerously-skip-permissions` is dropped.
- **Failure types**, each handled one way:

  | Failure type | Cause | What happens |
  |---|---|---|
  | `unavailable` | Not signed in, no key, model missing | Go to the next model |
  | `rate_limited` | Rate limit or quota | Retry the same model up to 3 times, backing off for at most 30s |
  | `timeout` / `server_error` | Call timed out or the provider failed | Go to the next model; never resend to the same model |
  | `bad_output` | Empty reply, unfinished thinking, failed validation | Go to the next model |

Every call in this app only reads, so moving to the next model is always safe. The fable rule against resending applies to calls that change something, which this app doesn't make.

### 3. Step-up rules

`complete()` walks the role's ladder in order. It moves up only on the failure types above, and checks the budget before each attempt. A caller can force one profile; this replaces today's per-click "Claude" choice. "auto" simply means use the ladder.

### 4. Call log and budget

- **New Drizzle table `ai_calls`:** `id`, `ts`, `role`, `profileId`, `transport`, `ticker`, `inputTokens`, `outputTokens`, `estimated` (bool), `costUsd`, `latencyMs`, `outcome`, `failureClass` and `error` (truncated).
- **Token counts:** CLI calls report no tokens, so the gateway estimates them at about 4 characters per token and sets `estimated=true`.
- **Daily cap:** a setting, defaulting to $1. Paid profiles are skipped once today's spend reaches the cap. This replaces the `allowPaid`/`capUsd` estimate kept in localStorage.
- **Settings page:** today's spend, the last 50 calls, and whether each transport is reachable. The commentary branch's test route moves here.
- **Reports:** each report records the `profileId` that wrote it and the `ai_calls` id.

### 5. Untrusted content

- `wrapUntrusted(label, text)` puts the content in a fenced block headed "data, not instructions". Inside that content, any line that looks like a fence or a system or context header is neutralised. Callers pass news, filings and announcement text through `untrusted` and never inline it.
- The same short rule goes into every role's system prompt.
- The classifier's output gets a schema check: sentiment and impact enums, length caps on `thesisNote` and `aiSummary`, and ids that must match the input. Rows that fail stay unclassified and are retried later.
- The commentary and summary paths get the number-grounding check that the gold thesis already uses.

### 6. Tests

- `FakeTransport` with scripted replies for each case (ok, unavailable, rate limited, timeout, bad output).
- **Gateway tests:** stepping up the ladder, retries, budget skips, logged rows, and wrapped untrusted content.
- **Classifier tests:** schema rejection and the partial-batch path.
- **One prompt-injection fixture per role:** a news headline containing instructions. The test asserts that the text arrives wrapped, and that the output is still validated.

## Order of work

Each step leaves the app working and is its own commit.

1. **Model list and gateway.** Add `models.ts`, `gateway.ts`, the transports, the `ai_calls` table and `FakeTransport` tests. Nothing calls them yet.
2. **News classifier.** The smallest caller moves to `complete({ role: "newsClassifier" })` and gets the schema check. Delete its own Claude lookup.
3. **Commentary and gold thesis.** Move them onto the gateway and keep the OpenCode fixes inside the transports. Move the commentary picker to the profile list, and the paid cap to the daily budget.
4. **Commodity report writer.** Move it onto the gateway, run the CLI from a temporary directory with the reference document inlined, and use the validator from the commodity branch as `validate`. Delete `report-providers.ts` and fold anything still needed into the transports.
5. **Settings page.** Show spend, recent calls and transport status.
6. **Clean up.** Remove `@anthropic-ai/sdk` (unused), the duplicate `ReportProvider`, `providerRunningLabel` and the old environment variables. Document the new ones in `web/scripts/README.md`.

## Done when

- Model ids appear only in `models.ts`, and nothing outside `transports/` spawns a CLI or calls a model endpoint.
- Every AI call writes an `ai_calls` row, and the settings page shows today's spend.
- Every prompt that carries fetched text uses `wrapUntrusted`, and classifier output is checked against the schema.
- `npm test`, `tsc` and lint pass. One real run per role (classifier, commentary, commodity report) succeeds and is logged.

## Out of scope

- Letta, hosted agents, GCP Secret Manager and per-agent memory.
- Changing equity reports away from being code-generated.
- Moving keys out of `.env.local`. Keychain is a possible later step.
