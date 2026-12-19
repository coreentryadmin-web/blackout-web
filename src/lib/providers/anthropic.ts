import Anthropic from "@anthropic-ai/sdk";
import type {
  ContentBlock,
  MessageCreateParamsNonStreaming,
  MessageCreateParams,
  MessageParam,
  OutputConfig,
  Tool,
  ToolUseBlock,
} from "@anthropic-ai/sdk/resources/messages/messages";
import { recordApiCall } from "@/lib/api-telemetry";
import { SpendTracker, type AnthropicUsage, type SpendRecord } from "@/lib/ai-spend";
import {
  aiSpendKey,
  aiSpendAlertThresholdUsd,
  aiSpendKillSwitchUsd,
  aiSpendLocalBackstopFrac,
  isOverAiSpendCeiling,
  isOverAiSpendLocalBackstop,
  spendThresholdJustCrossed,
  AI_SPEND_INCR_LUA,
  AI_SPEND_HEADROOM_LUA,
  secondsUntilEtMidnight,
} from "@/lib/ai-spend-ledger";
import { getUwCacheRedis } from "@/lib/providers/uw-shared-cache";
import { notifyOpsDiscord } from "@/features/spx/lib/spx-play-notify";
import { claudeEnabled, largoClaudeEnabled } from "@/lib/ai-env";
import { MAX_TOOL_RESULT_CHARS } from "./tool-result-cap";

export type AnthropicAiGate = "global" | "largo";

function anthropicGateOpen(gate: AnthropicAiGate | undefined): boolean {
  if (gate === "largo") return largoClaudeEnabled();
  return claudeEnabled();
}

// Per-process daily AI-spend tripwire. It survives Redis loss, so it is kept as the
// FALLBACK alerter (used only when the cross-replica ledger below is unreachable). The
// per-process multi-replica caveat is documented in ai-spend.ts.
const spendTracker = new SpendTracker({
  thresholdUsd: aiSpendAlertThresholdUsd(),
});

/**
 * This process's own Anthropic spend (USD) for the active ET day. Exported so OTHER spend gates
 * (e.g. the Largo route kill-switch) can share ONE per-process accumulator instead of starting a
 * second, divergent one. Used as the FAIL-CLOSED local backstop when the shared Redis ledger is
 * unreachable. Resets automatically on the ET day rollover (see SpendTracker).
 */
export function currentProcessAiSpendUsd(): number {
  return spendTracker.currentTotal;
}

// Minimal Redis surface needed for the org-wide ledger. getUwCacheRedis returns a narrower
// type; cast to this so we can call eval/get, which ioredis supports at runtime (same cast
// approach as the Largo gate in largo/query/route.ts).
type SpendRedis = {
  get(key: string): Promise<string | null>;
  eval(script: string, numKeys: number, ...args: (string | number)[]): Promise<unknown>;
} | null;

/** Fire one ops-Discord alert describing a threshold crossing. `orgWide` distinguishes the
 *  authoritative cross-replica total from the degraded per-process fallback in the message. */
function fireSpendAlert(a: { day: string; total: number; threshold: number; orgWide: boolean }): void {
  if (!Number.isFinite(a.total) || !Number.isFinite(a.threshold)) return;
  const scope = a.orgWide
    ? "ORG-WIDE total (cross-replica Redis ledger)"
    : "per-process only — Redis ledger unavailable, true org-wide total is higher";
  void notifyOpsDiscord({
    title: "AI spend threshold crossed",
    body:
      `Anthropic spend for ET day ${a.day} reached $${a.total.toFixed(2)} ` +
      `(threshold $${a.threshold.toFixed(2)}). Scope: ${scope}.`,
    severity: "warning",
  });
}

/**
 * Cross-replica spend accounting. Atomically INCRBYFLOATs the org-wide daily counter in shared
 * Redis and alerts ONCE when the org total crosses the threshold (the atomic increment makes
 * "just crossed" cluster-unique — no flag needed). If Redis is unreachable, falls back to the
 * per-process tripwire's crossing so an alert can still fire (under-counting true org spend).
 * Best-effort throughout: never throws into the AI path.
 */
async function recordOrgSpend(localRec: SpendRecord): Promise<void> {
  const added = localRec.added;
  if (!(added > 0)) return; // unknown model / zero usage — nothing to record

  let redis: SpendRedis = null;
  try {
    redis = (await getUwCacheRedis()) as SpendRedis;
  } catch {
    redis = null;
  }

  // Redis unavailable: the per-process tripwire is the only signal we have.
  if (!redis) {
    if (localRec.thresholdJustCrossed) {
      fireSpendAlert({ day: localRec.day, total: localRec.dayTotal, threshold: localRec.threshold, orgWide: false });
    }
    return;
  }

  try {
    // Format to micro-dollar precision: avoids INCRBYFLOAT rejecting JS scientific notation
    // (e.g. "3e-7") for tiny costs, and keeps the crossing math consistent with what Redis stored.
    const addedStr = added.toFixed(6);
    const addedNum = Number(addedStr);
    const newTotal = Number(
      await redis.eval(AI_SPEND_INCR_LUA, 1, aiSpendKey(), addedStr, secondsUntilEtMidnight())
    );
    const threshold = aiSpendAlertThresholdUsd();
    if (spendThresholdJustCrossed(newTotal, addedNum, threshold)) {
      fireSpendAlert({ day: localRec.day, total: newTotal, threshold, orgWide: true });
    }
  } catch {
    // Redis write failed mid-flight — fall back to the per-process crossing if it fired.
    if (localRec.thresholdJustCrossed) {
      fireSpendAlert({ day: localRec.day, total: localRec.dayTotal, threshold: localRec.threshold, orgWide: false });
    }
  }
}

/**
 * Fire-and-forget spend accounting. MUST NOT add latency to the AI path: no await, no throw.
 * Always advances the per-process tripwire (cheap, sync) — its crossing is consumed only as the
 * Redis-down fallback inside recordOrgSpend, so there is no double-alert when Redis is healthy.
 * No-ops when usage is missing or the model is unknown (estimateCostUsd returns null).
 */
/**
 * Cache-effectiveness log line.
 *
 * Prompt caching is invisible without this: a misplaced breakpoint costs 1.25x on every request and
 * looks EXACTLY like a working cache from the outside — same answers, same latency, a bigger bill.
 * The hit rate is the only thing that distinguishes them, so it is logged whenever caching is in
 * play. Never logs prompt content, only counts.
 */
function logCacheUsage(label: string, usage: AnthropicUsage | null | undefined): void {
  if (!usage) return;
  const read = usage.cache_read_input_tokens ?? 0;
  const write = usage.cache_creation_input_tokens ?? 0;
  if (read === 0 && write === 0) return; // caching not in play — stay quiet
  const fresh = usage.input_tokens ?? 0;
  const total = read + write + fresh;
  const hitPct = total > 0 ? Math.round((read / total) * 100) : 0;
  console.info(
    `[anthropic] ${label} cache: read=${read} write=${write} fresh=${fresh} hit=${hitPct}%`
  );
}

function trackSpend(model: string, usage: AnthropicUsage | null | undefined): void {
  let rec: SpendRecord;
  try {
    rec = spendTracker.record(model, usage);
  } catch {
    return; // spend telemetry is best-effort — never throw into the AI path
  }
  void recordOrgSpend(rec).catch(() => {
    /* best-effort: a failed ledger write must never surface in the AI path */
  });
}

/** Client-level retry budget passed to the Anthropic SDK. The SDK retries
 *  internally, so a single client.messages.create() call may make up to
 *  DEFAULT_MAX_RETRIES + 1 HTTP attempts. Telemetry max_attempts is derived
 *  from this so the dashboard reflects the real retry budget (P3 fix). */
const DEFAULT_MAX_RETRIES = 3;
const DEFAULT_MODEL = "claude-sonnet-4-6";
/** Default Largo tool-loop model — Sonnet 5 for synthesis quality on multi-tool desk reads. */
export const LARGO_MODEL = "claude-sonnet-5";
/** Optional escalation tier for future compound / deep tool loops (not wired by default). */
export const LARGO_ESCALATION_MODEL = "claude-sonnet-4-6";
export const COMMENTARY_MODEL = "claude-haiku-4-5";
const TEMPERATURE = 0.3;
// Re-exported, not redeclared: the value moved to a dependency-free module so `tool-guard.ts` can
// read it without pulling this file's SDK/telemetry/Redis/Discord graph in behind it. Imported as
// well as re-exported because the tool loop below uses it directly. Every existing
// `import { MAX_TOOL_RESULT_CHARS } from "@/lib/providers/anthropic"` keeps working unchanged.
export { MAX_TOOL_RESULT_CHARS };

export type AnthropicSystemBlock = {
  type: "text";
  text: string;
  cache_control?: { type: "ephemeral" };
};

export type AnthropicSystem = string | AnthropicSystemBlock[];

/**
 * Conservative cache-eligibility floor for AUTO-detected system caching (chars).
 *
 * Prompt caching is a prefix match and only kicks in above a model-specific MINIMUM cacheable
 * prefix: 2,048 tokens for sonnet-4.6, 4,096 tokens for haiku-4.5 (per the claude-api prompt-caching
 * reference). Below the minimum the API SILENTLY refuses to cache — you pay the ~1.25× cache-WRITE
 * premium with zero reads, a net loss. anthropicText doesn't know the model's family for sure (it can
 * be overridden by ANTHROPIC_MODEL env), so the auto path uses the HIGHER (haiku) bar so it never
 * arms caching on a system that's too small to cache on the cheapest model. At ~4 chars/token (the
 * audit's own estimate, docs/audit/13-CLAUDE-COST.md) 4,096 tok ≈ 16,384 chars. An explicit
 * cacheSystem:true bypasses this — the caller owns its model/size and may target the 2,048 sonnet bar.
 */
const SYSTEM_CACHE_AUTODETECT_MIN_CHARS = 16_384;

/**
 * Normalize a system prompt into a single cacheable text block carrying cache_control:ephemeral.
 * Returns the input unchanged when caching shouldn't apply, so this is safe to call unconditionally.
 *
 * Caching applies when EITHER the caller opts in (`force`) OR the system is large enough that the
 * auto-detect floor is cleared. A string system becomes one block; a pre-built block array gets the
 * marker on its LAST block (render order is tools→system→messages, and a marker on the last system
 * block caches the whole tools+system prefix — the standard placement). If a block already carries a
 * cache_control marker we leave the array as-is (the caller placed its own breakpoints intentionally).
 */
function applySystemCache(system: AnthropicSystem, force: boolean): AnthropicSystem {
  if (typeof system === "string") {
    const text = system.trim();
    if (!text) return text;
    const eligible = force || text.length >= SYSTEM_CACHE_AUTODETECT_MIN_CHARS;
    if (!eligible) return text;
    return [{ type: "text", text, cache_control: { type: "ephemeral" } }];
  }

  if (system.length === 0) return system;
  // Respect caller-placed breakpoints — don't second-guess explicit placement.
  if (system.some((b) => b.cache_control)) return system;

  const totalChars = system.reduce((n, b) => n + (b.text?.length ?? 0), 0);
  const eligible = force || totalChars >= SYSTEM_CACHE_AUTODETECT_MIN_CHARS;
  if (!eligible) return system;

  return system.map((b, i) =>
    i === system.length - 1 ? { ...b, cache_control: { type: "ephemeral" } } : b
  );
}

export function anthropicConfigured(): boolean {
  return Boolean(process.env.ANTHROPIC_API_KEY?.trim());
}

function getClient(): Anthropic | null {
  const key = process.env.ANTHROPIC_API_KEY?.trim();
  if (!key) return null;
  return new Anthropic({ apiKey: key, maxRetries: DEFAULT_MAX_RETRIES, timeout: 20_000 });
}

function resolveModel(explicit?: string): string {
  return explicit?.trim() || process.env.ANTHROPIC_MODEL?.trim() || DEFAULT_MODEL;
}

/**
 * Sampling params (temperature / top_p / top_k) return a 400 on Opus 4.7+, Opus 5, Sonnet 5 and the
 * Fable family. Sonnet 4.6 / Sonnet 4.5 / Haiku 4.5 still accept them.
 *
 * This is not just an ANTHROPIC_MODEL-override concern any more: LARGO_MODEL is now
 * `claude-sonnet-5`, so the Largo tool loop hits this on EVERY call. The 5-family match must stay
 * anchored on the `-5` immediately after the family name — `claude-sonnet-4-5` is a 4.x model that
 * still accepts temperature, and a looser pattern would silently strip it there.
 */
export function modelRejectsSamplingParams(model: string): boolean {
  return /claude-(?:opus|sonnet)-5|claude-opus-4-(?:[7-9]|\d\d)|claude-fable/i.test(model);
}

/**
 * Whether the tool loop should retry the FIRST round on the escalation model after the primary
 * model's create/stream threw.
 *
 * WHY THIS EXISTS (#2582). Every Largo turn ran on `LARGO_MODEL` (`claude-sonnet-5`). When that one
 * model degrades — a `529 overloaded`, a `429` after retries, a request timeout — round 0's create
 * throws, the loop's catch has no accumulated assistant text yet, and it returns `null`, which the
 * caller renders as "I couldn't pull enough live data". `LARGO_ESCALATION_MODEL` (`claude-sonnet-4-6`)
 * was defined for exactly this and never wired to the failure path. Retrying round 0 once on it lets
 * Largo ride out a single-model outage instead of telling every member the desk has no data.
 *
 * Deliberately NARROW: round 0 only (a mid-loop swap would hand the escalation model a partial
 * transcript), once per turn, and only when the escalation model actually differs from the one that
 * just failed (else the retry re-hits the same outage). It is a GENERAL resilience guard — correct
 * for any transient primary-model failure, not tied to one confirmed root cause; on a non-transient
 * fault (a 400, an auth/spend error) both models fail and it costs one extra call, never a wrong
 * answer.
 */
export function shouldFallBackToEscalationModel(input: {
  round: number;
  alreadyTried: boolean;
  activeModel: string;
  escalationModel: string | null | undefined;
}): boolean {
  return (
    input.round === 0 &&
    !input.alreadyTried &&
    !!input.escalationModel &&
    input.escalationModel !== input.activeModel
  );
}

async function withTelemetry<T>(
  endpointKey: string,
  fn: () => Promise<T>,
  // Configured SDK retry budget for this call; max_attempts = maxRetries + 1.
  // The SDK retries internally within fn(), so we observe only the final
  // outcome and cannot know which attempt succeeded — attempt stays 1, but
  // max_attempts now reflects the real budget instead of a hardcoded 1.
  maxRetries: number = DEFAULT_MAX_RETRIES
): Promise<T> {
  const maxAttempts = maxRetries + 1;
  const start = Date.now();
  try {
    const result = await fn();
    recordApiCall({
      provider: "anthropic",
      endpoint: endpointKey,
      method: "POST",
      status: 200,
      ok: true,
      latency_ms: Date.now() - start,
      error: null,
      correlation_id: `anthropic-${Date.now()}`,
      attempt: 1,
      max_attempts: maxAttempts,
      phase: "success",
      request_url: "https://api.anthropic.com/v1/messages",
      request_body: null,
      response_snippet: null,
      rate_limited: false,
      headers_sent: [],
    });
    return result;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const status =
      err instanceof Anthropic.APIError ? err.status ?? null : null;
    recordApiCall({
      provider: "anthropic",
      endpoint: endpointKey,
      method: "POST",
      status,
      ok: false,
      latency_ms: Date.now() - start,
      error: message.slice(0, 200),
      correlation_id: `anthropic-${Date.now()}`,
      attempt: maxAttempts,
      max_attempts: maxAttempts,
      phase: "failure",
      request_url: "https://api.anthropic.com/v1/messages",
      request_body: null,
      response_snippet: null,
      rate_limited: status === 429,
      headers_sent: [],
    });
    console.error("[anthropic]", status ?? "error", message);
    throw err;
  }
}


function extractTextFromBlocks(content: Array<{ type: string; text?: string }>): string {
  return content
    .filter((b): b is { type: "text"; text: string } => b.type === "text" && typeof b.text === "string")
    .map((b) => b.text)
    .join("\n")
    .trim();
}

/**
 * Best real answer written so far, for the loop's four early-exit paths (spend ceiling, wall-clock
 * budget, round-create failure, final-synthesis failure).
 *
 * SKIPS ROUNDS THAT ENDED IN TOOL CALLS. An assistant message carrying a `tool_use` block was the
 * model narrating its plan — "Let me pull the SPX GEX heatmap and check the flip" — not answering.
 * Returning that to a member is worse than returning nothing: the fallback at least says the turn
 * did not finish, whereas narration LOOKS like an answer and contains no read at all.
 *
 * The codebase already knew this in one place and not here. The streaming path emits `answer_reset`
 * for exactly this case, documented as "a round ended in tool calls, meaning what it streamed was
 * the model narrating its plan rather than answering" — the same distinction, enforced for the
 * streamed text but not for the value the loop returns. All four exits shared the gap, so the guard
 * belongs in the extractor rather than at any one call site.
 *
 * A message with tool calls is never a finished answer by construction: had it been, the loop would
 * have stopped there instead of running the tools.
 */
export function extractTextFromLastAssistant(messages: AnthropicMessage[]): string | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role !== "assistant") continue;
    const content = messages[i].content;
    if (typeof content === "string") {
      const trimmed = content.trim();
      if (trimmed) return trimmed;
      continue;
    }
    if (Array.isArray(content)) {
      const blocks = content as Array<{ type: string; text?: string }>;
      if (blocks.some((b) => b?.type === "tool_use")) continue;
      const text = extractTextFromBlocks(blocks);
      if (text) return text;
    }
  }
  return null;
}

/** Sentinel returned by {@link raceToolRoundAgainstBudget} when the round's own wall-clock budget
 *  ran out before its tool fan-out settled. A unique symbol rather than `null`/`undefined` so it can
 *  never collide with a real (possibly falsy) tool result. */
export const TOOL_ROUND_BUDGET_EXCEEDED = Symbol("tool-round-budget-exceeded");

/**
 * Races a round's in-flight tool fan-out against the time left in the loop's wall-clock budget.
 *
 * WHY THIS EXISTS. The between-round budget check (below, in `anthropicToolLoop`) only runs BEFORE a
 * round's `create`/`stream` call starts — nothing previously re-checked the clock while that round's
 * OWN `Promise.all(toolCalls.map(...))` was in flight. If one tool call inside it stalled (queued
 * behind the UW rate limiter, a slow Polygon chain fetch, a cold GEX matrix rebuild), the entire
 * round — and therefore the loop — blocked until that call's own worst-case ceiling resolved,
 * regardless of how much loop budget remained. Measured live (2026-10-18, 11:36-12:09 UTC): 85 Deep
 * turns, mean total_ms ~47000, worst 121197ms against a 75000ms loop budget — up to +41000ms past the
 * wall it was supposed to enforce, correlated with UW queue_wait_ms up to 18428ms.
 *
 * Pure and SDK-free so it is unit-testable without mocking the Anthropic client (same reason
 * `shouldFallBackToEscalationModel`/`extractTextFromLastAssistant` above are factored out — `getClient()`
 * is not dependency-injected).
 *
 * `remainingMs` is clamped to >=0: a budget that has already been exhausted by the time this round's
 * tools start must resolve to the sentinel immediately, not wait out a negative delay.
 */
export async function raceToolRoundAgainstBudget<T>(
  toolsPromise: Promise<T>,
  remainingMs: number
): Promise<T | typeof TOOL_ROUND_BUDGET_EXCEEDED> {
  return Promise.race([
    toolsPromise,
    new Promise<typeof TOOL_ROUND_BUDGET_EXCEEDED>((resolve) => {
      setTimeout(() => resolve(TOOL_ROUND_BUDGET_EXCEEDED), Math.max(0, remainingMs));
    }),
  ]);
}

/**
 * Org-wide hard AI-spend kill-switch, shared by EVERY Anthropic surface — not just Largo (audit S-5;
 * previously only largo/query checked it, so SPX commentary, GEX explain, NW narrative, NH critic etc.
 * spent ungated). OPT-IN: a fast no-op when DAILY_AI_SPEND_KILL_USD is unset.
 *
 * FAILS CLOSED on Redis loss (audit #5/#6): a Redis blip is exactly when a runaway Claude loop is most
 * dangerous, so we must NOT lift the ceiling. When the shared ledger is unreachable we fall back to a
 * conservative per-process backstop (this replica's own daily spend vs frac × ceiling) instead of
 * no-op'ing to "allow". When Redis is UP the authoritative cross-replica total is used unchanged.
 */
/** Exported so the Largo caller can distinguish a SPEND-CEILING stop from a data gap when the tool
 *  loop returns null. anthropicToolLoop returns a bare `null` for THREE different reasons — gate
 *  closed, no client, ceiling tripped (loop entry) plus a mid-loop ceiling trip — and the caller
 *  otherwise renders all of them as "couldn't pull enough live data". The route's pre-flight gate
 *  (isLargoKillSwitchTripped) already emits an honest 503, but the ledger can cross the ceiling
 *  AFTER that pre-flight check passes (trackSpend writes the shared ledger every round, across all
 *  replicas), so a request that got past the gate can still stop on the ceiling mid-flight and land
 *  on the bare null. The caller re-reads this to swap in the honest "temporarily paused" message.
 *  Same predicate the loop itself uses, so the message can never claim a pause the loop did not act on. */
export async function isAiSpendCeilingTripped(): Promise<boolean> {
  const ceiling = aiSpendKillSwitchUsd();
  if (ceiling == null) return false; // kill-switch not armed (OPT-IN)
  const localBackstopTripped = () =>
    isOverAiSpendLocalBackstop(spendTracker.currentTotal, ceiling, aiSpendLocalBackstopFrac());
  try {
    const redis = (await getUwCacheRedis()) as SpendRedis;
    if (!redis) return localBackstopTripped(); // Redis down → fail CLOSED to the local backstop
    const headroom = await redis.eval(AI_SPEND_HEADROOM_LUA, 1, aiSpendKey(), String(ceiling));
    if (Number(headroom) === 0) return true;
    const raw = await redis.get(aiSpendKey());
    return isOverAiSpendCeiling(Number(raw ?? 0), ceiling);
  } catch {
    return localBackstopTripped(); // Redis error → fail CLOSED to the local backstop
  }
}

export async function anthropicText(
  prompt: string,
  maxTokens = 600,
  system?: AnthropicSystem,
  options?: {
    output_config?: OutputConfig;
    temperature?: number;
    model?: string;
    /** Per-request timeout override (ms). The client default is 20s, too tight for
     *  large generations (e.g. the 3000-token desk commentary). */
    timeoutMs?: number;
    /** Per-request retry override. Client default is 3; lower it for big calls so a
     *  slow generation doesn't retry 3× and stack to ~60s before failing. */
    maxRetries?: number;
    /**
     * Opt in to prompt-caching the SYSTEM block. When set, the system is sent as a single block
     * carrying cache_control:{type:'ephemeral'} so a stable preamble is billed at ~0.1× on repeat
     * calls instead of full input price. PURELY ADDITIVE — default (undefined/false) preserves the
     * exact prior behavior. Even without this flag, a system that clears the auto-detect floor
     * (~16K chars, the haiku 4,096-tok minimum) is cached automatically. Only worth setting when the
     * system is the large, STABLE part of the prompt and the volatile data lives in the user message
     * — caching a system smaller than the model's minimum cacheable prefix is a silent no-op (and a
     * tiny cache-write loss); see SYSTEM_CACHE_AUTODETECT_MIN_CHARS.
     */
    cacheSystem?: boolean;
    /** When "largo", uses largoClaudeEnabled() so staging Largo can call Claude without STAGING_CLAUDE=1. */
    aiGate?: AnthropicAiGate;
  }
): Promise<string | null> {
  if (!anthropicGateOpen(options?.aiGate)) return null;
  const client = getClient();
  if (!client) return null;
  if (await isAiSpendCeilingTripped()) {
    console.warn("[anthropic] daily AI spend ceiling reached — skipping anthropic-text");
    return null;
  }

  const model = resolveModel(options?.model);
  const body: MessageCreateParamsNonStreaming = {
    model,
    max_tokens: maxTokens,
    messages: [{ role: "user", content: prompt }],
  };
  if (!modelRejectsSamplingParams(model)) {
    body.temperature = options?.temperature ?? TEMPERATURE;
  }
  if (system) {
    // applySystemCache trims a string system and, when caching applies (explicit opt-in OR the
    // auto-detect size floor), wraps it as a single cache_control:ephemeral block. When it doesn't
    // apply it returns the (trimmed) value unchanged, so default behavior is byte-identical to before.
    body.system = applySystemCache(system, options?.cacheSystem === true);
  }
  if (options?.output_config) {
    body.output_config = options.output_config;
  }

  const reqOpts: { timeout?: number; maxRetries?: number } = {};
  if (options?.timeoutMs != null) reqOpts.timeout = options.timeoutMs;
  if (options?.maxRetries != null) reqOpts.maxRetries = options.maxRetries;

  try {
    const data = await withTelemetry(
      "anthropic-text",
      () => client.messages.create(body, reqOpts),
      options?.maxRetries ?? DEFAULT_MAX_RETRIES
    );
    trackSpend(model, data.usage);
    const block = data.content.find((c) => c.type === "text");
    return block?.type === "text" ? block.text.trim() || null : null;
  } catch {
    return null;
  }
}

/**
 * One image + one text prompt → text answer. Same gate, client, spend ceiling and telemetry as
 * anthropicText; used for reading screenshots (e.g. P&L posts for NETWORK trader cards).
 */
export async function anthropicVision(
  image: { base64: string; mediaType: "image/jpeg" | "image/png" | "image/webp" | "image/gif" },
  prompt: string,
  maxTokens = 300,
  options?: { model?: string; system?: string; timeoutMs?: number; maxRetries?: number }
): Promise<string | null> {
  if (!anthropicGateOpen(undefined)) return null;
  const client = getClient();
  if (!client) return null;
  if (await isAiSpendCeilingTripped()) {
    console.warn("[anthropic] daily AI spend ceiling reached — skipping anthropic-vision");
    return null;
  }
  const model = resolveModel(options?.model);
  const body: MessageCreateParamsNonStreaming = {
    model,
    max_tokens: maxTokens,
    messages: [
      {
        role: "user",
        content: [
          { type: "image", source: { type: "base64", media_type: image.mediaType, data: image.base64 } },
          { type: "text", text: prompt },
        ],
      },
    ],
  };
  if (options?.system) body.system = options.system;
  const reqOpts: { timeout?: number; maxRetries?: number } = {};
  if (options?.timeoutMs != null) reqOpts.timeout = options.timeoutMs;
  if (options?.maxRetries != null) reqOpts.maxRetries = options.maxRetries;
  try {
    const data = await withTelemetry(
      "anthropic-vision",
      () => client.messages.create(body, reqOpts),
      options?.maxRetries ?? DEFAULT_MAX_RETRIES
    );
    trackSpend(model, data.usage);
    const block = data.content.find((c) => c.type === "text");
    return block?.type === "text" ? block.text.trim() || null : null;
  } catch {
    return null;
  }
}

export type AnthropicToolDef = {
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
};

type AnthropicContentBlock = Record<string, unknown>;
export type AnthropicMessage = { role: string; content: string | AnthropicContentBlock[] };

export type AnthropicToolLoopEvent =
  | { type: "token"; text: string }
  | { type: "tool_start"; name: string }
  /**
   * The text streamed so far was NOT the answer — discard it and start over.
   *
   * Tokens stream from EVERY round, and a round that ends in `tool_use` was the model narrating
   * its plan ("Let me check the SPX structure first…"), not answering. A consumer that simply
   * concatenates every token renders that planning chatter glued to the front of the real answer,
   * which looks like the model talking to itself in the member's chat window.
   *
   * Emitted after the round's text, before its tools run, so a progressive consumer can clear its
   * buffer at exactly the right moment.
   */
  | { type: "answer_reset" };

/**
 * Why the tool loop stopped.
 *
 * WHY THIS EXISTS. `anthropicToolLoop` returns `string | null`, and EIGHT structurally different
 * outcomes collapse into that one `null`: the AI gate is closed, there is no API key, the spend
 * ceiling tripped, a model call threw, the model returned an empty round, the wall-clock budget
 * ran out, or rounds ran out and the synthesis pass produced nothing. The caller cannot tell them
 * apart, so `classifyEmptyAnswer` guessed from elapsed time and defaulted to "no data" — and a
 * member was told *"I couldn't pull enough live data"* for every one of them.
 *
 * That is not hypothetical. On 2026-08-22 every round-0 call was failing with an HTTP 400
 * *"Your credit balance is too low to access the Anthropic API"*, and for a full day Largo told
 * everyone who asked that it could not pull enough live data — a billing failure narrated as a
 * data gap, on a desk whose data was fine. It cost three lanes a day of investigation, because the
 * one thing the answer could not say was what had actually happened.
 *
 * Reported through a callback rather than by widening the return type: the reason is diagnostic
 * metadata about the turn, not part of the answer, and every existing caller keeps compiling and
 * behaving identically if it does not ask.
 */
export type ToolLoopStopReason =
  /** Text was produced — the normal path. */
  | "answered"
  /** `anthropicGateOpen` said no: Claude is disabled in this environment. */
  | "ai_disabled"
  /** No client — `ANTHROPIC_API_KEY` is missing or empty. */
  | "not_configured"
  /** The daily AI-spend ceiling was tripped (pre-flight or mid-loop). */
  | "spend_ceiling"
  /** A model create/stream threw after retries — including the escalation retry. UPSTREAM, ours to
   *  report and not to blame on the data. `detail` carries the provider message for the LOG ONLY;
   *  it is never shown to a member (it can name billing state). */
  | "upstream_error"
  /** The model returned a round with no tool calls and no text. */
  | "empty_round"
  /** The loop's wall-clock budget ran out between rounds. */
  | "loop_budget"
  /** `maxRounds` exhausted and the final synthesis pass produced nothing usable. */
  | "max_rounds";

export async function anthropicToolLoop(params: {
  system: AnthropicSystem;
  tools: AnthropicToolDef[];
  messages: AnthropicMessage[];
  model?: string;
  maxTokens?: number;
  maxRounds?: number;
  temperature?: number;
  /** Per-request timeout override (ms) applied to EVERY round + the final synthesis pass. The SDK
   *  client default is 20s — too tight for a Largo round that fans out heavy tool calls. Defaults
   *  to 60s here. (#77 hardening E / LARGO timeout gap.) */
  timeoutMs?: number;
  /**
   * WALL-CLOCK budget for the WHOLE loop, across every round.
   *
   * `timeoutMs` is PER REQUEST — its own comment says so ("a single slow round can't hang on the
   * 20s client default"). It has never bounded the loop. With `maxRounds: 10` a Deep dive turn is
   * therefore unbounded in practice: ten rounds, each individually inside the per-round cap, add up
   * with nothing stopping them. Measured on prod 2026-08-20: 81.7s, 89.8s and 98.3s turns, against
   * what everyone had been reading as a "75s timeout".
   *
   * The ALB in front of this has a 120s idle timeout, so an unbounded loop does not degrade into a
   * slow answer — it degrades into a dropped connection.
   *
   * Omitted or 0 keeps the previous unbounded behaviour, so no existing caller changes.
   */
  loopBudgetMs?: number;
  /** Per-request retry override threaded into every round. Defaults to 1 so a slow round doesn't
   *  retry 3× and stack into a multi-minute hang before falling back. */
  maxRetries?: number;
  /** Opt in to prompt-caching the system block — same semantics as `cacheSystem` in anthropicText.
   *  When true, `applySystemCache` wraps the system as a cache_control:ephemeral block so repeat
   *  Largo calls with the same system prompt (same tools+context) hit the 5-minute cache and save
   *  ~50% on system-prompt tokens. Force=true bypasses the auto-detect char floor (the Largo system
   *  is Sonnet-sized — 2,048 tok minimum, not the conservative haiku 4,096 floor). */
  cacheSystem?: boolean;
  runTool: (name: string, input: Record<string, unknown>) => Promise<unknown>;
  onEvent?: (event: AnthropicToolLoopEvent) => void;
  /** When "largo", uses largoClaudeEnabled() so staging Largo can call Claude without STAGING_CLAUDE=1. */
  aiGate?: AnthropicAiGate;
  /** Called EXACTLY ONCE with the reason this loop stopped, immediately before it returns. Optional
   *  so existing callers are untouched; see ToolLoopStopReason for why a bare `null` was not enough. */
  onStop?: (stop: { reason: ToolLoopStopReason; detail?: string }) => void;
}): Promise<string | null> {
  // Fires the callback once and passes the value straight through, so every `return` in this
  // function reports a reason by construction. A `return` that forgets to go through `stop()` is
  // the bug this wrapper exists to make hard: there are nine of them and they are far apart.
  let stopped = false;
  const stop = <T,>(reason: ToolLoopStopReason, value: T, detail?: string): T => {
    if (!stopped) {
      stopped = true;
      try {
        params.onStop?.({ reason, ...(detail ? { detail } : {}) });
      } catch {
        /* a diagnostic callback must never change the turn's outcome */
      }
    }
    return value;
  };
  if (!anthropicGateOpen(params.aiGate)) return stop("ai_disabled", null);
  const client = getClient();
  if (!client) return stop("not_configured", null);
  if (await isAiSpendCeilingTripped()) {
    console.warn("[anthropic] daily AI spend ceiling reached — skipping anthropic tool loop");
    return stop("spend_ceiling", null);
  }

  const model = resolveModel(params.model);
  // The model actually used this round. Swapped to LARGO_ESCALATION_MODEL once, on a round-0
  // failure, so a single-model outage (e.g. sonnet-5 529) degrades to a working peer instead of the
  // empty-answer fallback. See shouldFallBackToEscalationModel. (#2582)
  let activeModel = model;
  let escalationTried = false;
  const maxTokens = params.maxTokens ?? 4096;
  const maxRounds = params.maxRounds ?? 12;
  const loopTemperature = params.temperature ?? TEMPERATURE;

  // Per-request options threaded into EVERY round create/stream + the final synthesis pass, so a
  // single slow round can't hang on the 20s client default × 3 retries. Defaults: 60s timeout, 1
  // retry. (#77 hardening E.)
  const loopTimeoutMs = params.timeoutMs ?? 60_000;
  const loopMaxRetries = params.maxRetries ?? 1;
  const reqOpts: { timeout: number; maxRetries: number } = {
    timeout: loopTimeoutMs,
    maxRetries: loopMaxRetries,
  };
  const messages: MessageParam[] = params.messages.map((m) => ({
    role: m.role as "user" | "assistant",
    content: m.content as MessageParam["content"],
  }));

  const tools: Tool[] = params.tools.map((t, i, arr) => {
    const tool: Tool = {
      name: t.name,
      description: t.description,
      input_schema: t.input_schema as Tool["input_schema"],
    };
    // When caching the system block, also mark the last tool so the tools+system prefix
    // is eligible for Anthropic prompt caching (standard breakpoint placement).
    if (params.cacheSystem === true && i === arr.length - 1) {
      (tool as Tool & { cache_control?: { type: "ephemeral" } }).cache_control = { type: "ephemeral" };
    }
    return tool;
  });

  const systemParam = applySystemCache(
    typeof params.system === "string" ? params.system : params.system,
    params.cacheSystem === true
  );

  const loopStartedAt = Date.now();
  const loopBudgetMs = params.loopBudgetMs ?? 0;

  for (let round = 0; round < maxRounds; round++) {
    // BUDGET CHECKED BETWEEN ROUNDS, AND NEVER BEFORE THE FIRST.
    //
    // Returning the assistant text accumulated so far mirrors the spend-ceiling guard directly
    // below: a partial real answer beats nothing. Callers that get null fall through to an
    // empty-answer fallback, and on prod that fallback told members "I couldn't pull enough live
    // data" about turns that had plenty of data and simply ran long — advice that cannot help,
    // because it names the wrong cause.
    //
    // `round > 0` guarantees at least one attempt even with an already-spent budget; a loop that
    // returns before calling the model once would report "no data" having looked at nothing.
    if (loopBudgetMs > 0 && round > 0 && Date.now() - loopStartedAt >= loopBudgetMs) {
      console.warn(
        `[anthropic] tool loop hit its ${loopBudgetMs}ms wall-clock budget after ${round} round(s) — returning partial`
      );
      return stop("loop_budget", extractTextFromLastAssistant(messages as unknown as AnthropicMessage[]) ?? null);
    }
    if (await isAiSpendCeilingTripped()) {
      console.warn("[anthropic] daily AI spend ceiling reached mid tool-loop — stopping");
      return stop("spend_ceiling", extractTextFromLastAssistant(messages as unknown as AnthropicMessage[]) ?? null);
    }

    const createParams: MessageCreateParams = {
      model: activeModel,
      max_tokens: maxTokens,
      system: systemParam,
      tools,
      messages,
    };
    // INCREMENTAL CONVERSATION CACHING — the large, previously-uncached cost in a tool loop.
    //
    // The tools+system prefix was already cached, but the MESSAGES were not, and in a tool loop
    // they are the part that grows: every round re-sends the full transcript, including every
    // prior tool result. Largo's tool results are flow tapes, GEX matrices and option chains, so
    // by round 4-5 the resent transcript dwarfs the system prompt. Round N was paying full input
    // price for the same bytes it already paid for in rounds 1..N-1.
    //
    // Top-level `cache_control` is Anthropic's documented pattern for exactly this: the API places
    // the breakpoint on the LAST cacheable block and MOVES IT FORWARD each request, so each round
    // reads the whole prior transcript at 0.1x and writes only what is new at 1.25x. Doing it by
    // hand would mean re-marking a different message block every round and tracking the 20-block
    // lookback window ourselves; the automatic form cannot drift out of step with the transcript.
    //
    // Two breakpoints total (the tools marker above + this one), well inside the limit of 4.
    //
    // Gated on the SAME flag as system caching so this stays a single opt-in with one behaviour:
    // callers that have not opted in send byte-identical requests to before.
    if (params.cacheSystem === true) {
      (createParams as MessageCreateParams & { cache_control?: { type: "ephemeral" } }).cache_control = {
        type: "ephemeral",
      };
    }
    if (!modelRejectsSamplingParams(activeModel)) {
      createParams.temperature = loopTemperature;
    }

    let content: ContentBlock[];

    if (params.onEvent) {
      // Wrap the STREAMING round exactly as the non-stream branch below (#77 hardening E). The guard
      // was applied to only one of the two branches, and that asymmetry was member-facing: a round
      // timeout / 429 / network error after retries throws out of `stream.finalMessage()`, and
      // because the streaming branch (the Deep path — it sets `onEvent`) had no catch, that throw
      // propagated all the way to `runLargoQueryStream`'s catch, which returns the INTERNAL-ERROR
      // fallback ("I hit an internal error … the desk tools did not complete cleanly") as an HTTP
      // 200. On the identical upstream fault a Concrete (non-stream) turn degraded cleanly to the
      // accumulated-text / empty-answer path here. So the SAME degraded round rendered as two
      // different member messages purely by depth — and the Deep one wrongly blamed the desk tools.
      // On failure, fall back to whatever assistant text prior rounds accumulated (often a usable
      // partial), else null → the empty-answer fallback, the same graceful path the non-stream
      // branch takes. (#2582.)
      let finalMessage;
      try {
        const stream = client.messages.stream(createParams, reqOpts);
        stream.on("text", (delta) => {
          try {
            params.onEvent?.({ type: "token", text: delta });
          } catch {
            /* SSE client disconnected — stop forwarding tokens */
          }
        });
        finalMessage = await withTelemetry(
          "anthropic-tool-loop-stream",
          () => stream.finalMessage(),
          loopMaxRetries
        );
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        console.error(
          "[anthropic] tool-loop stream round failed — falling back to accumulated assistant text",
          detail
        );
        if (shouldFallBackToEscalationModel({ round, alreadyTried: escalationTried, activeModel, escalationModel: LARGO_ESCALATION_MODEL })) {
          console.warn(`[anthropic] round 0 stream on ${activeModel} failed — retrying once on ${LARGO_ESCALATION_MODEL}`);
          escalationTried = true;
          activeModel = LARGO_ESCALATION_MODEL;
          round--; // retry round 0 on the escalation model — messages carries no assistant turn yet
          continue;
        }
        // UPSTREAM, not a data gap. `detail` is for the log only — it can name account/billing
        // state, which no member may be shown.
        return stop("upstream_error", extractTextFromLastAssistant(messages as unknown as AnthropicMessage[]) ?? null, detail);
      }
      trackSpend(activeModel, finalMessage.usage);
      logCacheUsage("tool-loop-stream", finalMessage.usage);
      content = finalMessage.content;
    } else {
      // Wrap the non-stream round create so a round timeout/429/network error doesn't 500 the whole
      // loop and its Largo callers. On failure, fall back to whatever assistant text we've already
      // accumulated across prior rounds (often a usable partial answer), else null. (#77 hardening E.)
      let data;
      try {
        data = await withTelemetry(
          "anthropic-tool-loop",
          () => client.messages.create(createParams, reqOpts),
          loopMaxRetries
        );
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        console.error(
          "[anthropic] tool-loop round create failed — falling back to accumulated assistant text",
          detail
        );
        if (shouldFallBackToEscalationModel({ round, alreadyTried: escalationTried, activeModel, escalationModel: LARGO_ESCALATION_MODEL })) {
          console.warn(`[anthropic] round 0 create on ${activeModel} failed — retrying once on ${LARGO_ESCALATION_MODEL}`);
          escalationTried = true;
          activeModel = LARGO_ESCALATION_MODEL;
          round--; // retry round 0 on the escalation model — messages carries no assistant turn yet
          continue;
        }
        // UPSTREAM, not a data gap — see the streaming branch above.
        return stop("upstream_error", extractTextFromLastAssistant(messages as unknown as AnthropicMessage[]) ?? null, detail);
      }
      trackSpend(activeModel, data.usage);
      logCacheUsage("tool-loop-round", data.usage);
      content = data.content;
    }

    const toolCalls = content.filter((b): b is ToolUseBlock => b.type === "tool_use");

    if (!toolCalls.length) {
      const text = extractTextFromBlocks(content as Array<{ type: string; text?: string }>);

      // THE ONE OUTCOME NOTHING RECORDED, AND IT IS THE ONE THAT BREAKS MEMBERS.
      //
      // A round with no tool calls AND no text returns null. The caller renders that as
      // "I couldn't pull enough live data to answer that" — a data excuse for something that is
      // not a data problem. On 2026-08-21/22 that string was served for a whole day while the
      // matrix cache was warm and the underlying endpoints returned 200 with fresh values.
      //
      // Diagnosing it took a day and three wrong causes because NOTHING DISTINGUISHES the two
      // possibilities from the outside, and both look identical in the persisted turn:
      //   - the model returned no tool_use block at all (upstream behaviour, nothing to fix here)
      //   - the model asked for a tool and we dropped it (ours, and severe)
      // `persistClaudeTurn` writes only the FINAL answer and tools_used, so the turn row carries
      // no per-round record. Three independent harnesses could each observe the symptom and none
      // could tell those apart.
      //
      // This logs the round's SHAPE at the only point where the distinction still exists. It is
      // deliberately narrow — an empty round only, not every tool-less round, because a tool-less
      // round WITH text is the normal way a turn ends and logging it would bury the signal.
      if (!text) {
        const kinds = (content as Array<{ type?: string }>).map((b) => b?.type ?? "?");
        // The consequence named in this line MUST track the copy `empty_round` actually renders. It
        // used to promise the "couldn't pull enough live data" copy, which stopped being true the
        // moment this branch got its own stop reason — and an operator grepping the log for what a
        // member reported would have been sent to the wrong branch by a stale sentence. Kept
        // outside the call so the string itself stays assertable.
        console.warn(
          `[anthropic] tool-loop round ${round} produced NO tool calls and NO text — ` +
            `model=${activeModel} blocks=${content.length}[${kinds.join(",")}] ` +
            `stop=empty_round — surfaces to the member as the "model came back empty" fallback`
        );
      }

      return text ? stop("answered", text) : stop("empty_round", null);
    }

    messages.push({ role: "assistant", content: content as unknown as MessageParam["content"] });

    // This round produced tool calls, so anything it streamed was PLANNING, not the answer. Tell a
    // progressive consumer to drop it — see the answer_reset docstring. Only fires when the round
    // actually emitted text; a silent tool-only round has nothing to reset and sending one anyway
    // would make the event meaningless as a signal.
    if (params.onEvent && extractTextFromBlocks(content as Array<{ type: string; text?: string }>).trim()) {
      try {
        params.onEvent({ type: "answer_reset" });
      } catch {
        /* SSE client disconnected */
      }
    }

    const toolsPromise = Promise.all(
      toolCalls.map(async (tc) => {
        const name = tc.name;
        try {
          params.onEvent?.({ type: "tool_start", name });
        } catch {
          /* SSE client disconnected */
        }
        const input = tc.input as Record<string, unknown>;
        try {
          return await params.runTool(name, input);
        } catch (err) {
          return { error: err instanceof Error ? err.message : String(err) };
        }
      })
    );

    // ROUND-LEVEL DEADLINE, NOT JUST BETWEEN-ROUND. The check above (before the create/stream call)
    // only runs BEFORE a round starts — it cannot see a round that is already past budget because
    // ITS OWN tool fan-out stalled. Race the fan-out against whatever budget is left so one slow
    // tool call (rate-limiter queue, a cold GEX rebuild, a slow upstream fetch) can't block the round
    // — and therefore the loop — past its wall clock. Applied on EVERY round including round 0: by
    // the time execution reaches here the model's round-0 response has already arrived, so the
    // between-round check's "give the loop at least one attempt" floor has already been satisfied.
    //
    // Deliberately does NOT cancel the abandoned call(s) — there is no AbortSignal threaded from here
    // down into runTool/the individual provider fetchers, so a timed-out call keeps running to its
    // own natural completion/failure in the background. It still releases its rate-limiter slot
    // whenever it settles, and each call above is already try/caught into `{error}`, so orphaning it
    // carries no unhandled-rejection risk — just a wasted (already-in-flight) upstream call.
    let results: unknown[];
    if (loopBudgetMs > 0) {
      const remainingMs = loopStartedAt + loopBudgetMs - Date.now();
      const raced = await raceToolRoundAgainstBudget(toolsPromise, remainingMs);
      if (raced === TOOL_ROUND_BUDGET_EXCEEDED) {
        console.warn(
          `[anthropic] tool loop round ${round}'s tool fan-out (${toolCalls.length} call(s)) exceeded ` +
            `the ${loopBudgetMs}ms wall-clock budget with ${remainingMs}ms remaining when it started — ` +
            `returning partial`
        );
        return stop("loop_budget", extractTextFromLastAssistant(messages as unknown as AnthropicMessage[]) ?? null);
      }
      results = raced;
    } else {
      results = await toolsPromise;
    }

    messages.push({
      role: "user",
      content: toolCalls.map((tc, i) => {
        const raw = JSON.stringify(results[i]) ?? "null";
        const capped =
          raw.length > MAX_TOOL_RESULT_CHARS
            ? raw.slice(0, MAX_TOOL_RESULT_CHARS) + "…[truncated]"
            : raw;
        return {
          type: "tool_result" as const,
          tool_use_id: tc.id,
          content: capped,
        };
      }),
    });
    // No end_turn break here: a response carrying tool_use blocks always has
    // stop_reason "tool_use", so the loop exits via the no-tool-calls return
    // above or maxRounds — the old end_turn check was dead code (LARGO-4).
  }

  // maxRounds exhausted: one non-streaming synthesis pass to coerce a final answer.
  // Guard it — if this call throws (timeout/429/network), do NOT crash the loop and
  // its callers. Fall back to the last assistant text already accumulated in `messages`
  // (often a usable partial answer), else null. (Streaming of this final pass is out of scope.)
  try {
    const final = await withTelemetry(
      "anthropic-tool-loop-final",
      () =>
        client.messages.create(
          {
            model: activeModel,
            max_tokens: maxTokens,
            // Same sampling-param guard as the loop rounds above. This pass was written before the
            // guard existed and kept sending temperature unconditionally, so on a model that
            // rejects it the LAST call of every turn — the one that produces the member-facing
            // answer — 400s while every round before it succeeds. The catch below swallows that
            // into "fall back to accumulated assistant text", which is why it never surfaced as an
            // error: the turn degrades to a partial answer instead of failing loudly.
            ...(modelRejectsSamplingParams(activeModel) ? {} : { temperature: loopTemperature }),
            system: systemParam,
            messages,
            // The synthesis pass resends the ENTIRE transcript one final time — the single largest
            // request of the turn. Every byte of it was just written to cache by the last loop
            // round, so this reads at 0.1x instead of paying full input price for the whole
            // conversation again. Omitting it here would have left the biggest call uncached.
            ...(params.cacheSystem === true ? { cache_control: { type: "ephemeral" as const } } : {}),
          },
          reqOpts
        ),
      loopMaxRetries
    );
    trackSpend(activeModel, final.usage);
    logCacheUsage("tool-loop-final", final.usage);
    const finalText = extractTextFromBlocks(final.content as Array<{ type: string; text?: string }>) || null;
    return finalText ? stop("answered", finalText) : stop("max_rounds", null);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    console.error("[anthropic] tool-loop final synthesis failed", detail);
    return stop("upstream_error", extractTextFromLastAssistant(messages as unknown as AnthropicMessage[]) ?? null, detail);
  }
}
