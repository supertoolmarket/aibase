// ─────────────────────────────────────────────────────────────────────────────
// core/repeat.ts — timer 重复表达式解析（R7）
//
// 支持：
//   R/<duration>[/<endDate>]        无限重复
//   R<n>/<duration>[/<endDate>]     最多 n 次（每次递减）
// duration = ISO 8601 持续时长（PT10S / P1D / PT1H30M …）
// 说明：cron 表达式属可选增强，第一版仅支持 ISO R 重复（引擎移植子集）。
// ─────────────────────────────────────────────────────────────────────────────

/** 将 ISO 8601 持续时长解析为毫秒；无法解析返回 null。 */
export function parseDurationMs(expr: string): number | null {
  const m = expr.match(
    /^P(?:(\d+)Y)?(?:(\d+)M)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?$/,
  );
  if (!m) return null;
  // 未匹配任何段（纯 "P"）视为非法。
  if (!m.slice(1).some((g) => g !== undefined)) return null;
  const days = parseInt(m[3] ?? '0', 10);
  const hours = parseInt(m[4] ?? '0', 10);
  const mins = parseInt(m[5] ?? '0', 10);
  const secs = parseFloat(m[6] ?? '0');
  return ((days * 24 + hours) * 60 + mins) * 60_000 + secs * 1_000;
}

export interface NextRepeat {
  /** 下次触发时间。 */
  time: Date;
  /** 递减后的 repeat 字符串（供重新写入 timer）。 */
  nextRepeat: string;
}

export interface ParsedIsoRepeat {
  count: number | null; // null 代表无限重复 (R/)
  durationMs: number;
  durationStr: string;
  startTime: Date | null;
  endTime: Date | null;
  endSuffix: string;
}

/**
 * 解析 ISO 8601 R 周期重复表达式。
 * 支持：
 *   R[n]/duration[/endDate]
 *   R[n]/startTime/duration[/endDate]
 */
export function parseIsoRepeat(repeat: string): ParsedIsoRepeat | null {
  if (!repeat.startsWith('R') && !repeat.startsWith('r')) return null;

  const parts = repeat.split('/');
  if (parts.length < 2 || parts.length > 4) return null;

  const countMatch = parts[0].match(/^R(\d*)$/i);
  if (!countMatch) return null;
  const countStr = countMatch[1]!;

  let durationStr: string;
  let startTimeStr: string | undefined;
  let endDateStr: string | undefined;

  if (parts.length === 2) {
    // R[n]/duration
    durationStr = parts[1];
  } else if (parts.length === 3) {
    if (parts[2].toUpperCase().startsWith('P')) {
      // R[n]/startTime/duration
      startTimeStr = parts[1];
      durationStr = parts[2];
    } else {
      // R[n]/duration/endDate
      durationStr = parts[1];
      endDateStr = parts[2];
    }
  } else {
    // parts.length === 4: R[n]/startTime/duration/endDate
    startTimeStr = parts[1];
    durationStr = parts[2];
    endDateStr = parts[3];
  }

  const durationMs = parseDurationMs(durationStr);
  if (!durationMs || durationMs <= 0) return null;

  let startTime: Date | null = null;
  if (startTimeStr !== undefined) {
    startTime = new Date(startTimeStr);
    if (isNaN(startTime.getTime())) return null;
  }

  let endTime: Date | null = null;
  if (endDateStr !== undefined) {
    endTime = new Date(endDateStr);
    if (isNaN(endTime.getTime())) return null;
  }

  const count = countStr === '' ? null : parseInt(countStr, 10);
  if (count !== null && Number.isNaN(count)) return null;

  const endSuffix = endDateStr ? `/${endDateStr}` : '';

  return {
    count,
    durationMs,
    durationStr,
    startTime,
    endTime,
    endSuffix,
  };
}

/**
 * 计算下一次触发时间与递减后的 repeat 字符串。
 * 当计数耗尽（R1 → 本次为最后一次）返回 null（表示不再重复）。
 */
export function computeNextRepeat(repeat: string, base: Date): NextRepeat | null {
  const parsed = parseIsoRepeat(repeat);
  if (!parsed) return null;

  const { count, durationMs, durationStr, startTime, endTime, endSuffix } = parsed;

  let time: Date;
  if (startTime) {
    time = new Date(startTime.getTime() + durationMs);
    if (time.getTime() <= base.getTime()) {
      const skipped = Math.floor((base.getTime() - time.getTime()) / durationMs) + 1;
      time = new Date(time.getTime() + skipped * durationMs);
    }
  } else {
    time = new Date(base.getTime() + durationMs);
  }

  if (endTime && time.getTime() >= endTime.getTime()) {
    return null;
  }

  if (count === null) {
    if (startTime) {
      return { time, nextRepeat: `R/${time.toISOString()}/${durationStr}${endSuffix}` };
    }
    return { time, nextRepeat: `R/${durationStr}${endSuffix}` };
  }

  if (count <= 1) return null;
  const remaining = count - 1;
  if (startTime) {
    return { time, nextRepeat: `R${remaining}/${time.toISOString()}/${durationStr}${endSuffix}` };
  }
  return { time, nextRepeat: `R${remaining}/${durationStr}${endSuffix}` };
}

/**
 * 预览接下来 count 次触发时间（UI cron/间隔「下次 N 次执行预览」，08 场景1）。
 * 有限次表达式耗尽或不可解析时提前结束，返回已算出的部分。
 */
export function previewNextRuns(repeat: string, base: Date, count: number): Date[] {
  const runs: Date[] = [];
  let cursor = base;
  let expr: string | null = repeat;
  for (let i = 0; i < count && expr; i++) {
    const next = computeNextRepeat(expr, cursor);
    if (!next) break;
    runs.push(next.time);
    cursor = next.time;
    expr = next.nextRepeat;
  }
  return runs;
}

/**
 * 计算作业在指定时刻完成后的下一次调度计划点。
 * 对齐执行器的周期相位算法：
 * 1. 优先以原定计划点 base（job.scheduledTime ?? job.dueTime）为周期相位基准，杜绝 Handler 执行耗时引起周期漂移；
 * 2. 若任务执行超时（计算出的下次时间 <= now），自动按原周期相位向前跳过已过期周期（维持原有相位，不漂移）；
 * 3. 校验有效截止时间 endDate（若达到上界则返回 null）；
 * 4. 支持 ISO 8601 R 周期与外部 Cron 表达式（通过注入的 computeRepeat 委托）；
 * 5. 若耗尽或无有效未来时间则返回 null。
 */
export function computeNextJobRun(
  repeat: string,
  base: Date,
  now: Date,
  endDate?: Date | null,
  computeRepeatFn: (repeat: string, base: Date) => NextRepeat | null = computeNextRepeat,
): { time: Date; nextRepeat: string } | null {
  let next = computeRepeatFn(repeat, base);
  const parsedIso = parseIsoRepeat(repeat);
  let effectiveEndMs: number | undefined;
  if (endDate && !isNaN(endDate.getTime())) {
    effectiveEndMs = endDate.getTime();
  }
  if (parsedIso?.endTime && !isNaN(parsedIso.endTime.getTime())) {
    effectiveEndMs = effectiveEndMs !== undefined
      ? Math.min(effectiveEndMs, parsedIso.endTime.getTime())
      : parsedIso.endTime.getTime();
  }

  if (next && next.time.getTime() <= now.getTime()) {
    if (parsedIso) {
      // ISO 8601 R 周期（含带起点与带截止时间）：按原周期相位直接计算未来计划点
      const anchor = parsedIso.startTime && !isNaN(parsedIso.startTime.getTime()) && base.getTime() < parsedIso.startTime.getTime()
        ? parsedIso.startTime
        : base;
      const diffMs = Math.max(0, now.getTime() - anchor.getTime());
      const cycles = Math.floor(diffMs / parsedIso.durationMs) + 1;
      const targetTime = new Date(anchor.getTime() + cycles * parsedIso.durationMs);

      // 剩余执行次数：本次成功执行仅扣减 1 次；跳过过期点仅调整时间
      if (parsedIso.count !== null) {
        const remaining = parsedIso.count - 1;
        if (remaining <= 0) {
          next = null;
        } else {
          const nextRepeat = parsedIso.startTime
            ? `R${remaining}/${targetTime.toISOString()}/${parsedIso.durationStr}${parsedIso.endSuffix}`
            : `R${remaining}/${parsedIso.durationStr}${parsedIso.endSuffix}`;
          next = { time: targetTime, nextRepeat };
        }
      } else {
        const nextRepeat = parsedIso.startTime
          ? `R/${targetTime.toISOString()}/${parsedIso.durationStr}${parsedIso.endSuffix}`
          : `R/${parsedIso.durationStr}${parsedIso.endSuffix}`;
        next = { time: targetTime, nextRepeat };
      }

      // 校验是否达到截止上界（严格 < effectiveEndMs）
      if (next && effectiveEndMs !== undefined && next.time.getTime() >= effectiveEndMs) {
        next = null;
      }
    } else if (!repeat.startsWith('R') && !repeat.startsWith('r')) {
      // Cron: 直接计算严格晚于当前完成时间的下一计划点
      const direct = computeRepeatFn(repeat, now);
      next = direct && direct.time.getTime() > now.getTime() ? direct : null;
    } else {
      let cursor = next.time;
      let iter = 0;
      const MAX_SKIP_ITERATIONS = 500;
      let currentExpr = next.nextRepeat;
      while (cursor.getTime() <= now.getTime() && iter < MAX_SKIP_ITERATIONS) {
        iter++;
        const step = computeRepeatFn(currentExpr, cursor);
        if (!step || step.time.getTime() <= cursor.getTime()) {
          break;
        }
        cursor = step.time;
        currentExpr = step.nextRepeat;
        next = {
          time: step.time,
          nextRepeat: step.nextRepeat,
        };
      }
      if (next && next.time.getTime() <= now.getTime()) {
        const direct = computeRepeatFn(repeat, now);
        if (direct && direct.time.getTime() > now.getTime()) {
          next = direct;
        } else {
          next = null;
        }
      }
    }
  }

  if (
    next &&
    next.time.getTime() > now.getTime() &&
    (effectiveEndMs === undefined || next.time.getTime() < effectiveEndMs)
  ) {
    return next;
  }
  return null;
}
