import { randomBytes } from 'node:crypto';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  AI_OPS_TRACE_PROVIDER_TOKEN,
  type AiOpsDashboardSummary,
  type AiOpsTraceProvider,
  type AiOpsTraceQueryFilter,
  type AiStorageRequestContext,
  type AiTraceRecord,
  type AiTraceSpan,
  type AiTraceSpanKind,
} from '@supertoolmarket/ai-agent-core';
import { computePercentile } from './metrics.interceptor';

function genHexId(bytes: number): string {
  return randomBytes(bytes).toString('hex');
}

export interface TraceSpanHandle {
  spanId: string;
  end(
    status?: 'ok' | 'error' | 'blocked',
    extraAttrs?: Record<string, string | number | boolean | null>,
    errorMessage?: string,
  ): void;
}

export class AiTraceBuilder {
  public readonly traceId: string;
  public readonly rootSpanId: string;
  private readonly startPerfMs: number;
  private readonly spans: AiTraceSpan[] = [];

  constructor(
    public readonly meta: {
      traceId?: string;
      tenantId: string;
      memberId?: string | null;
      sessionId?: string | null;
      taskId?: string | null;
      modelId?: string | null;
    },
  ) {
    this.traceId = meta.traceId || genHexId(16);
    this.rootSpanId = genHexId(8);
    this.startPerfMs = performance.now();
  }

  startSpan(
    kind: AiTraceSpanKind,
    name: string,
    parentSpanId?: string | null,
    attributes?: Record<string, string | number | boolean | null>,
  ): TraceSpanHandle {
    const spanId = genHexId(8);
    const spanStartMs = performance.now();
    const startOffsetMs = Math.max(0, Math.round(spanStartMs - this.startPerfMs));
    let ended = false;

    return {
      spanId,
      end: (
        status: 'ok' | 'error' | 'blocked' = 'ok',
        extraAttrs?: Record<string, string | number | boolean | null>,
        errorMessage?: string,
      ) => {
        if (ended) return;
        ended = true;
        this.spans.push({
          spanId,
          parentSpanId: parentSpanId ?? this.rootSpanId,
          name,
          kind,
          startOffsetMs,
          durationMs: Math.max(0, Math.round(performance.now() - spanStartMs)),
          status,
          attributes:
            attributes || extraAttrs ? { ...(attributes || {}), ...(extraAttrs || {}) } : undefined,
          ...(errorMessage ? { errorMessage } : {}),
        });
      },
    };
  }

  buildRecord(summary: {
    status: 'ok' | 'error' | 'blocked';
    ttftMs?: number | null;
    totalDurationMs?: number;
    promptTokens?: number;
    completionTokens?: number;
    estimatedCostCny?: number;
    errorMessage?: string | null;
    sampledReason: 'random' | 'error' | 'slow' | 'forced';
  }): Omit<AiTraceRecord, 'id' | 'createdAt'> {
    const totalDurationMs =
      summary.totalDurationMs ?? Math.max(0, Math.round(performance.now() - this.startPerfMs));

    const rootSpan: AiTraceSpan = {
      spanId: this.rootSpanId,
      parentSpanId: null,
      name: 'ai.chat.turn',
      kind: 'chat_turn',
      startOffsetMs: 0,
      durationMs: totalDurationMs,
      status: summary.status,
      attributes: {
        ...(this.meta.modelId ? { modelId: this.meta.modelId } : {}),
        ...(summary.ttftMs !== undefined && summary.ttftMs !== null
          ? { ttftMs: summary.ttftMs }
          : {}),
      },
      ...(summary.errorMessage ? { errorMessage: summary.errorMessage } : {}),
    };

    return {
      traceId: this.traceId,
      tenantId: this.meta.tenantId,
      memberId: this.meta.memberId ?? null,
      sessionId: this.meta.sessionId ?? null,
      taskId: this.meta.taskId ?? null,
      modelId: this.meta.modelId ?? null,
      status: summary.status,
      ttftMs: summary.ttftMs ?? null,
      totalDurationMs,
      promptTokens: summary.promptTokens ?? 0,
      completionTokens: summary.completionTokens ?? 0,
      estimatedCostCny: summary.estimatedCostCny ?? 0,
      errorMessage: summary.errorMessage ?? null,
      spans: [rootSpan, ...this.spans],
      sampledReason: summary.sampledReason,
    };
  }
}

/**
 * 内存兜底 Trace 适配器（支持零数据库单测与轻量宿主）
 */
export class InMemoryAiOpsTraceProvider implements AiOpsTraceProvider {
  private readonly records: AiTraceRecord[] = [];
  private seq = 0;

  async saveTrace(
    _ctx: AiStorageRequestContext,
    record: Omit<AiTraceRecord, 'id' | 'createdAt'>,
  ): Promise<AiTraceRecord> {
    const idx = this.records.findIndex(
      (r) => r.tenantId === record.tenantId && r.traceId === record.traceId,
    );
    const saved: AiTraceRecord = {
      ...record,
      id: idx >= 0 ? this.records[idx].id : `aitrc_${++this.seq}`,
      createdAt: idx >= 0 ? this.records[idx].createdAt : new Date().toISOString(),
    };
    if (idx >= 0) {
      this.records[idx] = saved;
    } else {
      this.records.unshift(saved);
      if (this.records.length > 2000) {
        this.records.length = 2000;
      }
    }
    return saved;
  }

  async listTraces(
    ctx: AiStorageRequestContext,
    filter?: AiOpsTraceQueryFilter,
  ): Promise<AiTraceRecord[]> {
    const limit = Math.max(1, Math.min(100, filter?.limit ?? 30));
    const offset = Math.max(0, filter?.offset ?? 0);
    return this.records
      .filter((r) => {
        if (r.tenantId !== ctx.tenantId) return false;
        if (filter?.status && r.status !== filter.status) return false;
        if (filter?.modelId && r.modelId !== filter.modelId) return false;
        return true;
      })
      .slice(offset, offset + limit);
  }

  async getTraceById(
    ctx: AiStorageRequestContext,
    traceId: string,
  ): Promise<AiTraceRecord | null> {
    return (
      this.records.find(
        (r) => r.tenantId === ctx.tenantId && (r.traceId === traceId || r.id === traceId),
      ) || null
    );
  }

  async getMetricsSummary(
    ctx: AiStorageRequestContext,
    days = 30,
  ): Promise<{
    latency: AiOpsDashboardSummary['latency'];
    modelBreakdown: AiOpsDashboardSummary['modelBreakdown'];
  }> {
    const cutoff = Date.now() - Math.max(1, days) * 86_400_000;
    const rows = this.records.filter(
      (r) => r.tenantId === ctx.tenantId && new Date(r.createdAt).getTime() >= cutoff,
    );
    if (rows.length === 0) {
      return {
        latency: {
          sampleCount: 0,
          avgTtftMs: 0,
          p50TtftMs: 0,
          p95TtftMs: 0,
          avgTotalDurationMs: 0,
          errorRate: 0,
        },
        modelBreakdown: [],
      };
    }

    const ttfts = rows
      .map((r) => r.ttftMs)
      .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
    const avgTtftMs =
      ttfts.length > 0 ? Math.round(ttfts.reduce((a, b) => a + b, 0) / ttfts.length) : 0;
    const avgTotalDurationMs = Math.round(
      rows.reduce((a, r) => a + r.totalDurationMs, 0) / rows.length,
    );
    const errCount = rows.filter((r) => r.status !== 'ok').length;

    const byModel = new Map<
      string,
      { requests: number; totalTokens: number; estimatedCostCny: number; ttfts: number[] }
    >();
    for (const r of rows) {
      const m = r.modelId || 'unknown';
      const entry = byModel.get(m) || {
        requests: 0,
        totalTokens: 0,
        estimatedCostCny: 0,
        ttfts: [],
      };
      entry.requests += 1;
      entry.totalTokens += (r.promptTokens || 0) + (r.completionTokens || 0);
      entry.estimatedCostCny += r.estimatedCostCny || 0;
      if (typeof r.ttftMs === 'number') entry.ttfts.push(r.ttftMs);
      byModel.set(m, entry);
    }

    return {
      latency: {
        sampleCount: rows.length,
        avgTtftMs,
        p50TtftMs: computePercentile(ttfts, 50),
        p95TtftMs: computePercentile(ttfts, 95),
        avgTotalDurationMs,
        errorRate: Number((errCount / rows.length).toFixed(4)),
      },
      modelBreakdown: Array.from(byModel.entries()).map(([modelId, info]) => ({
        modelId,
        requests: info.requests,
        totalTokens: info.totalTokens,
        estimatedCostCny: Number(info.estimatedCostCny.toFixed(4)),
        avgTtftMs:
          info.ttfts.length > 0
            ? Math.round(info.ttfts.reduce((a, b) => a + b, 0) / info.ttfts.length)
            : 0,
      })),
    };
  }
}

/**
 * M33 分布式链路追踪与 OpenTelemetry 瀑布流服务 ([REQ-09-05])
 */
@Injectable()
export class OtelTracingService {
  private readonly logger = new Logger(OtelTracingService.name);
  private readonly fallbackProvider = new InMemoryAiOpsTraceProvider();
  private sampleRate: number;

  constructor(
    @Optional()
    @Inject(AI_OPS_TRACE_PROVIDER_TOKEN)
    private readonly provider?: AiOpsTraceProvider,
  ) {
    const envRate = Number(process.env.AI_TRACE_SAMPLE_RATE);
    this.sampleRate =
      Number.isFinite(envRate) && envRate >= 0 && envRate <= 1 ? envRate : 0.2;
  }

  private getProvider(): AiOpsTraceProvider {
    return this.provider || this.fallbackProvider;
  }

  setSampleRate(rate: number): void {
    if (Number.isFinite(rate) && rate >= 0 && rate <= 1) {
      this.sampleRate = rate;
    }
  }

  startTrace(
    ctx: AiStorageRequestContext,
    meta?: {
      traceId?: string;
      sessionId?: string | null;
      taskId?: string | null;
      modelId?: string | null;
    },
  ): AiTraceBuilder {
    return new AiTraceBuilder({
      traceId: meta?.traceId,
      tenantId: ctx.tenantId,
      memberId: ctx.memberId ?? null,
      sessionId: meta?.sessionId ?? null,
      taskId: meta?.taskId ?? null,
      modelId: meta?.modelId ?? null,
    });
  }

  /**
   * 采样率防膨胀判定：
   * - 任何错误/阻断请求：100% 强制落盘
   * - 慢请求（TTFT > 3000ms 或总耗时 > 15000ms）：100% 强制落盘
   * - 正常请求：按 sampleRate 概率落盘
   */
  async finishAndPersist(
    ctx: AiStorageRequestContext,
    builder: AiTraceBuilder,
    summary: {
      status: 'ok' | 'error' | 'blocked';
      ttftMs?: number | null;
      totalDurationMs?: number;
      promptTokens?: number;
      completionTokens?: number;
      estimatedCostCny?: number;
      errorMessage?: string | null;
      forceSample?: boolean;
      randomFn?: () => number;
    },
  ): Promise<AiTraceRecord | null> {
    const totalDurationMs = summary.totalDurationMs ?? 0;
    const isError = summary.status !== 'ok';
    const isSlow =
      (typeof summary.ttftMs === 'number' && summary.ttftMs > 3000) ||
      totalDurationMs > 15_000;

    let sampledReason: 'random' | 'error' | 'slow' | 'forced' | null = null;
    if (isError) {
      sampledReason = 'error';
    } else if (isSlow) {
      sampledReason = 'slow';
    } else if (summary.forceSample) {
      sampledReason = 'forced';
    } else {
      const rand = summary.randomFn ? summary.randomFn() : Math.random();
      if (rand < this.sampleRate) {
        sampledReason = 'random';
      }
    }

    if (!sampledReason) return null;

    const recordInput = builder.buildRecord({
      ...summary,
      sampledReason,
    });

    const otlpEndpoint = process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
    if (otlpEndpoint) {
      void this.pushOtlpAsync(otlpEndpoint, recordInput).catch((err: any) =>
        this.logger.debug(`OTLP export skipped: ${err?.message || err}`),
      );
    }

    try {
      return await this.getProvider().saveTrace(ctx, recordInput);
    } catch (err: any) {
      this.logger.debug(`[OtelTracing] Failed to persist trace: ${err?.message || err}`);
      return null;
    }
  }

  private async pushOtlpAsync(
    endpoint: string,
    record: Omit<AiTraceRecord, 'id' | 'createdAt'>,
  ): Promise<void> {
    const url = endpoint.endsWith('/v1/traces')
      ? endpoint
      : `${endpoint.replace(/\/+$/, '')}/v1/traces`;
    const baseNs =
      BigInt(Math.max(0, Date.now() - Math.max(0, record.totalDurationMs || 0))) * 1_000_000n;
    const payload = {
      resourceSpans: [
        {
          resource: {
            attributes: [
              { key: 'service.name', value: { stringValue: 'dabi-bpm-ai-agent' } },
              { key: 'tenant.id', value: { stringValue: record.tenantId } },
            ],
          },
          scopeSpans: [
            {
              scope: { name: 'stm-ai-agent', version: '1.0.0' },
              spans: record.spans.map((s) => ({
                traceId: record.traceId,
                spanId: s.spanId,
                parentSpanId: s.parentSpanId || undefined,
                name: s.name,
                startTimeUnixNano: String(baseNs + BigInt(s.startOffsetMs) * 1_000_000n),
                endTimeUnixNano: String(
                  baseNs + BigInt(s.startOffsetMs + s.durationMs) * 1_000_000n,
                ),
                status: { code: s.status === 'ok' ? 1 : 2, message: s.errorMessage },
              })),
            },
          ],
        },
      ],
    };
    await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(5000),
    });
  }

  async listTraces(
    ctx: AiStorageRequestContext,
    filter?: AiOpsTraceQueryFilter,
  ): Promise<AiTraceRecord[]> {
    return this.getProvider().listTraces(ctx, filter);
  }

  async getTraceById(
    ctx: AiStorageRequestContext,
    traceId: string,
  ): Promise<AiTraceRecord | null> {
    return this.getProvider().getTraceById(ctx, traceId);
  }

  async getMetricsSummary(
    ctx: AiStorageRequestContext,
    days = 30,
  ): Promise<{
    latency: AiOpsDashboardSummary['latency'];
    modelBreakdown: AiOpsDashboardSummary['modelBreakdown'];
  }> {
    return this.getProvider().getMetricsSummary(ctx, days);
  }
}
