// ─────────────────────────────────────────────────────────────────────────────
// repeat.ts — 任务频率解析（cron + ISO 8601 重复）
//
// 任务定义表的 cron_or_repeat 支持两种写法：
//   · cron 表达式（非 R 开头）：如 '0 3 * * *'（每天 3 点）、'*/5 * * * *'（每 5 分钟）—— 用 cron-parser
//   · ISO 8601 重复（R 开头）：如 'R/PT5M'（每 5 分钟）—— 用 pg-scheduler 核心 computeNextRepeat
// 供 Scheduler 注入 computeRepeat，并用于「下次执行时间」预览。
// ─────────────────────────────────────────────────────────────────────────────
import { computeNextRepeat, type NextRepeat } from '@supertoolmarket/pg-scheduler';

// cron-parser v5+：CronExpressionParser.parse(expr, { currentDate })
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let cronParser: any = null;
function getCronParser(): any {
  if (cronParser === null) {
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const mod = require('cron-parser');
      cronParser = mod.CronExpressionParser ?? mod;
    } catch {
      cronParser = false;
    }
  }
  return cronParser;
}

/**
 * 计算下一次触发时间与递减后的 repeat 字符串（Scheduler 注入用）。
 * 无法解析返回 null（任务不再重复）。
 */
export function platformComputeRepeat(repeat: string, base: Date): NextRepeat | null {
  if (!repeat || !repeat.trim()) return null;
  const trimmed = repeat.trim();
  if (trimmed.startsWith('R')) {
    return computeNextRepeat(trimmed, base);
  }
  // Support optional leading TZ=<iana> or CRON_TZ=<iana> prefix for deterministic timezone scheduling
  let tz: string | undefined;
  let cronExpr = trimmed;
  const tzMatch = /^(?:CRON_)?TZ=([^\s]+)\s+(.+)$/.exec(trimmed);
  if (tzMatch) {
    tz = tzMatch[1];
    cronExpr = tzMatch[2].trim();
  }
  // cron
  const cp = getCronParser();
  if (!cp) return null;
  try {
    const parseFn = cp.parse ?? cp.parseExpression;
    if (!parseFn) return null;
    const interval = parseFn(cronExpr, tz ? { currentDate: base, tz } : { currentDate: base });
    const time = interval.next().toDate() as Date;
    return { time, nextRepeat: repeat };
  } catch {
    return null;
  }
}

/** 校验频率表达式是否可解析（PATCH 校验用）。 */
export function isValidRepeat(repeat: string): boolean {
  if (!repeat || typeof repeat !== 'string') return false;
  return platformComputeRepeat(repeat, new Date()) !== null;
}

/** 预览接下来 count 次触发时间（页面「下次执行预览」）。 */
export function previewRuns(repeat: string, base: Date, count: number): Date[] {
  const runs: Date[] = [];
  let cursor = base;
  let expr: string | null = repeat;
  for (let i = 0; i < count && expr; i++) {
    const next: NextRepeat | null = platformComputeRepeat(expr, cursor);
    if (!next) break;
    runs.push(next.time);
    cursor = next.time;
    expr = next.nextRepeat;
  }
  return runs;
}
