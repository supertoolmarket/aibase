import React, { useState, useMemo } from 'react';
import {
  Bug,
  X,
  Copy,
  Check,
  Terminal,
  Wrench,
  Gauge,
  FileJson,
  Clock,
  Sparkles,
  CheckCircle2,
  XCircle,
} from 'lucide-react';
import type { AiDebugProbeSnapshot } from '@supertoolmarket/ai-agent-core';
import type { AiChatMessage } from '../components/AiMessageList';

export interface AiDevToolsDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  messages: AiChatMessage[];
  probe?: AiDebugProbeSnapshot | null;
  locale?: string;
}

type DevToolsTab = 'prompt' | 'tools' | 'telemetry' | 'raw';

/**
 * M23 开发者就地调试器与全链路探针抽屉 (REQ-09-10)
 * 4 大核心透视面板：上下文 Prompt / 工具调用时间线 / Token 与性能 / 原始快照
 */
export function AiDevToolsDrawer({
  open,
  onOpenChange,
  messages = [],
  probe: explicitProbe,
  locale = 'zh-CN',
}: AiDevToolsDrawerProps) {
  const isZh = !locale || locale.startsWith('zh');
  const [activeTab, setActiveTab] = useState<DevToolsTab>('prompt');
  const [copied, setCopied] = useState(false);

  // 自动从最新助手消息注解或 usage 字段中提取最近一次 debug_probe 与三维用量快照
  const latestProbe = useMemo<AiDebugProbeSnapshot | null>(() => {
    if (explicitProbe) return explicitProbe;
    for (let i = messages.length - 1; i >= 0; i--) {
      const msg = messages[i] as any;
      const debugAnn = Array.isArray(msg.annotations)
        ? msg.annotations.find((a: any) => a?.type === 'debug_probe' && a?.payload)
        : null;
      const usageAnn = Array.isArray(msg.annotations)
        ? msg.annotations.find((a: any) => a?.type === 'usage_metadata')
        : null;
      const rawUsage = msg.usage || msg.modelUsage || usageAnn;

      if (debugAnn?.payload) {
        const payload = debugAnn.payload as AiDebugProbeSnapshot;
        if (!payload.usage && rawUsage) {
          const pt = rawUsage.promptTokens ?? 0;
          const ct = rawUsage.completionTokens ?? 0;
          const tt = rawUsage.totalTokens ?? (pt + ct);
          return {
            ...payload,
            ttftMs: payload.ttftMs ?? rawUsage.ttftMs,
            durationMs: payload.durationMs ?? rawUsage.durationMs,
            usage: {
              promptTokens: pt,
              completionTokens: ct,
              totalTokens: tt,
              promptCacheHitTokens: rawUsage.promptCacheHitTokens ?? 0,
              promptCacheMissTokens: rawUsage.promptCacheMissTokens ?? 0,
              cacheHitRate: rawUsage.cacheHitRate ?? 0,
              estimatedCostCny: rawUsage.estimatedCostCny ?? 0,
              cacheSavedCny: rawUsage.cacheSavedCny ?? 0,
              ttftMs: rawUsage.ttftMs,
              durationMs: rawUsage.durationMs,
            },
          };
        }
        return payload;
      }

      if (msg.role === 'assistant' && rawUsage && (rawUsage.promptTokens !== undefined || rawUsage.ttftMs !== undefined)) {
        const pt = rawUsage.promptTokens ?? 0;
        const ct = rawUsage.completionTokens ?? 0;
        const tt = rawUsage.totalTokens ?? (pt + ct);
        return {
          taskId: msg.id,
          modelId: 'deepseek-chat',
          ttftMs: rawUsage.ttftMs,
          durationMs: rawUsage.durationMs,
          systemPrompt: '',
          usage: {
            promptTokens: pt,
            completionTokens: ct,
            totalTokens: tt,
            promptCacheHitTokens: rawUsage.promptCacheHitTokens ?? 0,
            promptCacheMissTokens: rawUsage.promptCacheMissTokens ?? 0,
            cacheHitRate: rawUsage.cacheHitRate ?? 0,
            estimatedCostCny: rawUsage.estimatedCostCny ?? 0,
            cacheSavedCny: rawUsage.cacheSavedCny ?? 0,
            ttftMs: rawUsage.ttftMs,
            durationMs: rawUsage.durationMs,
          },
          createdAt: String(msg.createdAt || new Date().toISOString()),
        };
      }
    }
    return null;
  }, [explicitProbe, messages]);

  // 汇总当前会话所有工具调用时间线
  const timelineTools = useMemo(() => {
    const list: Array<{
      msgId: string;
      toolCallId: string;
      toolName: string;
      toolLabel?: string;
      state: string;
      args: any;
      result: any;
    }> = [];
    for (const msg of messages) {
      if (Array.isArray(msg.toolInvocations)) {
        for (const inv of msg.toolInvocations) {
          list.push({
            msgId: msg.id,
            toolCallId: inv.toolCallId,
            toolName: inv.toolName,
            toolLabel: inv.toolLabel,
            state: inv.state,
            args: inv.args,
            result: inv.result,
          });
        }
      }
    }
    return list;
  }, [messages]);

  if (!open) return null;

  const fullSnapshotObj = {
    probe: latestProbe,
    toolTimelineCount: timelineTools.length,
    toolTimeline: timelineTools,
    capturedAt: new Date().toISOString(),
  };
  const fullSnapshotJson = JSON.stringify(fullSnapshotObj, null, 2);

  const handleCopySnapshot = async () => {
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(fullSnapshotJson);
      }
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    }
  };

  return (
    <div
      data-testid="ai-devtools-drawer"
      role="dialog"
      aria-label={isZh ? 'AI 开发者就地调试探针' : 'AI DevTools Inspector'}
      className="fixed inset-y-0 right-0 z-50 w-full max-w-lg bg-card border-l border-border shadow-2xl flex flex-col text-card-foreground"
    >
      {/* 顶栏 */}
      <div className="flex items-center justify-between px-4 py-3 border-b border-border bg-muted/30">
        <div className="flex items-center gap-2">
          <Bug className="w-4 h-4 text-primary" />
          <h3 className="text-sm font-semibold">
            {isZh ? 'AI 开发者就地调试探针' : 'AI DevTools Inspector'}
          </h3>
          {latestProbe?.modelId && (
            <span className="text-[11px] px-2 py-0.5 rounded-full bg-primary/10 text-primary font-mono">
              {latestProbe.modelId}
            </span>
          )}
        </div>
        <button
          type="button"
          data-testid="close-devtools-btn"
          aria-label={isZh ? '关闭调试器' : 'Close DevTools'}
          onClick={() => onOpenChange(false)}
          className="p-1 rounded hover:bg-muted text-muted-foreground hover:text-foreground cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* 4 个核心面板切换 Tab */}
      <div className="flex items-center gap-1 px-3 py-2 border-b border-border bg-background/60 text-xs">
        <button
          type="button"
          data-testid="devtools-tab-prompt"
          onClick={() => setActiveTab('prompt')}
          className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md font-medium cursor-pointer transition-colors ${
            activeTab === 'prompt'
              ? 'bg-primary text-primary-foreground'
              : 'text-muted-foreground hover:bg-muted hover:text-foreground'
          }`}
        >
          <Terminal className="w-3.5 h-3.5" />
          <span>{isZh ? '上下文 Prompt' : 'Prompt'}</span>
        </button>
        <button
          type="button"
          data-testid="devtools-tab-tools"
          onClick={() => setActiveTab('tools')}
          className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md font-medium cursor-pointer transition-colors ${
            activeTab === 'tools'
              ? 'bg-primary text-primary-foreground'
              : 'text-muted-foreground hover:bg-muted hover:text-foreground'
          }`}
        >
          <Wrench className="w-3.5 h-3.5" />
          <span>{isZh ? `工具时间线 (${timelineTools.length})` : `Tools (${timelineTools.length})`}</span>
        </button>
        <button
          type="button"
          data-testid="devtools-tab-telemetry"
          onClick={() => setActiveTab('telemetry')}
          className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md font-medium cursor-pointer transition-colors ${
            activeTab === 'telemetry'
              ? 'bg-primary text-primary-foreground'
              : 'text-muted-foreground hover:bg-muted hover:text-foreground'
          }`}
        >
          <Gauge className="w-3.5 h-3.5" />
          <span>{isZh ? 'Token 与性能' : 'Telemetry'}</span>
        </button>
        <button
          type="button"
          data-testid="devtools-tab-raw"
          onClick={() => setActiveTab('raw')}
          className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md font-medium cursor-pointer transition-colors ${
            activeTab === 'raw'
              ? 'bg-primary text-primary-foreground'
              : 'text-muted-foreground hover:bg-muted hover:text-foreground'
          }`}
        >
          <FileJson className="w-3.5 h-3.5" />
          <span>{isZh ? '原始快照' : 'Raw JSON'}</span>
        </button>
      </div>

      {/* 内容区 */}
      <div className="flex-1 overflow-y-auto p-4 space-y-4 text-xs">
        {activeTab === 'prompt' && (
          <div data-testid="devtools-panel-prompt" className="space-y-3">
            <div>
              <div className="font-semibold text-foreground mb-1">System Prompt</div>
              <pre className="p-2.5 rounded-md bg-muted/60 border border-border text-[11px] font-mono whitespace-pre-wrap break-words max-h-56 overflow-y-auto">
                {latestProbe?.systemPrompt || (isZh ? '暂无探针数据（发送一轮对话后自动采集）' : 'No probe captured yet')}
              </pre>
            </div>

            {latestProbe?.businessContext && (
              <div>
                <div className="font-semibold text-foreground mb-1">BusinessContext (局部业务挂载)</div>
                <pre className="p-2.5 rounded-md bg-muted/60 border border-border text-[11px] font-mono whitespace-pre-wrap">
                  {JSON.stringify(latestProbe.businessContext, null, 2)}
                </pre>
              </div>
            )}

            {latestProbe?.activatedSkills && latestProbe.activatedSkills.length > 0 && (
              <div>
                <div className="font-semibold text-foreground mb-1 flex items-center gap-1">
                  <Sparkles className="w-3.5 h-3.5 text-amber-500" />
                  <span>{isZh ? '激活技能 (Skills)' : 'Activated Skills'}</span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {latestProbe.activatedSkills.map((s) => (
                    <span
                      key={s.id}
                      className="px-2 py-0.5 rounded bg-amber-500/10 text-amber-700 dark:text-amber-300 border border-amber-500/20 font-mono text-[11px]"
                    >
                      {s.name || s.id}
                    </span>
                  ))}
                </div>
              </div>
            )}

            {latestProbe?.kbCitations && latestProbe.kbCitations.length > 0 && (
              <div>
                <div className="font-semibold text-foreground mb-1">
                  {isZh ? `知识库召回切片 (${latestProbe.kbCitations.length})` : 'KB Citations'}
                </div>
                <div className="space-y-1.5">
                  {latestProbe.kbCitations.map((c, idx) => (
                    <div key={idx} className="p-2 rounded bg-muted/40 border border-border/60 text-[11px]">
                      <div className="font-medium text-foreground">{c.title || c.documentId}</div>
                      {c.snippet && <p className="text-muted-foreground mt-0.5 line-clamp-2">{c.snippet}</p>}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {activeTab === 'tools' && (
          <div data-testid="devtools-panel-tools" className="space-y-2.5">
            {timelineTools.length === 0 ? (
              <div className="text-center py-8 text-muted-foreground">
                {isZh ? '当前会话暂无工具调用记录' : 'No tool invocations in current session'}
              </div>
            ) : (
              timelineTools.map((tool, idx) => (
                <div
                  key={`${tool.toolCallId}-${idx}`}
                  className="rounded-lg border border-border bg-muted/20 p-3 space-y-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      {tool.state === 'result' ? (
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                      ) : (
                        <XCircle className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                      )}
                      <span className="font-mono font-semibold text-foreground truncate">
                        {tool.toolName}
                      </span>
                    </div>
                    <span className="text-[10px] font-mono text-muted-foreground">
                      {tool.toolCallId}
                    </span>
                  </div>
                  <div>
                    <div className="text-[11px] font-medium text-muted-foreground mb-0.5">Args</div>
                    <pre className="p-2 rounded bg-background/70 border border-border/50 text-[11px] font-mono overflow-x-auto">
                      {JSON.stringify(tool.args ?? {}, null, 2)}
                    </pre>
                  </div>
                  {tool.result !== undefined && (
                    <div>
                      <div className="text-[11px] font-medium text-muted-foreground mb-0.5">Result</div>
                      <pre className="p-2 rounded bg-background/70 border border-border/50 text-[11px] font-mono overflow-x-auto max-h-40">
                        {JSON.stringify(tool.result, null, 2)}
                      </pre>
                    </div>
                  )}
                </div>
              ))
            )}
          </div>
        )}

        {activeTab === 'telemetry' && (
          <div data-testid="devtools-panel-telemetry" className="space-y-3">
            <div className="grid grid-cols-2 gap-2.5">
              <div className="p-3 rounded-lg border border-border bg-muted/30">
                <div className="text-[11px] text-muted-foreground flex items-center gap-1">
                  <Clock className="w-3 h-3" />
                  <span>{isZh ? '首字延迟 (TTFT)' : 'TTFT'}</span>
                </div>
                <div className="text-base font-bold font-mono mt-1">
                  {latestProbe?.ttftMs !== undefined ? `${latestProbe.ttftMs} ms` : '—'}
                </div>
              </div>
              <div className="p-3 rounded-lg border border-border bg-muted/30">
                <div className="text-[11px] text-muted-foreground">{isZh ? '端到端耗时' : 'Duration'}</div>
                <div className="text-base font-bold font-mono mt-1">
                  {latestProbe?.durationMs !== undefined ? `${latestProbe.durationMs} ms` : '—'}
                </div>
              </div>
              <div className="p-3 rounded-lg border border-border bg-muted/30">
                <div className="text-[11px] text-muted-foreground">Prompt / Completion</div>
                <div className="text-sm font-bold font-mono mt-1">
                  {latestProbe?.usage
                    ? `${latestProbe.usage.promptTokens} / ${latestProbe.usage.completionTokens}`
                    : '—'}
                </div>
              </div>
              <div className="p-3 rounded-lg border border-border bg-muted/30">
                <div className="text-[11px] text-muted-foreground">
                  {isZh ? 'Prompt Cache 命中 / 节省' : 'Cache Hit / Saved'}
                </div>
                <div className="text-sm font-bold font-mono mt-1 text-emerald-600 dark:text-emerald-400">
                  {latestProbe?.usage
                    ? `${latestProbe.usage.promptCacheHitTokens} (¥${latestProbe.usage.cacheSavedCny})`
                    : '—'}
                </div>
              </div>
            </div>

            {!latestProbe && (
              <div className="p-3 rounded-lg border border-dashed border-border text-center text-muted-foreground text-xs">
                {isZh
                  ? '当前会话暂无助手回复用量快照，请先发送一条消息。'
                  : 'No assistant telemetry yet. Send a message first.'}
              </div>
            )}

            {latestProbe?.usage && (
              <div className="p-3 rounded-lg border border-border bg-muted/20 flex items-center justify-between">
                <span className="text-muted-foreground">{isZh ? '估算本次净费用' : 'Estimated Net Cost'}</span>
                <span className="font-mono font-semibold text-foreground">
                  ¥{latestProbe.usage.estimatedCostCny} CNY
                </span>
              </div>
            )}
          </div>
        )}

        {activeTab === 'raw' && (
          <div data-testid="devtools-panel-raw" className="space-y-2">
            <div className="flex justify-end">
              <button
                type="button"
                data-testid="copy-devtools-snapshot-btn"
                onClick={handleCopySnapshot}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded bg-primary text-primary-foreground hover:bg-primary/90 text-xs font-medium cursor-pointer"
              >
                {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copied ? (isZh ? '已复制' : 'Copied') : isZh ? '一键复制调试载荷' : 'Copy Snapshot'}</span>
              </button>
            </div>
            <pre className="p-3 rounded-md bg-muted/60 border border-border text-[11px] font-mono whitespace-pre-wrap overflow-x-auto max-h-[60vh]">
              {fullSnapshotJson}
            </pre>
          </div>
        )}
      </div>
    </div>
  );
}
