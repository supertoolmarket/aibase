import { maskPiiString } from '../security/pii-masker';

const SENSITIVE_KEYS = new Set([
  'password',
  'passwd',
  'secret',
  'token',
  'apikey',
  'api_key',
  'credential',
  'authorization',
  'cookie',
  'setcookie',
  'set_cookie',
  'privatekey',
  'private_key',
  'accesskey',
  'access_key',
  'secretkey',
  'secret_key',
  'accesstoken',
  'access_token',
  'refreshtoken',
  'refresh_token',
  'sessionid',
  'session_id',
  'actionticket',
  'action_ticket',
  'clientsecret',
  'client_secret',
]);

export const MAX_AI_AUDIT_SNAPSHOT_BYTES = 32 * 1024;

function isSensitiveKey(key: string): boolean {
  const normalized = key.toLowerCase().replace(/[-_\s]/g, '');
  if (SENSITIVE_KEYS.has(normalized) || SENSITIVE_KEYS.has(key.toLowerCase())) {
    return true;
  }
  return (
    normalized.includes('password') ||
    normalized.includes('secret') ||
    normalized.includes('apikey') ||
    normalized.includes('accesstoken') ||
    normalized.includes('refreshtoken') ||
    normalized.includes('privatekey')
  );
}

function sanitizeRecursive(
  value: unknown,
  seen: WeakSet<object>,
  depth: number,
): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return maskPiiString(value);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value === 'bigint') return value.toString();
  if (value instanceof Date) return value.toISOString();
  if (value instanceof Error) {
    return {
      name: value.name,
      message: maskPiiString(value.message),
    };
  }
  if (depth >= 8) {
    return '[MaxDepth]';
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeRecursive(item, seen, depth + 1));
  }
  if (typeof value === 'object') {
    if (seen.has(value)) {
      return '[Circular]';
    }
    seen.add(value);
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      if (isSensitiveKey(key)) {
        out[key] = '***';
      } else {
        out[key] = sanitizeRecursive(val, seen, depth + 1);
      }
    }
    return out;
  }
  return String(value);
}

/**
 * 递归脱敏审计快照，并在序列化后超过 32KB 时安全截断，防止超大模型载荷写爆审计表。
 */
export function sanitizeAiAuditSnapshot(
  value: unknown,
  maxBytes: number = MAX_AI_AUDIT_SNAPSHOT_BYTES,
): unknown {
  if (value === undefined || value === null) return null;
  const sanitized = sanitizeRecursive(value, new WeakSet<object>(), 0);
  const serialized = JSON.stringify(sanitized);
  const byteLength = Buffer.byteLength(serialized, 'utf8');
  if (byteLength <= maxBytes) {
    return sanitized;
  }
  const previewBudget = Math.max(256, maxBytes - 256);
  const previewBuffer = Buffer.from(serialized, 'utf8').subarray(0, previewBudget);
  return {
    _truncated: true,
    originalSizeBytes: byteLength,
    preview: previewBuffer.toString('utf8'),
  };
}
