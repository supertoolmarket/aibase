import {
  Injectable,
  Logger,
  type CallHandler,
  type ExecutionContext,
  type NestInterceptor,
} from '@nestjs/common';
import { Observable } from 'rxjs';
import { tap } from 'rxjs/operators';

/**
 * 纯函数分位数计算（用于 P50 / P95 TTFT 与耗时聚合）
 */
export function computePercentile(values: readonly number[], p: number): number {
  const valid = values
    .filter((v) => typeof v === 'number' && Number.isFinite(v) && v >= 0)
    .sort((a, b) => a - b);
  if (valid.length === 0) return 0;
  const clampedP = Math.max(0, Math.min(100, p));
  const idx = Math.ceil((clampedP / 100) * valid.length) - 1;
  return Math.round(valid[Math.max(0, Math.min(valid.length - 1, idx))]);
}

export interface AiTurnTimerHandle {
  markFirstToken(): number | undefined;
  getTtftMs(): number | undefined;
  finish(): { ttftMs?: number; totalDurationMs: number };
  measureStep<T>(name: string, fn: () => Promise<T>): Promise<{ result: T; durationMs: number }>;
}

export interface AiMetricSample {
  tenantId: string;
  modelId: string;
  ttftMs?: number;
  totalDurationMs: number;
  promptTokens: number;
  completionTokens: number;
  estimatedCostCny: number;
  ok: boolean;
  timestamp: number;
}

/**
 * M33 首字延迟 (TTFT) 与全链路耗时打点采集服务 ([REQ-09-04])
 */
@Injectable()
export class AiMetricsCollectorService {
  private readonly samples = new Map<string, AiMetricSample[]>();
  private readonly maxSamplesPerTenant = 1000;

  startTimer(): AiTurnTimerHandle {
    const startMs = performance.now();
    let firstTokenMs: number | undefined;

    return {
      markFirstToken: () => {
        if (firstTokenMs === undefined) {
          firstTokenMs = Math.max(0, Math.round(performance.now() - startMs));
        }
        return firstTokenMs;
      },
      getTtftMs: () => firstTokenMs,
      finish: () => ({
        ttftMs: firstTokenMs,
        totalDurationMs: Math.max(0, Math.round(performance.now() - startMs)),
      }),
      measureStep: async <T>(_name: string, fn: () => Promise<T>) => {
        const t0 = performance.now();
        const result = await fn();
        return {
          result,
          durationMs: Math.max(0, Math.round(performance.now() - t0)),
        };
      },
    };
  }

  recordSample(sample: Omit<AiMetricSample, 'timestamp'>): void {
    const list = this.samples.get(sample.tenantId) || [];
    list.push({ ...sample, timestamp: Date.now() });
    if (list.length > this.maxSamplesPerTenant) {
      list.splice(0, list.length - this.maxSamplesPerTenant);
    }
    this.samples.set(sample.tenantId, list);
  }

  getLatencySummary(tenantId: string): {
    sampleCount: number;
    avgTtftMs: number;
    p50TtftMs: number;
    p95TtftMs: number;
    avgTotalDurationMs: number;
    errorRate: number;
  } {
    const list = this.samples.get(tenantId) || [];
    if (list.length === 0) {
      return {
        sampleCount: 0,
        avgTtftMs: 0,
        p50TtftMs: 0,
        p95TtftMs: 0,
        avgTotalDurationMs: 0,
        errorRate: 0,
      };
    }

    const ttfts = list
      .map((s) => s.ttftMs)
      .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
    const totalDurations = list.map((s) => s.totalDurationMs);
    const errCount = list.filter((s) => !s.ok).length;

    const avgTtftMs =
      ttfts.length > 0 ? Math.round(ttfts.reduce((a, b) => a + b, 0) / ttfts.length) : 0;
    const avgTotalDurationMs = Math.round(
      totalDurations.reduce((a, b) => a + b, 0) / list.length,
    );

    return {
      sampleCount: list.length,
      avgTtftMs,
      p50TtftMs: computePercentile(ttfts, 50),
      p95TtftMs: computePercentile(ttfts, 95),
      avgTotalDurationMs,
      errorRate: Number((errCount / list.length).toFixed(4)),
    };
  }
}

/**
 * REST 接口耗时监控拦截器：写入 X-Response-Time-Ms 响应头
 */
@Injectable()
export class AiMetricsInterceptor implements NestInterceptor {
  private readonly logger = new Logger(AiMetricsInterceptor.name);

  intercept(context: ExecutionContext, next: CallHandler): Observable<any> {
    const t0 = performance.now();
    const http = context.switchToHttp();
    const req = http.getRequest();
    const res = http.getResponse();

    return next.handle().pipe(
      tap({
        next: () => {
          const ms = Math.max(0, Math.round(performance.now() - t0));
          if (res && typeof res.setHeader === 'function' && !res.headersSent) {
            res.setHeader('X-Response-Time-Ms', String(ms));
          }
          if (ms > 3000) {
            this.logger.warn(
              `[AiMetrics] Slow REST request ${req?.method || ''} ${req?.url || ''}: ${ms}ms`,
            );
          }
        },
        error: () => {
          const ms = Math.max(0, Math.round(performance.now() - t0));
          if (res && typeof res.setHeader === 'function' && !res.headersSent) {
            res.setHeader('X-Response-Time-Ms', String(ms));
          }
        },
      }),
    );
  }
}
