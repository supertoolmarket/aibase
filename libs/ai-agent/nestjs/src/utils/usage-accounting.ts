/**
 * 标准用量记录契约（严格保留未知用量与不完整步骤状态，严禁误报为 0）
 */
export interface TrackedUsageRecord {
  promptTokens: number | undefined;
  completionTokens: number | undefined;
  totalTokens: number | undefined;
  hasUnknownStep: boolean;
  isComplete: boolean;
  promptCacheHitTokens?: number;
  promptCacheMissTokens?: number;
  [key: string]: unknown;
}

/**
 * 构造明确标记为“用量不可用”的未知用量记录
 * 严禁将已发起请求却未收到用量的步骤伪造为 0
 */
export function createUnknownUsageRecord(): TrackedUsageRecord {
  return {
    promptTokens: undefined,
    completionTokens: undefined,
    totalTokens: undefined,
    hasUnknownStep: true,
    isComplete: false,
  };
}

/**
 * 校验 Token 数量是否为合法的有限非负数值
 */
export function isValidTokenNumber(val: any): val is number {
  return typeof val === 'number' && Number.isFinite(val) && !Number.isNaN(val) && val >= 0;
}

/**
 * 校验用量对象是否完整且有效可用（必须具备可信的有限数值，且不能仅有缓存指标，且生命周期内无未知步骤）
 */
export function isUsageValidAndAvailable(usage?: any): boolean {
  if (!usage || usage.hasUnknownStep || usage.isComplete === false) return false;
  return (
    isValidTokenNumber(usage.totalTokens) &&
    isValidTokenNumber(usage.promptTokens) &&
    isValidTokenNumber(usage.completionTokens)
  );
}

/**
 * Resolve input/output/total token fields from either internal prompt/completion
 * usage or AI SDK v7 inputTokens/outputTokens usage without coercing NaN/undefined to 0.
 */
function readUsageTokens(usage: any): {
  prompt: unknown;
  completion: unknown;
  total: unknown;
  cacheHit?: number;
  cacheMiss?: number;
} {
  if (!usage || typeof usage !== 'object') {
    return { prompt: undefined, completion: undefined, total: undefined };
  }
  let prompt: unknown;
  let completion: unknown;
  let cacheHit: number | undefined;
  let cacheMiss: number | undefined;

  if (usage.inputTokens && typeof usage.inputTokens === 'object') {
    prompt = usage.inputTokens.total;
    completion =
      usage.outputTokens && typeof usage.outputTokens === 'object'
        ? usage.outputTokens.total
        : undefined;
    if (isValidTokenNumber(usage.inputTokens.cacheRead)) cacheHit = usage.inputTokens.cacheRead;
    if (isValidTokenNumber(usage.inputTokens.noCache)) cacheMiss = usage.inputTokens.noCache;
  } else if ('inputTokens' in usage || 'outputTokens' in usage) {
    prompt = usage.inputTokens;
    completion = usage.outputTokens;
    if (isValidTokenNumber(usage.inputTokenDetails?.cacheReadTokens)) {
      cacheHit = usage.inputTokenDetails.cacheReadTokens;
    }
    if (isValidTokenNumber(usage.inputTokenDetails?.noCacheTokens)) {
      cacheMiss = usage.inputTokenDetails.noCacheTokens;
    }
  } else {
    prompt = usage.promptTokens;
    completion = usage.completionTokens;
  }

  return {
    prompt,
    completion,
    total: usage.totalTokens,
    cacheHit: cacheHit ?? (isValidTokenNumber(usage.promptCacheHitTokens) ? usage.promptCacheHitTokens : undefined),
    cacheMiss: cacheMiss ?? (isValidTokenNumber(usage.promptCacheMissTokens) ? usage.promptCacheMissTokens : undefined),
  };
}

/**
 * Determine whether a single step's token usage is complete and valid.
 */
export function isStepUsageComplete(usage: any): boolean {
  if (!usage || typeof usage !== 'object') return false;
  const { prompt, completion, total } = readUsageTokens(usage);
  if (Number.isNaN(prompt) || Number.isNaN(completion) || Number.isNaN(total)) {
    return false;
  }
  const hasPrompt = isValidTokenNumber(prompt);
  const hasCompletion = isValidTokenNumber(completion);
  const hasTotal = isValidTokenNumber(total);
  if (hasPrompt && hasCompletion) return true;
  if (hasTotal && (hasPrompt || hasCompletion)) {
    const existing = (hasPrompt ? prompt : completion) as number;
    return total >= existing;
  }
  return false;
}

/**
 * 安全累加数值（保留未知语义，严禁将 NaN 或未提供转换为 0）
 */
export function addTokenValue(a: any, b: any): number | undefined {
  const hasA = isValidTokenNumber(a);
  const hasB = isValidTokenNumber(b);
  if (hasA && hasB) return a + b;
  if (hasA) return a;
  if (hasB) return b;
  return undefined;
}

/**
 * 累加多步推演 token 消耗与缓存命中指标，确保长任务生命周期用量完整
 * 严格保留未知用量语义：禁止将 NaN 或缺失转换成 0
 */
export function accumulateUsage(
  prevUsage?: any,
  stepUsage?: any,
  stepCache?: { promptCacheHitTokens?: number; promptCacheMissTokens?: number },
): any {
  if (!prevUsage && !stepUsage) {
    if (stepCache && (stepCache.promptCacheHitTokens !== undefined || stepCache.promptCacheMissTokens !== undefined)) {
      return {
        ...createUnknownUsageRecord(),
        ...(stepCache.promptCacheHitTokens !== undefined ? { promptCacheHitTokens: stepCache.promptCacheHitTokens } : {}),
        ...(stepCache.promptCacheMissTokens !== undefined ? { promptCacheMissTokens: stepCache.promptCacheMissTokens } : {}),
      };
    }
    return undefined;
  }
  const prev = prevUsage || {};
  const step = stepUsage || {};

  // 单向粘滞记录未知步骤状态：一旦任一步骤用量缺失或包含非有限数值，任务全局标记为不可完整计量
  const prevHasUnknown = Boolean(prev.hasUnknownStep || prev.isComplete === false);
  const stepHasUnknown = stepUsage !== undefined && !isStepUsageComplete(stepUsage);
  const hasUnknownStep = prevHasUnknown || stepHasUnknown;

  const stepFields = readUsageTokens(step);
  let stepPrompt = stepFields.prompt;
  let stepCompletion = stepFields.completion;
  const stepTotal = stepFields.total;
  if (isValidTokenNumber(stepPrompt) && !isValidTokenNumber(stepCompletion)) {
    if (isValidTokenNumber(stepTotal) && stepTotal >= stepPrompt) {
      stepCompletion = stepTotal - stepPrompt;
    }
  } else if (!isValidTokenNumber(stepPrompt) && isValidTokenNumber(stepCompletion)) {
    if (isValidTokenNumber(stepTotal) && stepTotal >= stepCompletion) {
      stepPrompt = stepTotal - stepCompletion;
    }
  }

  const promptTokens = addTokenValue(prev.promptTokens, stepPrompt);
  const completionTokens = addTokenValue(prev.completionTokens, stepCompletion);

  let totalTokens: number | undefined;
  if (isValidTokenNumber(prev.totalTokens) || isValidTokenNumber(stepTotal)) {
    totalTokens =
      (isValidTokenNumber(prev.totalTokens) ? prev.totalTokens : 0) +
      (isValidTokenNumber(stepTotal) ? stepTotal : 0);
  } else if (promptTokens !== undefined || completionTokens !== undefined) {
    totalTokens = (promptTokens || 0) + (completionTokens || 0);
  } else {
    totalTokens = undefined;
  }

  const prevHit = isValidTokenNumber(prev.promptCacheHitTokens) ? prev.promptCacheHitTokens : 0;
  const stepHitVal =
    stepCache?.promptCacheHitTokens ??
    stepFields.cacheHit ??
    (step as any)?.cachedPromptTokens;
  const hasHit = isValidTokenNumber(stepHitVal) || isValidTokenNumber(prev.promptCacheHitTokens);
  const promptCacheHitTokens = hasHit
    ? prevHit + (isValidTokenNumber(stepHitVal) ? stepHitVal : 0)
    : undefined;

  const prevMiss = isValidTokenNumber(prev.promptCacheMissTokens) ? prev.promptCacheMissTokens : 0;
  const stepMissVal =
    stepCache?.promptCacheMissTokens ??
    stepFields.cacheMiss;
  const hasMiss = isValidTokenNumber(stepMissVal) || isValidTokenNumber(prev.promptCacheMissTokens);
  const promptCacheMissTokens = hasMiss
    ? prevMiss + (isValidTokenNumber(stepMissVal) ? stepMissVal : 0)
    : undefined;

  return {
    ...prev,
    ...step,
    promptTokens,
    completionTokens,
    totalTokens,
    hasUnknownStep,
    isComplete: !hasUnknownStep,
    ...(promptCacheHitTokens !== undefined ? { promptCacheHitTokens } : {}),
    ...(promptCacheMissTokens !== undefined ? { promptCacheMissTokens } : {}),
  };
}
