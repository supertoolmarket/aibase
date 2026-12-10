import {
  InvalidToolArgumentsError,
  JSONParseError,
  NoObjectGeneratedError,
  NoSuchToolError,
  ToolCallRepairError,
  TypeValidationError,
} from 'ai';
import {
  AiErrorPayload,
  ErrorCode,
  isAiBusinessException,
  formatAiErrorPayload,
} from '@supertoolmarket/ai-agent-core';

export interface ProviderErrorData extends Record<string, unknown> {
  isRetryable: boolean;
  retryAfterMs: number;
  provider?: string;
  modelId?: string;
  statusCode?: number;
}

interface I18nErrorDef {
  zh: string;
  en: string;
  ja: string;
  isRetryable: boolean;
  retryAfterMs: number;
}

const ERROR_I18N_MAP: Record<number, I18nErrorDef> = {
  [ErrorCode.RATE_LIMIT_EXCEEDED]: {
    zh: '模型当前访问频率超限，请稍候再试',
    en: 'Model rate limit exceeded, please retry later',
    ja: 'モデルのレート制限を超えました。しばらくしてから再試行してください',
    isRetryable: true,
    retryAfterMs: 5000,
  },
  [ErrorCode.MODEL_SERVICE_UNAVAILABLE]: {
    zh: '大模型服务暂时不可用，系统正在尝试恢复',
    en: 'Model service temporarily unavailable',
    ja: 'AIサービスは一時的に利用できません',
    isRetryable: true,
    retryAfterMs: 3000,
  },
  [ErrorCode.MODEL_GATEWAY_TIMEOUT]: {
    zh: '大模型响应超时，请检查网络或重试',
    en: 'Model gateway request timed out',
    ja: 'AIゲートウェイのリクエストがタイムアウトしました',
    isRetryable: true,
    retryAfterMs: 2000,
  },
  [ErrorCode.MODEL_AUTH_FAILED]: {
    zh: '大模型供应商凭据无效，请联系管理员核对',
    en: 'Model provider credential invalid',
    ja: 'AIプロバイダーの認証に失敗しました',
    isRetryable: false,
    retryAfterMs: 0,
  },
  [ErrorCode.MODEL_CAPABILITY_MISMATCH]: {
    zh: '当前模型不支持此项能力 (如图片或工具调用)',
    en: 'Model does not satisfy required capabilities',
    ja: 'モデルが必要な機能に対応していません',
    isRetryable: false,
    retryAfterMs: 0,
  },
  [ErrorCode.AI_QUOTA_EXCEEDED]: {
    zh: '当前租户 AI 调用额度已耗尽，请联系管理员充值',
    en: 'Tenant AI quota exhausted',
    ja: 'テナントのAIクォータが使い果たされました',
    isRetryable: false,
    retryAfterMs: 0,
  },
  [ErrorCode.CONTEXT_LENGTH_EXCEEDED]: {
    zh: '对话上下文超出模型单次最大窗口限制',
    en: 'Conversation context exceeds model window limit',
    ja: '会話コンテキストがモデルの上限を超えています',
    isRetryable: false,
    retryAfterMs: 0,
  },
  [ErrorCode.AI_REQUEST_TIMEOUT]: {
    zh: '请求时效超期或时间戳无效',
    en: 'Request timestamp expired or invalid',
    ja: 'リクエストのタイムスタンプが無効または期限切れです',
    isRetryable: true,
    retryAfterMs: 1000,
  },
  [ErrorCode.AI_TOOL_NOT_FOUND]: {
    zh: '请求调用的工具未注册或超出当前权限范围',
    en: 'Requested tool is not found or outside allowed permissions',
    ja: '指定されたツールが見つからないか、許可されていません',
    isRetryable: false,
    retryAfterMs: 0,
  },
  [ErrorCode.AI_TOOL_VALIDATION_FAILED]: {
    zh: '工具调用参数未通过数据契约校验',
    en: 'Tool invocation arguments failed schema validation',
    ja: 'ツール引数がスキーマ検証に失敗しました',
    isRetryable: false,
    retryAfterMs: 0,
  },
  [ErrorCode.AI_PROTOCOL_VIOLATION]: {
    zh: '请求协议或 Schema 契约不合法',
    en: 'Protocol or schema contract violation',
    ja: 'プロトコルまたはスキーマ契約違反です',
    isRetryable: false,
    retryAfterMs: 0,
  },
  [ErrorCode.AI_STRUCTURED_OUTPUT_FAILED]: {
    zh: '结构化输出未能满足目标数据契约',
    en: 'Structured output failed to satisfy the target schema contract',
    ja: '構造化出力がターゲットスキーマ契約を満たせませんでした',
    isRetryable: false,
    retryAfterMs: 0,
  },
  [ErrorCode.AI_CIRCUIT_BROKEN]: {
    zh: '推演循环连续失败触发熔断保护，已终止执行',
    en: 'ReAct loop triggered circuit breaker protection, execution terminated',
    ja: '推論ループの連続失敗によりサーキットブレーカーが作動し、実行が終了しました',
    isRetryable: false,
    retryAfterMs: 0,
  },
  [ErrorCode.AI_PROMPT_INJECTION_BLOCKED]: {
    zh: '检测到越狱或提示词注入风险，请求已被安全策略拦截',
    en: 'Prompt injection or jailbreak attempt detected and blocked',
    ja: 'プロンプトインジェクションまたはジェイルブレイクの試行が検出されブロックされました',
    isRetryable: false,
    retryAfterMs: 0,
  },
  [ErrorCode.AI_POLICY_VIOLATION]: {
    zh: '触发确定性业务安全策略硬限制，操作已被拒绝',
    en: 'Operation rejected by deterministic security policy rule',
    ja: '決定論的セキュリティポリシールールにより操作が拒否されました',
    isRetryable: false,
    retryAfterMs: 0,
  },
  [ErrorCode.AI_SSRF_BLOCKED]: {
    zh: '目标出网地址命中私网或受限安全边界，已被沙箱拦截',
    en: 'Outbound request blocked by SSRF security sandbox',
    ja: 'SSRFセキュリティサンドボックスにより外部リクエストがブロックされました',
    isRetryable: false,
    retryAfterMs: 0,
  },
  [ErrorCode.AI_TASK_TIMEOUT]: {
    zh: '任务推演执行超时，已触发安全终止',
    en: 'Task execution timed out, terminated by safety safeguard',
    ja: 'タスク実行がタイムアウトしました。セーフティガードにより終了しました',
    isRetryable: false,
    retryAfterMs: 0,
  },
};

function sanitizeDiagnosticSummary(raw: unknown): string | undefined {
  if (raw == null) return undefined;
  const msg = raw instanceof Error ? raw.message : String(raw);
  const compact = msg.replace(/\s+/g, ' ').trim();
  if (!compact) return undefined;
  return compact.length > 220 ? `${compact.slice(0, 217)}...` : compact;
}

function classifyAiSdkError(
  rawError: unknown,
): { code: ErrorCode; statusCode: number; extraDetails?: Record<string, unknown> } | null {
  if (!rawError || typeof rawError !== 'object') return null;

  if (ToolCallRepairError.isInstance(rawError)) {
    const orig = rawError.originalError;
    const classified = orig ? classifyAiSdkError(orig) : null;
    const baseCode = classified?.code ?? ErrorCode.AI_TOOL_VALIDATION_FAILED;
    return {
      code: baseCode,
      statusCode: classified?.statusCode ?? 400,
      extraDetails: {
        ...classified?.extraDetails,
        diagnostic: sanitizeDiagnosticSummary(orig?.message || rawError.message),
      },
    };
  }

  if (NoSuchToolError.isInstance(rawError)) {
    return {
      code: ErrorCode.AI_TOOL_NOT_FOUND,
      statusCode: 404,
      extraDetails: {
        toolName: rawError.toolName,
        diagnostic: sanitizeDiagnosticSummary(rawError.message),
      },
    };
  }

  if (InvalidToolArgumentsError.isInstance(rawError)) {
    return {
      code: ErrorCode.AI_TOOL_VALIDATION_FAILED,
      statusCode: 400,
      extraDetails: {
        toolName: rawError.toolName,
        diagnostic: sanitizeDiagnosticSummary((rawError as any).cause?.message || rawError.message),
      },
    };
  }

  if (
    NoObjectGeneratedError.isInstance(rawError) ||
    JSONParseError.isInstance(rawError) ||
    TypeValidationError.isInstance(rawError)
  ) {
    return {
      code: ErrorCode.AI_STRUCTURED_OUTPUT_FAILED,
      statusCode: 422,
      extraDetails: {
        diagnostic: sanitizeDiagnosticSummary((rawError as any).cause?.message || (rawError as any).message),
      },
    };
  }

  return null;
}

/**
 * 统一 Provider 错误归一化器
 * 将原生上游异常、AI SDK 异常与业务异常统一映射为同构 AiErrorPayload
 */
export function normalizeProviderError(rawError: unknown, lang: string = 'zh'): AiErrorPayload<ProviderErrorData> {
  const normLang = (lang && lang.toLowerCase().startsWith('en'))
    ? 'en'
    : (lang && lang.toLowerCase().startsWith('ja'))
      ? 'ja'
      : 'zh';

  // 1. 若已经是标准 BusinessException（含 AI SDK ToolExecutionError 包装的 cause 拆包）
  const businessErr = isAiBusinessException(rawError)
    ? rawError
    : (rawError && typeof rawError === 'object' && 'cause' in rawError && isAiBusinessException((rawError as any).cause))
      ? (rawError as any).cause
      : null;

  if (businessErr) {
    const code = businessErr.code;
    const def = ERROR_I18N_MAP[code];
    const details = (businessErr.details && typeof businessErr.details === 'object' ? businessErr.details : {}) as Record<string, unknown>;

    const isRetryable = typeof details.isRetryable === 'boolean'
      ? details.isRetryable
      : (def ? def.isRetryable : false);
    const retryAfterMs = typeof details.retryAfterMs === 'number'
      ? details.retryAfterMs
      : (def ? def.retryAfterMs : 0);

    const isDefaultZhMessage = Boolean(def && businessErr.message === def.zh);
    const message = (def && normLang !== 'zh' && (isDefaultZhMessage || !businessErr.message))
      ? def[normLang]
      : (businessErr.message || (def ? def[normLang] : '业务处理异常'));

    const data: ProviderErrorData = {
      ...details,
      isRetryable,
      retryAfterMs,
    };

    return {
      code,
      message,
      data,
      error: {
        code,
        errorCode: ErrorCode[code] || String(code),
        message,
        details: data,
        timestamp: Date.now(),
      },
    };
  }

  // 2. 识别 Vercel AI SDK 工具与结构化输出官方异常族 (.isInstance 权威判断)
  const sdkClassified = classifyAiSdkError(rawError);
  if (sdkClassified) {
    const def = ERROR_I18N_MAP[sdkClassified.code];
    const message = def ? def[normLang] : '模型输出未满足工具或结构化契约';
    const data: ProviderErrorData = {
      isRetryable: def ? def.isRetryable : false,
      retryAfterMs: def ? def.retryAfterMs : 0,
      statusCode: sdkClassified.statusCode,
      ...sdkClassified.extraDetails,
    };
    return {
      code: sdkClassified.code,
      message,
      data,
      error: {
        code: sdkClassified.code,
        errorCode: ErrorCode[sdkClassified.code] || String(sdkClassified.code),
        message,
        details: data,
        timestamp: Date.now(),
      },
    };
  }

  // 3. 解构 HTTP 状态码与原生上游错误特征
  let statusCode = 500;
  let rawMsg = '';
  let extractedCode = ErrorCode.INTERNAL_ERROR;

  if (rawError && typeof rawError === 'object') {
    const errObj = rawError as any;
    statusCode = errObj.status ?? errObj.statusCode ?? errObj.response?.status ?? 500;
    rawMsg = errObj.message ?? errObj.response?.data?.message ?? String(rawError);

    // 智能识别错误状态码特征
    if (statusCode === 429 || /rate[-_\s]?limit/i.test(rawMsg)) {
      extractedCode = ErrorCode.RATE_LIMIT_EXCEEDED;
    } else if (statusCode === 503 || statusCode === 502 || /unavailable|bad gateway/i.test(rawMsg)) {
      extractedCode = ErrorCode.MODEL_SERVICE_UNAVAILABLE;
    } else if (statusCode === 504 || /gateway timeout|timed? out/i.test(rawMsg)) {
      extractedCode = ErrorCode.MODEL_GATEWAY_TIMEOUT;
    } else if (statusCode === 401 || /unauthorized|invalid[_\s]?api[_\s]?key|auth/i.test(rawMsg)) {
      extractedCode = ErrorCode.MODEL_AUTH_FAILED;
    } else if (statusCode === 408) {
      extractedCode = ErrorCode.AI_REQUEST_TIMEOUT;
    } else if (statusCode === 403 || /quota/i.test(rawMsg)) {
      extractedCode = ErrorCode.AI_QUOTA_EXCEEDED;
    } else if (/context[_\s]?length|maximum context|token.*limit/i.test(rawMsg)) {
      extractedCode = ErrorCode.CONTEXT_LENGTH_EXCEEDED;
    } else if (/capability|not supported|vision/i.test(rawMsg)) {
      extractedCode = ErrorCode.MODEL_CAPABILITY_MISMATCH;
    }
  } else if (typeof rawError === 'string') {
    rawMsg = rawError;
  }

  const def = ERROR_I18N_MAP[extractedCode];
  const message = def ? def[normLang] : (rawMsg || '未知内部错误');
  const isRetryable = def ? def.isRetryable : false;
  const retryAfterMs = def ? def.retryAfterMs : 0;

  const data: ProviderErrorData = {
    isRetryable,
    retryAfterMs,
    statusCode,
  };

  return {
    code: extractedCode,
    message,
    data,
    error: {
      code: extractedCode,
      errorCode: ErrorCode[extractedCode] || String(extractedCode),
      message,
      details: data,
      timestamp: Date.now(),
    },
  };
}
