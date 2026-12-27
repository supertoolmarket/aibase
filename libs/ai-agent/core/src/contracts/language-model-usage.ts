/**
 * AI SDK 4 强类型 LanguageModelUsage 契约
 */
export interface LanguageModelUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  promptCacheHitTokens?: number;
  promptCacheMissTokens?: number;
  /** 任务推演过程中是否存在未提供用量的步骤（单向粘滞标记） */
  hasUnknownStep?: boolean;
  /** 任务生命周期用量是否完整可计费 */
  isComplete?: boolean;
}

/** 别名导出以对齐跨端命名 */
export type AiLanguageModelUsage = LanguageModelUsage;

/**
 * 规范化 LanguageModelUsage：
 * - 若提供有效对象且具备 promptTokens 与 completionTokens，自动补齐 totalTokens
 * - 若缺失用量，按照 AI SDK 4 规范回退为 NaN 强类型表示，杜绝类型报错
 * - 完整保留生命周期完整性与未知步骤单向粘滞标记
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
 * 判断用量是否有效可用（用于成本计费识别，若为 false 必须标记为 USAGE_UNAVAILABLE，严禁记为 0 成本）
 * 严格门禁：存在未知步骤或不完整标记时，绝对不可判定为完整可用；输入与输出 Token 必须均为有效有限数值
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
