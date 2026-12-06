/**
 * 审计日志脱敏工具
 * 识别常见敏感字段，自动将其替换为脱敏掩码，保证敏感明文零落库
 */

const REDACTED = '******';

const SENSITIVE_PATTERNS: RegExp[] = [
  /password/i,
  /secret/i,
  /token/i,
  /apikey/i,
  /api_key/i,
  /credential/i,
  /private_key/i,
  /privatekey/i,
  /\bssn\b/i,
  /credit_?card/i,
];

export function isSensitiveKey(key: string, sensitiveColumns?: string[]): boolean {
  if (sensitiveColumns?.includes(key)) return true;
  return SENSITIVE_PATTERNS.some((p) => p.test(key));
}

/**
 * 递归脱敏对象中的敏感字段
 */
export function sanitizeForAudit<T>(data: T, sensitiveColumns?: string[]): T {
  if (data === null || data === undefined) return data;
  if (Array.isArray(data)) {
    return data.map((item) => sanitizeForAudit(item, sensitiveColumns)) as unknown as T;
  }
  if (typeof data !== 'object') return data;

  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(data as Record<string, unknown>)) {
    if (isSensitiveKey(key, sensitiveColumns)) {
      result[key] = REDACTED;
    } else if (value !== null && typeof value === 'object') {
      result[key] = sanitizeForAudit(value, sensitiveColumns);
    } else {
      result[key] = value;
    }
  }
  return result as T;
}
