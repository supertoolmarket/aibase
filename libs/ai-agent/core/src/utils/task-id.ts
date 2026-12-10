/**
 * AI 任务与账本前缀主键生成与校验工具 (21 位无偏 Base62)
 *
 * 与宿主 `server/common/utils/id.ts` 对齐：<prefix>_<21位Base62>
 * 同构支持 Node.js 与浏览器环境。
 */

const BASE62_ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const BASE62_RADIX = BASE62_ALPHABET.length; // 62
const BASE62_SIZE = 21;
const REJECT_THRESHOLD = 248; // 62 * 4 = 248

export const AI_ID_PREFIXES = {
  aiSession: 'aisess',
  aiMessage: 'aimsg',
  aiTaskRun: 'aitask',
  aiStepLedger: 'ailedg',
  aiInterventionTicket: 'aiint',
  aiAuditLog: 'aiaud',
} as const;

export type AiIdPrefix = (typeof AI_ID_PREFIXES)[keyof typeof AI_ID_PREFIXES];

function getRandomBytes(length: number): Uint8Array {
  const buf = new Uint8Array(length);
  if (typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(buf);
    return buf;
  }
  for (let i = 0; i < length; i++) {
    buf[i] = Math.floor(Math.random() * 256);
  }
  return buf;
}

function randomBase62(size: number): string {
  let out = '';
  while (out.length < size) {
    const bytes = getRandomBytes(size);
    for (let i = 0; i < bytes.length && out.length < size; i++) {
      const b = bytes[i];
      if (b < REJECT_THRESHOLD) {
        out += BASE62_ALPHABET[b % BASE62_RADIX];
      }
    }
  }
  return out;
}

/** 按前缀生成 21 位 Base62 ID */
export function generatePrefixedBase62Id(prefix: string): string {
  return `${prefix}_${randomBase62(BASE62_SIZE)}`;
}

/** 生成标准任务运行实例 ID (`aitask_<21位Base62>`) */
export function newAiTaskId(): string {
  return generatePrefixedBase62Id(AI_ID_PREFIXES.aiTaskRun);
}

/** 生成标准步骤账本 ID (`ailedg_<21位Base62>`) */
export function newAiStepLedgerId(): string {
  return generatePrefixedBase62Id(AI_ID_PREFIXES.aiStepLedger);
}

/** 生成标准会话 ID (`aisess_<21位Base62>`) */
export function newAiSessionId(): string {
  return generatePrefixedBase62Id(AI_ID_PREFIXES.aiSession);
}

/** 生成标准消息 ID (`aimsg_<21位Base62>`) */
export function newAiMessageId(): string {
  return generatePrefixedBase62Id(AI_ID_PREFIXES.aiMessage);
}

/** 生成人工接管工单 ID (`aiint_<21位Base62>`) */
export function newAiInterventionId(): string {
  return generatePrefixedBase62Id(AI_ID_PREFIXES.aiInterventionTicket);
}

/** 生成审计日志 ID (`aiaud_<21位Base62>`) */
export function newAiAuditId(): string {
  return generatePrefixedBase62Id(AI_ID_PREFIXES.aiAuditLog);
}

/** 校验给定值是否匹配指定前缀的 21 位 Base62 ID */
export function isPrefixedBase62Id(id: unknown, prefix: string): id is string {
  if (typeof id !== 'string') return false;
  const escaped = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`^${escaped}_[0-9A-Za-z]{${BASE62_SIZE}}$`).test(id);
}

/** 校验任务 ID 格式 (`aitask_<21位Base62>`) */
export function isAiTaskId(id: unknown): id is string {
  return isPrefixedBase62Id(id, AI_ID_PREFIXES.aiTaskRun);
}

/** 校验步骤账本 ID 格式 (`ailedg_<21位Base62>`) */
export function isAiStepLedgerId(id: unknown): id is string {
  return isPrefixedBase62Id(id, AI_ID_PREFIXES.aiStepLedger);
}
