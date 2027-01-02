/**
 * AI SDK 4 strongly typed LanguageModelUsage contract
 */
export interface LanguageModelUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  promptCacheHitTokens?: number;
  promptCacheMissTokens?: number;
  /** Whether any step during task execution lacked usage reporting (one-way sticky flag) */
  hasUnknownStep?: boolean;
  /** Whether lifecycle token usage is complete and billable */
  isComplete?: boolean;
}

/** Alias export to align cross-package naming */
export type AiLanguageModelUsage = LanguageModelUsage;

/**
 * Normalize LanguageModelUsage:
 * - When a valid object provides promptTokens and completionTokens, automatically populate totalTokens
 * - When usage is missing, fall back to NaN per AI SDK 4 conventions to avoid type errors
 * - Preserve lifecycle completeness and the one-way sticky unknown-step flag
 */
export function normalizeLanguageModelUsage(
  usage?:
    | (Partial<LanguageModelUsage> & {
        inputTokens?: number | { total?: number; noCache?: number; cacheRead?: number };
        outputTokens?: number | { total?: number };
        inputTokenDetails?: { noCacheTokens?: number; cacheReadTokens?: number };
        hasUnknownStep?: boolean;
        isComplete?: boolean;
      })
    | null
): LanguageModelUsage {
  if (!usage) {
    return {
      promptTokens: NaN,
      completionTokens: NaN,
      totalTokens: NaN,
      hasUnknownStep: true,
      isComplete: false,
    };
  }

  let rawPrompt = usage.promptTokens;
  let rawCompletion = usage.completionTokens;
  let cacheHit = usage.promptCacheHitTokens;
  let cacheMiss = usage.promptCacheMissTokens;

  if (usage.inputTokens && typeof usage.inputTokens === 'object') {
    rawPrompt = usage.inputTokens.total;
    rawCompletion =
      usage.outputTokens && typeof usage.outputTokens === 'object'
        ? usage.outputTokens.total
        : undefined;
    if (cacheHit === undefined && Number.isFinite(usage.inputTokens.cacheRead)) {
      cacheHit = usage.inputTokens.cacheRead;
    }
    if (cacheMiss === undefined && Number.isFinite(usage.inputTokens.noCache)) {
      cacheMiss = usage.inputTokens.noCache;
    }
  } else if ('inputTokens' in usage || 'outputTokens' in usage) {
    rawPrompt = typeof usage.inputTokens === 'number' ? usage.inputTokens : undefined;
    rawCompletion = typeof usage.outputTokens === 'number' ? usage.outputTokens : undefined;
    if (cacheHit === undefined && Number.isFinite(usage.inputTokenDetails?.cacheReadTokens)) {
      cacheHit = usage.inputTokenDetails!.cacheReadTokens;
    }
    if (cacheMiss === undefined && Number.isFinite(usage.inputTokenDetails?.noCacheTokens)) {
      cacheMiss = usage.inputTokenDetails!.noCacheTokens;
    }
  }

  const hasPrompt = Number.isFinite(rawPrompt);
  const hasCompletion = Number.isFinite(rawCompletion);
  const hasTotal = Number.isFinite(usage.totalTokens);

  if (!hasPrompt && !hasCompletion && !hasTotal) {
    return {
      promptTokens: NaN,
      completionTokens: NaN,
      totalTokens: NaN,
      hasUnknownStep: true,
      isComplete: false,
    };
  }

  let prompt = rawPrompt;
  let completion = rawCompletion;
  let total = usage.totalTokens;
  let hasIncompletePart = false;

  if (hasPrompt && hasCompletion) {
    total = hasTotal ? usage.totalTokens! : rawPrompt! + rawCompletion!;
  } else if (hasPrompt && !hasCompletion) {
    if (hasTotal && usage.totalTokens! >= rawPrompt!) {
      completion = usage.totalTokens! - rawPrompt!;
    } else {
      completion = NaN;
      total = hasTotal ? usage.totalTokens! : NaN;
      hasIncompletePart = true;
    }
  } else if (!hasPrompt && hasCompletion) {
    if (hasTotal && usage.totalTokens! >= rawCompletion!) {
      prompt = usage.totalTokens! - rawCompletion!;
    } else {
      prompt = NaN;
      total = hasTotal ? usage.totalTokens! : NaN;
      hasIncompletePart = true;
    }
  } else {
    prompt = NaN;
    completion = NaN;
    total = hasTotal ? usage.totalTokens! : NaN;
    hasIncompletePart = true;
  }

  const hasUnknownStep = Boolean(usage.hasUnknownStep || usage.isComplete === false || hasIncompletePart);

  return {
    promptTokens: prompt!,
    completionTokens: completion!,
    totalTokens: total!,
    ...(cacheHit !== undefined ? { promptCacheHitTokens: cacheHit } : {}),
    ...(cacheMiss !== undefined ? { promptCacheMissTokens: cacheMiss } : {}),
    ...(hasUnknownStep ? { hasUnknownStep: true, isComplete: false } : { isComplete: true }),
  };
}

/**
 * Check whether usage is valid and billable (if false, mark as USAGE_UNAVAILABLE — never record 0 cost)
 * Strict gate: never treat as usable when unknown steps or incomplete flags are set; input/output tokens must be finite numbers
 */
export function isUsageAvailable(
  usage?: (Partial<LanguageModelUsage> & { hasUnknownStep?: boolean; isComplete?: boolean }) | null
): boolean {
  if (!usage || usage.hasUnknownStep || usage.isComplete === false) return false;
  return (
    Number.isFinite(usage.totalTokens) &&
    Number.isFinite(usage.promptTokens) &&
    Number.isFinite(usage.completionTokens)
  );
}
