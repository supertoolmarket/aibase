import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  AI_SECURITY_OPTIONS_TOKEN,
  type AiSecurityModuleConfig,
  type PiiCategory,
  type PiiMaskResult,
  type PiiMaskerOptions,
} from '@supertoolmarket/ai-agent-core';

const DEFAULT_PII_CATEGORIES: PiiCategory[] = [
  'id_card',
  'phone',
  'bank_card',
  'email',
  'credential',
];

function passesLuhnCheck(digits: string): boolean {
  let sum = 0;
  let shouldDouble = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let digit = Number(digits[i]);
    if (shouldDouble) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
    shouldDouble = !shouldDouble;
  }
  return sum % 10 === 0;
}

/**
 * 对单段字符串执行 PII 脱敏掩码（M14 审计脱敏与 M15 出境脱敏共享同一规则引擎）
 */
export function maskPiiStringWithStats(
  value: string,
  options?: PiiMaskerOptions,
): PiiMaskResult<string> {
  if (!value || options?.enabled === false) {
    return { masked: value, maskedCount: 0, categories: [] };
  }

  const active = new Set<PiiCategory>(options?.categories || DEFAULT_PII_CATEGORIES);
  const hitCategories = new Set<PiiCategory>();
  let maskedCount = 0;
  let out = value;

  if (active.has('id_card')) {
    out = out.replace(
      /(?<!\d)([1-9]\d{5})(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])(\d{3}[\dXx])(?!\d)/g,
      (_m, prefix: string, suffix: string) => {
        maskedCount += 1;
        hitCategories.add('id_card');
        return `${prefix}********${suffix}`;
      },
    );
  }

  if (active.has('bank_card')) {
    out = out.replace(
      /(?<!\d)(\d{4})\d{8,11}(\d{4})(?!\d)/g,
      (full: string, prefix: string, suffix: string) => {
        if (options?.luhnCheckBankCard && !passesLuhnCheck(full)) {
          return full;
        }
        maskedCount += 1;
        hitCategories.add('bank_card');
        return `${prefix}********${suffix}`;
      },
    );
  }

  if (active.has('phone')) {
    out = out.replace(
      /(?<!\d)(1[3-9]\d)\d{4}(\d{4})(?!\d)/g,
      (_m, prefix: string, suffix: string) => {
        maskedCount += 1;
        hitCategories.add('phone');
        return `${prefix}****${suffix}`;
      },
    );
  }

  if (active.has('email')) {
    out = out.replace(
      /([A-Za-z0-9._%+-]{1,2})[A-Za-z0-9._%+-]*@([A-Za-z0-9.-]+\.[A-Za-z]{2,})/g,
      (_m, prefix: string, domain: string) => {
        maskedCount += 1;
        hitCategories.add('email');
        return `${prefix}***@${domain}`;
      },
    );
  }

  if (active.has('credential')) {
    out = out.replace(/\bsk-[A-Za-z0-9_-]{12,}\b/g, () => {
      maskedCount += 1;
      hitCategories.add('credential');
      return '[REDACTED]';
    });
    out = out.replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, () => {
      maskedCount += 1;
      hitCategories.add('credential');
      return 'Bearer [REDACTED]';
    });
    out = out.replace(
      /\b(password|passwd|secret|token|api_key|apikey|access_token|refresh_token)\s*([:=])\s*(['"]?)[^\s,'";}]+\3/gi,
      (_m, key: string, sep: string) => {
        maskedCount += 1;
        hitCategories.add('credential');
        return `${key}${sep}[REDACTED]`;
      },
    );
  }

  return {
    masked: out,
    maskedCount,
    categories: Array.from(hitCategories),
  };
}

export function maskPiiString(value: string, options?: PiiMaskerOptions): string {
  return maskPiiStringWithStats(value, options).masked;
}

function maskRecursive(
  value: unknown,
  options: PiiMaskerOptions | undefined,
  seen: WeakMap<object, unknown>,
  categories: Set<PiiCategory>,
  counters: { count: number },
  depth: number,
): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') {
    const res = maskPiiStringWithStats(value, options);
    counters.count += res.maskedCount;
    for (const c of res.categories) categories.add(c);
    return res.masked;
  }
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
    return value;
  }
  if (value instanceof Date) {
    return new Date(value.getTime());
  }
  if (depth >= 12) {
    return value;
  }
  if (Array.isArray(value)) {
    if (seen.has(value)) return seen.get(value);
    const arr: unknown[] = [];
    seen.set(value, arr);
    for (const item of value) {
      arr.push(maskRecursive(item, options, seen, categories, counters, depth + 1));
    }
    return arr;
  }
  if (typeof value === 'object') {
    if (seen.has(value)) return seen.get(value);
    const out: Record<string, unknown> = {};
    seen.set(value, out);
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = maskRecursive(v, options, seen, categories, counters, depth + 1);
    }
    return out;
  }
  return value;
}

export function maskPiiValue<T>(
  value: T,
  options?: PiiMaskerOptions,
): PiiMaskResult<T> {
  if (options?.enabled === false) {
    return { masked: value, maskedCount: 0, categories: [] };
  }
  const categories = new Set<PiiCategory>();
  const counters = { count: 0 };
  const masked = maskRecursive(
    value,
    options,
    new WeakMap<object, unknown>(),
    categories,
    counters,
    0,
  ) as T;
  return {
    masked,
    maskedCount: counters.count,
    categories: Array.from(categories),
  };
}

@Injectable()
export class PiiMaskerService {
  constructor(
    @Optional()
    @Inject(AI_SECURITY_OPTIONS_TOKEN)
    private readonly securityConfig?: AiSecurityModuleConfig,
  ) {}

  private mergeOptions(override?: PiiMaskerOptions): PiiMaskerOptions {
    return {
      ...this.securityConfig?.pii,
      ...override,
    };
  }

  maskText(text: string, override?: PiiMaskerOptions): PiiMaskResult<string> {
    return maskPiiStringWithStats(text, this.mergeOptions(override));
  }

  maskValue<T>(value: T, override?: PiiMaskerOptions): PiiMaskResult<T> {
    return maskPiiValue(value, this.mergeOptions(override));
  }

  maskMessages<T extends any[]>(
    messages: T,
    override?: PiiMaskerOptions,
  ): PiiMaskResult<T> {
    return maskPiiValue(messages, this.mergeOptions(override));
  }
}
