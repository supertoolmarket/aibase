// ─────────────────────────────────────────────────────────────────────────────
// failure-details.ts — 调度与执行失败安全提取与签名归一化
// ─────────────────────────────────────────────────────────────────────────────
import type { FailureDetails } from '../types.ts';

/** 对错误信息与堆栈文本做安全脱敏（抹去密码、Token、密钥与连接串敏感字段） */
export function sanitizeErrorText(text: string): string {
  if (!text) return text;
  return text
    // 抹去数据库连接串密码: postgresql://user:password@host
    .replaceAll(/(:\/\/)([^:@\s]+):([^@\s]+)(@)/g, '$1$2:***$4')
    // 抹去键值形式敏感字段: password=xxx, secret=xxx, token=xxx, apikey=xxx, authorization=xxx
    .replaceAll(/(password|secret|token|apikey|authorization|credential)(['":\s=]+)([\w\-.~+/]+=*)/gi, '$1$2***')
    // 抹去 Bearer token
    .replaceAll(/(Bearer\s+)[A-Za-z0-9\-._~+/]+=*/gi, '$1***')
    // 抹去 JWT 三段式 token
    .replaceAll(/\beyJ[A-Za-z0-9-_]+\.eyJ[A-Za-z0-9-_]+\.[A-Za-z0-9-_]+\b/g, '***.***.***');
}

/**
 * 错误签名归一化：
 * 规则：handlerType + (errorCode || errorName) + 归一化摘要
 * [P1] 必须先脱敏再生成签名，去除 UUID、时间戳、自增数字与动态参数，保留可稳定聚合的根因模式
 */
export function normalizeErrorSignature(
  handlerType: string,
  err: unknown,
  codeOverride?: string | null,
): string {
  const isErr = err instanceof Error;
  const rawMessage = typeof err === 'string' ? err : (isErr ? err.message : String(err ?? 'Unknown')).trim();
  // 先脱敏
  const sanitized = sanitizeErrorText(rawMessage);
  const anyErr = err as Record<string, unknown> | null;
  const code = codeOverride || (typeof anyErr?.errorCode === 'string' ? anyErr.errorCode : typeof anyErr?.code === 'string' ? anyErr.code : isErr ? (err as Error).name : 'ERR');

  const normalized = sanitized
    // 抹平 UUID
    .replaceAll(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '<ID>')
    // 抹平纯数字流水号/ID (4位以上连续数字)
    .replaceAll(/\b\d{4,}\b/g, '<NUM>')
    // 抹平 ISO 时间戳
    .replaceAll(/\d{4}-\d{2}-\d{2}(T|\s)\d{2}:\d{2}:\d{2}(\.\d+)?Z?/gi, '<DATE>')
    // 抹平 IP
    .replaceAll(/\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/g, '<IP>')
    .replaceAll(/\s+/g, ' ')
    .trim()
    .slice(0, 120);

  return `${handlerType}::${code}::${normalized}`;
}

/** 从运行时未知错误提炼安全纯文本与结构化 FailureDetails */
export function extractSafeFailureDetails(
  handlerType: string,
  err: unknown,
  metadata?: Record<string, unknown> | null,
): FailureDetails {
  const isErr = err instanceof Error;
  const rawMessage = isErr ? err.message : String(err ?? '未知执行异常');
  const message = sanitizeErrorText(rawMessage.slice(0, 1000));
  const stack = isErr ? (err.stack ?? null) : null;
  const anyErr = err as Record<string, unknown> | null;
  const causeErr = (anyErr?.cause && typeof anyErr.cause === 'object') ? (anyErr.cause as Record<string, unknown>) : null;
  // 支持引擎 BusinessException 的 errorCode、通用 code 及包装异常的 cause.code
  const code = typeof anyErr?.errorCode === 'string'
    ? anyErr.errorCode
    : (typeof anyErr?.code === 'string'
      ? anyErr.code
      : (typeof causeErr?.errorCode === 'string'
        ? causeErr.errorCode
        : (typeof causeErr?.code === 'string' ? causeErr.code : null)));

  // [P1] 传递已脱敏的 message 生成签名，防止机密信息泄漏入签名
  const errorSignature = normalizeErrorSignature(handlerType, message, code);
  const cleanStack = stack
    ? sanitizeErrorText(
        stack
          .split('\n')
          .slice(0, 15)
          .join('\n')
          .slice(0, 3000),
      )
    : null;

  // 支持透传引擎 params、details 以及失败位置元数据
  const combinedMetadata: Record<string, unknown> = {
    ...(metadata ?? {}),
    ...(typeof anyErr?.params === 'object' && anyErr.params !== null ? { params: anyErr.params } : {}),
    ...(typeof anyErr?.details === 'object' && anyErr.details !== null ? { details: anyErr.details } : {}),
    ...(typeof anyErr?.failedActivityId === 'string' ? { failedActivityId: anyErr.failedActivityId } : {}),
    ...(typeof anyErr?.failedActivityName === 'string' ? { failedActivityName: anyErr.failedActivityName } : {}),
    ...(typeof anyErr?.checkpointActivityId === 'string' ? { checkpointActivityId: anyErr.checkpointActivityId } : {}),
    ...(typeof anyErr?.variablesSnapshot === 'object' && anyErr.variablesSnapshot !== null ? { variablesSnapshot: anyErr.variablesSnapshot } : {}),
  };

  return {
    code,
    message,
    stack: cleanStack,
    errorSignature,
    metadata: Object.keys(combinedMetadata).length > 0 ? combinedMetadata : null,
  };
}
