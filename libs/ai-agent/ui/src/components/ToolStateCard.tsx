import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  ErrorCode,
  TaskStatus,
  type HitlTicketRefreshResponse,
} from '@supertoolmarket/ai-agent-core';
import {
  Server,
  Monitor,
  CheckCircle2,
  XCircle,
  AlertCircle,
  Loader2,
  ChevronDown,
  ChevronRight,
  Copy,
  Check,
} from 'lucide-react';
import { useAgentTheme, type AgentThemeColorMode } from './AgentThemeContext';
import { extractErrorMessage } from '../utils/error';

/**
 * 常用工具字典（用于显示更符合人类习惯的中文标签与归类）
 */
export const KNOWN_TOOL_LABELS: Record<string, { label: string; executor?: 'server' | 'client' }> = {
  // 后端服务 (Server / API)
  todo_overview: { label: '待办全貌统计', executor: 'server' },
  todo_query: { label: '查询待办列表', executor: 'server' },
  approval_detail: { label: '单据详情检索', executor: 'server' },
  approval_action: { label: '审批业务流转', executor: 'server' },
  approval_transfer_task: { label: '转办审批任务', executor: 'server' },
  approval_force_terminate: { label: '强制终止流程（人工专属）', executor: 'server' },
  bpm_batch_assign: { label: '批量任务分配', executor: 'server' },
  query_db: { label: '业务数据查询', executor: 'server' },
  delete_user: { label: '删除用户数据', executor: 'server' },
  // 前端动作 (Client / Viewport)
  ui_switch_tab: { label: '切换标签页', executor: 'client' },
  ui_filter_todo: { label: '筛选待办列表', executor: 'client' },
  ui_open_approval_detail: { label: '打开审批抽屉', executor: 'client' },
  ui_highlight_element: { label: '高亮界面元素', executor: 'client' },
};

export interface ToolStateCardProps extends React.HTMLAttributes<HTMLDivElement> {
  /** 工具标识名称 */
  toolName: string;
  /** M13: 工具调用唯一 ID */
  toolCallId?: string;
  /** 执行端类型：'server' (后端服务/API) | 'client' (前端动作/视口协同)，若未传入则根据 toolName 自动推断 */
  executor?: 'server' | 'client';
  /** M13: 工具执行模式 */
  executionMode?: string;
  /** 工具别名/中文名称 (可选，若不传则从系统预置字典或格式化推导) */
  toolLabel?: string;
  /** 执行状态 (支持 TaskStatus 或快捷状态) */
  status: TaskStatus | 'calling' | 'executing' | 'success' | 'error';
  /** 工具调用入参 */
  args?: Record<string, unknown> | string;
  /** 执行结果 */
  result?: unknown;
  /** 错误信息 */
  errorMessage?: string;
  /** M13: 当前绑定的单次有效 HITL 防伪票据 */
  actionTicket?: string;
  /** M13: 票据过期时间戳（毫秒） */
  ticketExpiresAt?: number;
  /** M13: 审批提案版本号 */
  proposalVersion?: number;
  /** 人在回路：确认批准回调（支持携带用户在卡片内微调后的最终参数） */
  onApprove?: (finalArgs?: Record<string, unknown>) => void | Promise<void>;
  /** 人在回路：拒绝回调 */
  onReject?: (reason?: string) => void | Promise<void>;
  /** M13: 刷新或参数微调后换绑新防伪票据 */
  onRefreshTicket?: (modifiedArgs?: Record<string, unknown>) => Promise<HitlTicketRefreshResponse | void>;
  /** 自定义类名 */
  className?: string;
  /** 主题颜色模式：'full' (直接继承 OKLCH/十六进制原生值) | 'hsl' (HSL 三元组) | 'auto' */
  themeColor?: AgentThemeColorMode;
  /** 默认展开状态；若未指定则成功状态默认折叠，失败或审批状态默认展开 */
  defaultExpanded?: boolean;
}

function tryParseObjectArgs(args?: Record<string, unknown> | string): Record<string, unknown> | undefined {
  if (args && typeof args === 'object' && !Array.isArray(args)) {
    return args;
  }
  if (typeof args === 'string' && args.trim()) {
    try {
      const parsed = JSON.parse(args);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/**
 * 工具调用状态卡片组件
 * 采用 Copilot 风格的极简折叠设计，区分前后端工具类别，内置结果复制、M13 HITL 内联微调与票据状态提示
 */
export function ToolStateCard({
  toolName,
  toolCallId,
  executor,
  executionMode,
  toolLabel,
  status,
  args,
  result,
  errorMessage,
  actionTicket,
  ticketExpiresAt,
  proposalVersion,
  onApprove,
  onReject,
  onRefreshTicket,
  className = '',
  themeColor,
  defaultExpanded = true,
  ...rest
}: ToolStateCardProps) {
  const contextTheme = useAgentTheme();
  const effectiveThemeColor = themeColor ?? contextTheme.themeColor;
  const dataThemeAttr = effectiveThemeColor === 'full' ? 'full' : undefined;

  const isWaitingApproval = status === TaskStatus.WAITING_APPROVAL;
  const isRunning = status === TaskStatus.RUNNING || status === 'calling' || status === 'executing';
  const isSuccess = status === TaskStatus.COMPLETED || status === 'success';
  const isError = status === TaskStatus.FAILED || status === 'error';
  const isRejected = status === TaskStatus.REJECTED;

  const parsedObjectArgs = useMemo(() => tryParseObjectArgs(args), [args]);

  const [isEditingArgs, setIsEditingArgs] = useState(false);
  const [isJsonEditMode, setIsJsonEditMode] = useState(false);
  const [draftArgs, setDraftArgs] = useState<Record<string, unknown>>(() => parsedObjectArgs ?? {});
  const [rawJsonText, setRawJsonText] = useState(() =>
    parsedObjectArgs ? JSON.stringify(parsedObjectArgs, null, 2) : '',
  );
  const [rejectReason, setRejectReason] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    setDraftArgs(parsedObjectArgs ?? {});
    setRawJsonText(parsedObjectArgs ? JSON.stringify(parsedObjectArgs, null, 2) : '');
  }, [parsedObjectArgs, proposalVersion]);

  // 工具推断：前后端分类与友好名称
  const known = KNOWN_TOOL_LABELS[toolName];
  const effectiveExecutor: 'server' | 'client' =
    executor ||
    (known?.executor ??
      (toolName.startsWith('ui_') || toolName.startsWith('client_') ? 'client' : 'server'));
  const displayName = toolLabel || known?.label || toolName;

  // 展开收起控制：失败或人在回路默认展开，其它按 defaultExpanded
  const initialExpanded =
    isWaitingApproval || isError ? true : defaultExpanded;

  const [isExpanded, setIsExpanded] = useState<boolean>(initialExpanded);
  const [copiedArgs, setCopiedArgs] = useState(false);
  const [copiedResult, setCopiedResult] = useState(false);
  const [isFullResultView, setIsFullResultView] = useState(false);

  useEffect(() => {
    if (isWaitingApproval || isError) {
      setIsExpanded(true);
    } else if (defaultExpanded !== undefined) {
      setIsExpanded(defaultExpanded);
    }
  }, [defaultExpanded, isWaitingApproval, isError]);

  const hasArgs = Boolean(
    args && (typeof args === 'string' ? args.trim().length > 0 : Object.keys(args).length > 0),
  );

  const isHumanOnlyResult = Boolean(
    result &&
      typeof result === 'object' &&
      ((result as any).errorCode === ErrorCode.AI_HUMAN_ONLY_ACTION ||
        Boolean((result as any).manualActionGuide)),
  );
  const manualActionGuide =
    result && typeof result === 'object'
      ? ((result as any).manualActionGuide as string | undefined)
      : undefined;
  const deniedReason =
    isRejected && result && typeof result === 'object'
      ? ((result as any).reason as string | undefined)
      : undefined;
  const isTicketExpired = Boolean(ticketExpiresAt !== undefined && ticketExpiresAt <= Date.now());

  const hasDetails = Boolean(
    hasArgs ||
      result !== undefined ||
      errorMessage ||
      isWaitingApproval ||
      isRejected,
  );

  const runAction = useCallback(
    async (fn: () => void | Promise<unknown>) => {
      setActionError(null);
      try {
        const res = fn();
        if (res && typeof (res as Promise<unknown>).then === 'function') {
          setIsSubmitting(true);
          try {
            await res;
          } finally {
            setIsSubmitting(false);
          }
        }
      } catch (err: any) {
        setActionError(extractErrorMessage(err, '操作失败，请重试'));
      }
    },
    [isSubmitting],
  );

  const handleToggleEditArgs = useCallback(() => {
    setActionError(null);
    setIsEditingArgs((prev) => {
      const next = !prev;
      if (next) {
        setRawJsonText(JSON.stringify(draftArgs, null, 2));
      }
      return next;
    });
  }, [draftArgs]);

  const handleResetDraftArgs = useCallback(() => {
    setActionError(null);
    const reset = parsedObjectArgs!;
    setDraftArgs(reset);
    setRawJsonText(JSON.stringify(reset, null, 2));
  }, [parsedObjectArgs]);

  const resolveEffectiveDraftArgs = useCallback((): Record<string, unknown> | undefined => {
    if (isEditingArgs && isJsonEditMode) {
      const parsed = JSON.parse(rawJsonText);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('参数 JSON 必须为键值对对象');
      }
      setDraftArgs(parsed as Record<string, unknown>);
      return parsed as Record<string, unknown>;
    }
    return isEditingArgs ? draftArgs : parsedObjectArgs;
  }, [draftArgs, isEditingArgs, isJsonEditMode, parsedObjectArgs, rawJsonText]);

  const handleCopyArgs = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation();
      const text = typeof args === 'string' ? args : JSON.stringify(args, null, 2);
      if (typeof navigator !== 'undefined' && navigator.clipboard) {
        navigator.clipboard.writeText(text).then(() => {
          setCopiedArgs(true);
          setTimeout(() => setCopiedArgs(false), 2000);
        });
      }
    },
    [args],
  );

  const handleCopyResult = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation();
      const text = typeof result === 'string' ? result : JSON.stringify(result, null, 2);
      if (typeof navigator !== 'undefined' && navigator.clipboard) {
        navigator.clipboard.writeText(text).then(() => {
          setCopiedResult(true);
          setTimeout(() => setCopiedResult(false), 2000);
        });
      }
    },
    [result],
  );

  return (
    <div
      data-theme-color={dataThemeAttr}
      className={`rounded-md border border-border/50 bg-muted/15 text-card-foreground text-xs stm-agent-root transition-all ${className}`}
      data-testid="tool-state-card"
      {...rest}
    >
      {/* 头部标题与状态 Badge */}
      <div
        className={`flex items-center justify-between px-2.5 py-1.5 text-xs select-none transition-colors ${
          hasDetails ? 'cursor-pointer hover:bg-muted/30' : ''
        }`}
        onClick={() => {
          if (hasDetails) setIsExpanded((prev) => !prev);
        }}
        role={hasDetails ? 'button' : undefined}
        tabIndex={hasDetails ? 0 : undefined}
        onKeyDown={(e) => {
          if (hasDetails && (e.key === 'Enter' || e.key === ' ')) {
            e.preventDefault();
            setIsExpanded((prev) => !prev);
          }
        }}
      >
        <div className="flex items-center gap-1.5 min-w-0">
          {hasDetails && (
            isExpanded ? (
              <ChevronDown className="w-3.5 h-3.5 text-muted-foreground/70 shrink-0" />
            ) : (
              <ChevronRight className="w-3.5 h-3.5 text-muted-foreground/70 shrink-0" />
            )
          )}

          {/* 前端/后端工具区分徽标 */}
          {effectiveExecutor === 'client' ? (
            <span
              data-testid="tool-executor-client"
              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-medium bg-blue-500/10 text-blue-600 dark:text-blue-400 shrink-0"
            >
              <Monitor className="w-3 h-3 shrink-0" />
              前端动作
            </span>
          ) : (
            <span
              data-testid="tool-executor-server"
              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-medium bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 shrink-0"
            >
              <Server className="w-3 h-3 shrink-0" />
              后端服务
            </span>
          )}

          {/* 友好中文名称：永不折断，优先完整阅读 */}
          <span className="font-medium text-foreground shrink-0 whitespace-nowrap">
            {displayName}
          </span>

          {/* 技术名称：允许在极窄视口自适应省略 */}
          {displayName !== toolName && (
            <span className="font-mono text-[11px] text-muted-foreground/60 min-w-0 truncate">
              (<span>{toolName}</span>)
            </span>
          )}
        </div>

        {/* 状态徽标 */}
        <div className="flex items-center gap-1 shrink-0 ml-1.5">
          {isRunning && (
            <span className="flex items-center gap-1 text-blue-500 text-[11px] font-medium">
              <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
              执行中
            </span>
          )}
          {isSuccess && (
            <span className="flex items-center gap-1 text-emerald-500 text-[11px] font-medium">
              <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
              执行完成
            </span>
          )}
          {isError && (
            <span className="flex items-center gap-1 text-destructive text-[11px] font-medium">
              <XCircle className="w-3.5 h-3.5 shrink-0" />
              执行失败
            </span>
          )}
          {isWaitingApproval && (
            <span className="flex items-center gap-1 text-amber-500 text-[11px] font-medium animate-pulse">
              <AlertCircle className="w-3.5 h-3.5 shrink-0" />
              待审批确认
            </span>
          )}
          {isRejected && (
            <span className="text-muted-foreground text-[11px] font-medium">
              已拒绝
            </span>
          )}
        </div>
      </div>

      {isExpanded && (
        <div className="px-2.5 pb-2.5 pt-1.5 space-y-2 border-t border-border/30">
          {/* 调用入参 */}
          {hasArgs && (
            <div className="space-y-1">
              <div className="flex items-center justify-between text-[11px] text-muted-foreground font-medium">
                <span className="flex items-center gap-1">
                  <span className="w-1.5 h-1.5 rounded-full bg-muted-foreground/40" />
                  调用入参
                </span>
                <button
                  type="button"
                  onClick={handleCopyArgs}
                  className="flex items-center gap-1 text-[10px] text-muted-foreground hover:text-foreground transition-colors cursor-pointer select-none px-1.5 py-0.5 rounded hover:bg-muted/60"
                  title="复制入参"
                >
                  {copiedArgs ? (
                    <>
                      <Check className="w-3 h-3 text-emerald-500" />
                      <span className="text-emerald-500 font-medium">已复制</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3 h-3" />
                      <span>复制</span>
                    </>
                  )}
                </button>
              </div>
              <div className="rounded border border-border/40 bg-background/70 overflow-hidden">
                <pre className="p-2 font-mono text-[11px] leading-relaxed overflow-x-auto overflow-y-auto max-h-28 select-text text-foreground/80 whitespace-pre">
                  {typeof args === 'string' ? args : JSON.stringify(args, null, 2)}
                </pre>
              </div>
            </div>
          )}

          {/* 错误提示 */}
          {errorMessage && (
            <div className="p-2 rounded bg-destructive/10 text-destructive text-[11px] flex items-start gap-1.5 border border-destructive/20 font-medium">
              <AlertCircle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
              <span>{errorMessage}</span>
            </div>
          )}

          {/* 仅限人工操作引导提示 (HUMAN_ONLY) */}
          {isHumanOnlyResult && manualActionGuide && (
            <div
              data-testid="human-only-guide-alert"
              className="p-2 rounded bg-amber-500/10 text-amber-700 dark:text-amber-300 text-[11px] flex items-start gap-1.5 border border-amber-500/30 font-medium"
            >
              <AlertCircle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
              <div className="space-y-0.5">
                <div className="font-semibold">仅限人工操作（安全策略已物理剥离 AI 执行权）</div>
                <div>{manualActionGuide}</div>
              </div>
            </div>
          )}

          {/* 已拒绝原因提示 */}
          {isRejected && deniedReason && (
            <div className="p-2 rounded bg-muted/40 text-muted-foreground text-[11px] flex items-start gap-1.5 border border-border/40">
              <AlertCircle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
              <span>拒绝原因：{deniedReason}</span>
            </div>
          )}

          {/* 执行结果 */}
          {result !== undefined && (
            <div className="space-y-1">
              <div className="flex items-center justify-between text-[11px] text-muted-foreground font-medium">
                <span className="flex items-center gap-1">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-500/70" />
                  执行结果
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setIsFullResultView((prev) => !prev);
                    }}
                    className="text-[10px] text-muted-foreground hover:text-foreground transition-colors cursor-pointer select-none px-1.5 py-0.5 rounded hover:bg-muted/60"
                  >
                    {isFullResultView ? '收起高度' : '展开全部'}
                  </button>
                  <button
                    type="button"
                    onClick={handleCopyResult}
                    className="flex items-center gap-1 text-[10px] text-muted-foreground hover:text-foreground transition-colors cursor-pointer select-none px-1.5 py-0.5 rounded hover:bg-muted/60"
                    title="复制结果"
                  >
                    {copiedResult ? (
                      <>
                        <Check className="w-3 h-3 text-emerald-500" />
                        <span className="text-emerald-500 font-medium">已复制</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-3 h-3" />
                        <span>复制</span>
                      </>
                    )}
                  </button>
                </div>
              </div>
              <div className="rounded border border-border/40 bg-background/70 overflow-hidden">
                <pre
                  className={`p-2 font-mono text-[11px] leading-relaxed overflow-x-auto overflow-y-auto select-text text-foreground/90 whitespace-pre transition-all duration-200 ${
                    isFullResultView ? 'max-h-none' : 'max-h-96'
                  }`}
                >
                  {typeof result === 'string' ? result : JSON.stringify(result, null, 2)}
                </pre>
              </div>
            </div>
          )}

          {/* 人在回路审批操作区 (M13 HITL) */}
          {isWaitingApproval && (
            <div className="space-y-2 pt-2 border-t border-border/30" data-tool-call-id={toolCallId}>
              {/* 票据状态与微调参数切换栏 */}
              {(actionTicket || proposalVersion !== undefined || parsedObjectArgs || onRefreshTicket) && (
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
                  <div className="flex items-center gap-2">
                    {proposalVersion !== undefined && (
                      <span className="px-1.5 py-0.5 rounded bg-muted/60 font-mono text-[10px]">
                        提案 v{proposalVersion}
                      </span>
                    )}
                    {isTicketExpired && (
                      <span className="text-amber-600 dark:text-amber-400 font-medium">
                        审批票据已过期
                      </span>
                    )}
                    {onRefreshTicket && (
                      <button
                        type="button"
                        data-testid="hitl-refresh-ticket-btn"
                        disabled={isSubmitting}
                        onClick={() =>
                          runAction(async () => {
                            const finalArgs = resolveEffectiveDraftArgs();
                            await onRefreshTicket(finalArgs);
                          })
                        }
                        className="underline hover:text-foreground transition-colors cursor-pointer disabled:opacity-50"
                      >
                        刷新票据
                      </button>
                    )}
                  </div>

                  {parsedObjectArgs && (
                    <div className="flex items-center gap-2">
                      {isEditingArgs && (
                        <>
                          <button
                            type="button"
                            onClick={() => {
                              setActionError(null);
                              if (!isJsonEditMode) {
                                setRawJsonText(JSON.stringify(draftArgs, null, 2));
                                setIsJsonEditMode(true);
                              } else {
                                try {
                                  const parsed = JSON.parse(rawJsonText);
                                  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                                    setDraftArgs(parsed as Record<string, unknown>);
                                    setIsJsonEditMode(false);
                                  } else {
                                    setActionError('参数 JSON 必须为对象格式');
                                  }
                                } catch (err: any) {
                                  setActionError(extractErrorMessage(err, 'JSON 格式不正确'));
                                }
                              }
                            }}
                            className="text-[11px] underline hover:text-foreground cursor-pointer"
                          >
                            {isJsonEditMode ? '表单模式' : 'JSON 模式'}
                          </button>
                          <button
                            type="button"
                            onClick={handleResetDraftArgs}
                            className="text-[11px] underline hover:text-foreground cursor-pointer"
                          >
                            重置原参数
                          </button>
                        </>
                      )}
                      <button
                        type="button"
                        data-testid="hitl-edit-args-btn"
                        disabled={isSubmitting}
                        onClick={handleToggleEditArgs}
                        className="text-[11px] px-1.5 py-0.5 rounded border border-border/60 hover:bg-muted/60 text-foreground transition-colors cursor-pointer disabled:opacity-50"
                      >
                        {isEditingArgs ? '收起参数编辑' : '修改参数'}
                      </button>
                    </div>
                  )}
                </div>
              )}

              {/* 内联参数微调表单 */}
              {isEditingArgs && (
                <div className="rounded border border-border/50 bg-background/80 p-2 space-y-2">
                  {isJsonEditMode ? (
                    <textarea
                      data-testid="hitl-edit-args-json"
                      value={rawJsonText}
                      onChange={(e) => setRawJsonText(e.target.value)}
                      rows={4}
                      className="w-full rounded border border-border/60 bg-background p-1.5 font-mono text-[11px] text-foreground focus:outline-none focus:ring-1 focus:ring-primary"
                    />
                  ) : (
                    <div className="space-y-1.5">
                      {Object.entries(draftArgs).map(([fieldKey, fieldValue]) => {
                        if (typeof fieldValue === 'boolean') {
                          return (
                            <label
                              key={fieldKey}
                              className="flex items-center justify-between gap-2 text-[11px]"
                            >
                              <span className="font-mono text-muted-foreground">{fieldKey}</span>
                              <input
                                type="checkbox"
                                checked={fieldValue}
                                onChange={(e) =>
                                  setDraftArgs((prev) => ({
                                    ...prev,
                                    [fieldKey]: e.target.checked,
                                  }))
                                }
                              />
                            </label>
                          );
                        }
                        if (typeof fieldValue === 'string' || typeof fieldValue === 'number') {
                          return (
                            <label key={fieldKey} className="block space-y-0.5 text-[11px]">
                              <span className="font-mono text-muted-foreground">{fieldKey}</span>
                              <input
                                type={typeof fieldValue === 'number' ? 'number' : 'text'}
                                data-testid={`hitl-arg-input-${fieldKey}`}
                                value={String(fieldValue)}
                                onChange={(e) => {
                                  const raw = e.target.value;
                                  const nextVal =
                                    typeof fieldValue === 'number' ? Number(raw) : raw;
                                  setDraftArgs((prev) => ({
                                    ...prev,
                                    [fieldKey]: nextVal,
                                  }));
                                }}
                                className="w-full rounded border border-border/60 bg-background px-2 py-1 text-[11px] text-foreground focus:outline-none focus:ring-1 focus:ring-primary"
                              />
                            </label>
                          );
                        }
                        return (
                          <div key={fieldKey} className="text-[11px] text-muted-foreground">
                            <span className="font-mono">{fieldKey}</span>: {JSON.stringify(fieldValue)}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {/* 卡片内局部错误信息 Alert（遵循弹窗/卡片内部 Alert 展示原则） */}
              {actionError && (
                <div
                  role="alert"
                  data-testid="hitl-card-error-alert"
                  className="p-2 rounded bg-destructive/10 text-destructive text-[11px] flex items-start gap-1.5 border border-destructive/30 font-medium"
                >
                  <AlertCircle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                  <span>{actionError}</span>
                </div>
              )}

              {/* 拒绝理由输入框 + 操作按钮栏 */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                {onReject && (
                  <input
                    type="text"
                    data-testid="hitl-reject-reason-input"
                    value={rejectReason}
                    onChange={(e) => setRejectReason(e.target.value)}
                    placeholder="拒绝原因（可选）"
                    disabled={isSubmitting}
                    className="flex-1 min-w-[140px] rounded border border-border/60 bg-background px-2 py-1 text-[11px] text-foreground placeholder:text-muted-foreground/70 focus:outline-none focus:ring-1 focus:ring-primary"
                  />
                )}
                <div className="flex items-center gap-2 ml-auto">
                  {onReject && (
                    <button
                      type="button"
                      role="button"
                      data-testid="hitl-reject-btn"
                      disabled={isSubmitting}
                      onClick={() =>
                        runAction(() =>
                          onReject(rejectReason.trim() ? rejectReason.trim() : undefined),
                        )
                      }
                      className="px-2.5 py-1 rounded bg-secondary text-secondary-foreground hover:bg-secondary/80 font-medium text-xs transition-colors cursor-pointer disabled:opacity-50"
                    >
                      拒绝
                    </button>
                  )}
                  {onApprove && (
                    <button
                      type="button"
                      role="button"
                      data-testid="hitl-approve-btn"
                      disabled={isSubmitting}
                      onClick={() =>
                        runAction(() => {
                          const finalArgs = resolveEffectiveDraftArgs();
                          return onApprove(finalArgs);
                        })
                      }
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-primary text-primary-foreground hover:bg-primary/90 font-medium text-xs transition-colors cursor-pointer disabled:opacity-50"
                    >
                      {isSubmitting && <Loader2 className="w-3 h-3 animate-spin" />}
                      批准执行
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
