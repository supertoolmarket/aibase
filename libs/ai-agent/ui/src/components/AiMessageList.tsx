import React, { useEffect, useRef, useState, useCallback } from 'react';
import {
  Bot,
  ArrowDown,
  Copy,
  OctagonAlert,
  ArrowUpRight,
  FileText,
  Download,
  Eye,
  ChevronDown,
  ChevronRight,
  CheckCircle2,
} from 'lucide-react';
import {
  type AgentLocaleMessages,
  type AiArtifactItem,
  type AiMessageRevision,
  type DynamicSchemaCardSubmitEvent,
  type HitlTicketRefreshResponse,
  type ApprovalActionCardPayload,
  type ApplyBusinessPatchResult,
  type McpElicitationResponse,
  type SubmitAiMessageFeedbackDto,
  ExecutionMode,
  TaskStatus,
  isToolOutputDenied,
} from '@supertoolmarket/ai-agent-core';
import { extractArtifactsFromMessage, downloadArtifact } from '../utils/artifacts';
import { AiMessageItemActions } from './AiMessageItem';
import { AiMessageFeedback } from './AiMessageFeedback';
import { AiReasoningCard } from '../cards/AiReasoningCard';
import { ApprovalActionCard } from '../cards/ApprovalActionCard';
import { DynamicSchemaCard } from '../cards/DynamicSchemaCard';
import { McpElicitationCard } from '../cards/McpElicitationCard';
import { AiSpeechOutputButton } from './AiVoiceController';
import { AiCitationList } from './AiCitationList';
import { AiMarkdownViewer } from './AiMarkdownViewer';
import { ToolStateCard } from './ToolStateCard';
import { getLocaleDictionary } from '../locales';

export interface AiChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  reasoning?: string;
  createdAt?: Date | string | number;
  toolInvocations?: Array<{
    state: 'call' | 'result';
    toolCallId: string;
    toolName: string;
    args?: any;
    result?: any;
    step?: number;
    toolLabel?: string;
    executionMode?: string;
    requiresApproval?: boolean;
    actionTicket?: string;
    ticketExpiresAt?: number;
    proposalVersion?: number;
  }>;
  parts?: Array<any>;
  annotations?: Array<Record<string, any>>;
  revisions?: AiMessageRevision[];
  activeRevisionIndex?: number;
}

export interface AiMessageListProps {
  /** 消息列表 */
  messages: AiChatMessage[];
  /** 是否正在流式输出中 */
  isLoading?: boolean;
  /** 自定义类名 */
  className?: string;
  /** 链接点击拦截回调 */
  onLinkClick?: (href: string, event: React.MouseEvent<HTMLAnchorElement>) => void;
  /** 空状态提示内容 */
  emptyState?: React.ReactNode;
  /** 当前语言环境 */
  locale?: string;
  /** 国际化文案覆盖 */
  i18n?: Partial<AgentLocaleMessages>;
  /** M13 HITL: 批准执行工具回调 */
  onApproveTool?: (params: {
    toolCallId: string;
    actionTicket?: string;
    modifiedArgs?: Record<string, unknown>;
  }) => void | Promise<unknown>;
  /** M13 HITL: 拒绝执行工具回调 */
  onRejectTool?: (params: {
    toolCallId: string;
    reason?: string;
  }) => void | Promise<unknown>;
  /** M13 HITL: 刷新/换绑防伪票据回调 */
  onRefreshToolTicket?: (params: {
    toolCallId: string;
    modifiedArgs?: Record<string, unknown>;
  }) => Promise<HitlTicketRefreshResponse | void>;
  /** M14 人工接管工单跳转回调 */
  onNavigateIntervention?: (interventionUrl: string, ticketId?: string) => void;
  /** M21 L1 预置交互卡片动作回调 */
  onCardAction?: (action: {
    cardId: string;
    cardType: string;
    action: 'approve' | 'reject' | 'apply_filter' | 'adopt_comment' | 'refresh';
    payload: ApprovalActionCardPayload;
    comment?: string;
    baseVersion?: number;
  }) => Promise<ApplyBusinessPatchResult | void> | ApplyBusinessPatchResult | void;
  /** M22 MCP Elicitation 补充参数提交回调 */
  onSubmitMcpElicitation?: (
    elicitationId: string,
    response: McpElicitationResponse,
  ) => Promise<unknown> | void;
  /** M22 MCP OAuth 过期重新授权回调 */
  onRefreshMcpOAuth?: (
    serverKey: string,
    token: string,
    pendingRequestId?: string,
  ) => Promise<unknown> | void;
  /** M24 成果物预览打开回调 */
  onOpenArtifact?: (artifact: AiArtifactItem) => void;
  /** M25 消息级重新生成回调 */
  onRegenerateMessage?: (params: { messageId: string; disableWriteTools: boolean }) => void;
  /** Reissue a fresh confirmation form forward when an HITL card has expired */
  onReissueExpiredTool?: (params: {
    messageId: string;
    toolCallId: string;
    toolName: string;
    toolLabel?: string;
    args?: Record<string, unknown>;
  }) => void | Promise<unknown>;
  /** M25 助手回复版本切换回调 */
  onSwitchMessageRevision?: (messageId: string, nextIndex: number) => void;
  /** M25 用户消息编辑重发回调 */
  onEditResendMessage?: (messageId: string, newContent: string) => void;
  /** M25 从指定消息节点分叉新建会话回调 */
  onForkFromMessage?: (messageId: string) => void;
  /** M32 L2 动态组合卡片提交回调 */
  onSubmitSchemaCard?: (event: DynamicSchemaCardSubmitEvent) => Promise<void> | void;
  /** M33 用户反馈回路回调 */
  onSubmitFeedback?: (dto: SubmitAiMessageFeedbackDto) => Promise<void> | void;
  sessionId?: string;
}

const NON_FOLDABLE_ANNOTATION_TYPES = new Set([
  'ui_card',
  'ui_schema_card',
  'mcp_elicitation',
  'mcp_oauth_required',
  'task_failed_blocked',
  'budget_warning',
]);

type ToolInvocationItem = NonNullable<AiChatMessage['toolInvocations']>[number];

function resolveInvocationStatus(inv: ToolInvocationItem): {
  status: TaskStatus | 'calling' | 'success' | 'error';
  isDenied: boolean;
  isErr: boolean;
  isHitlWaiting: boolean;
  parsedArgs: Record<string, unknown> | undefined;
} {
  let parsedArgs = inv.args;
  if (typeof parsedArgs === 'string') {
    try {
      parsedArgs = JSON.parse(parsedArgs);
    } catch {
      // keep raw string
    }
  }
  const isResult = inv.state === 'result';
  const isDenied = isResult && isToolOutputDenied(inv.result);
  const isErr =
    isResult &&
    !isDenied &&
    (inv.result?.isError === true ||
      inv.result?.status === 'error' ||
      Boolean(inv.result?.error));
  const isHitlWaiting =
    !isResult &&
    (Boolean((inv as any).requiresApproval) || (inv as any).executionMode === 'hitl_confirm');
  const status = isResult
    ? isDenied
      ? TaskStatus.REJECTED
      : isErr
        ? 'error'
        : 'success'
    : isHitlWaiting
      ? TaskStatus.WAITING_APPROVAL
      : 'calling';

  return {
    status,
    isDenied,
    isErr,
    isHitlWaiting,
    parsedArgs: typeof parsedArgs === 'object' && parsedArgs !== null ? parsedArgs : undefined,
  };
}

function isFoldablePreparatoryStep(messages: AiChatMessage[], idx: number): boolean {
  const msg = messages[idx];
  const nextMsg = messages[idx + 1];
  if (!msg || msg.role !== 'assistant') return false;
  if (!nextMsg || nextMsg.role !== 'assistant') return false;
  if (!Array.isArray(msg.toolInvocations) || msg.toolInvocations.length === 0) return false;
  if (Array.isArray(msg.revisions) && msg.revisions.length > 1) return false;
  if (
    Array.isArray(msg.annotations) &&
    msg.annotations.some((a: any) => a?.type && NON_FOLDABLE_ANNOTATION_TYPES.has(a.type))
  ) {
    return false;
  }
  if (extractArtifactsFromMessage(msg).length > 0) return false;

  return msg.toolInvocations.every((inv) => {
    const info = resolveInvocationStatus(inv);
    return inv.state === 'result' && !info.isDenied && !info.isErr && !info.isHitlWaiting;
  });
}

type MessageDisplaySegment =
  | { kind: 'single'; msg: AiChatMessage; idx: number }
  | { kind: 'worked_group'; id: string; items: Array<{ msg: AiChatMessage; idx: number }> };

function buildDisplaySegments(messages: AiChatMessage[]): MessageDisplaySegment[] {
  const segments: MessageDisplaySegment[] = [];
  let i = 0;
  while (i < messages.length) {
    if (isFoldablePreparatoryStep(messages, i)) {
      const items: Array<{ msg: AiChatMessage; idx: number }> = [];
      while (i < messages.length && isFoldablePreparatoryStep(messages, i)) {
        items.push({ msg: messages[i], idx: i });
        i++;
      }
      segments.push({
        kind: 'worked_group',
        id: `worked-${items[0].msg.id}`,
        items,
      });
    } else {
      segments.push({ kind: 'single', msg: messages[i], idx: i });
      i++;
    }
  }
  return segments;
}

function formatGroupDuration(items: Array<{ msg: AiChatMessage }>): string | null {
  const times = items
    .map((item) => {
      const raw = item.msg.createdAt;
      if (raw === undefined || raw === null) return NaN;
      return raw instanceof Date ? raw.getTime() : new Date(raw).getTime();
    })
    .filter((t) => Number.isFinite(t));
  if (times.length < 2) return null;
  const diffSec = Math.round((Math.max(...times) - Math.min(...times)) / 1000);
  if (diffSec < 1) return null;
  if (diffSec < 60) return `${diffSec}s`;
  return `${Math.round(diffSec / 60)}m`;
}

function WorkedStepsGroup({
  groupId,
  items,
  locale,
  i18n,
  onLinkClick,
}: {
  groupId: string;
  items: Array<{ msg: AiChatMessage; idx: number }>;
  locale?: string;
  i18n?: Partial<AgentLocaleMessages>;
  onLinkClick?: (href: string, event: React.MouseEvent<HTMLAnchorElement>) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const isZh = !locale || locale.startsWith('zh');
  const toolCount = items.reduce(
    (sum, item) => sum + (Array.isArray(item.msg.toolInvocations) ? item.msg.toolInvocations.length : 0),
    0,
  );
  const durationLabel = formatGroupDuration(items);
  const summaryText = isZh
    ? durationLabel
      ? `已执行 ${durationLabel} · ${toolCount} 步操作`
      : `已执行 ${toolCount} 步操作`
    : durationLabel
      ? `Worked for ${durationLabel} · ${toolCount} steps`
      : `Worked · ${toolCount} steps`;

  return (
    <div
      data-testid="worked-steps-group"
      data-group-id={groupId}
      className="my-0.5 text-xs select-text"
    >
      <button
        type="button"
        data-testid="worked-steps-toggle"
        aria-expanded={expanded}
        onClick={() => setExpanded((prev) => !prev)}
        className="inline-flex items-center gap-1.5 py-0.5 text-xs text-muted-foreground/65 hover:text-foreground transition-colors cursor-pointer select-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring rounded"
      >
        <CheckCircle2 className="w-3 h-3 text-muted-foreground/50 shrink-0" aria-hidden="true" />
        <span>{summaryText}</span>
        {expanded ? (
          <ChevronDown className="w-3.5 h-3.5 text-muted-foreground/50 shrink-0" aria-hidden="true" />
        ) : (
          <ChevronRight className="w-3.5 h-3.5 text-muted-foreground/50 shrink-0" aria-hidden="true" />
        )}
      </button>

      {expanded && (
        <div
          data-testid="worked-steps-body"
          className="ml-1.5 mt-1.5 pl-3 border-l border-border/50 dark:border-neutral-800 space-y-2"
        >
          {items.map(({ msg }) => (
            <div key={msg.id} className="space-y-1">
              {Boolean(msg.reasoning) && (
                <AiReasoningCard
                  reasoning={msg.reasoning!}
                  isStreaming={false}
                  hasFinalContent={Boolean(msg.content)}
                  locale={locale}
                  i18n={i18n}
                />
              )}
              {Array.isArray(msg.toolInvocations) &&
                msg.toolInvocations.map((inv) => {
                  const { status, parsedArgs } = resolveInvocationStatus(inv);
                  return (
                    <ToolStateCard
                      key={inv.toolCallId}
                      toolCallId={inv.toolCallId}
                      toolName={inv.toolName || 'tool'}
                      executor={(inv as any).executor}
                      executionMode={(inv as any).executionMode}
                      toolLabel={(inv as any).toolLabel}
                      locale={locale}
                      status={status}
                      args={parsedArgs}
                      result={inv.result}
                      compact={true}
                      defaultExpanded={false}
                    />
                  );
                })}
              {Boolean(msg.content) && (
                <div className="text-xs text-muted-foreground/80 leading-relaxed pl-1">
                  <AiMarkdownViewer
                    content={msg.content}
                    isStreaming={false}
                    onLinkClick={onLinkClick}
                    locale={locale}
                    i18n={i18n}
                  />
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * AI 对话消息流展示组件
 * 1. Renders clean Codex-style user pills and avatar-free assistant responses;
 * 2. Folds consecutive completed preparatory tool steps into a whisper-quiet summary line;
 * 3. Keeps HITL approval cards, errors, and final answers directly visible;
 * 4. Smart auto-scroll to bottom with subtle floating button.
 */
export function AiMessageList({
  messages = [],
  isLoading = false,
  className = '',
  onLinkClick,
  emptyState,
  locale,
  i18n,
  onApproveTool,
  onRejectTool,
  onRefreshToolTicket,
  onNavigateIntervention,
  onCardAction,
  onSubmitMcpElicitation,
  onRefreshMcpOAuth,
  onOpenArtifact,
  onRegenerateMessage,
  onReissueExpiredTool,
  onSwitchMessageRevision,
  onSubmitFeedback,
  sessionId,
  onEditResendMessage,
  onForkFromMessage,
  onSubmitSchemaCard,
}: AiMessageListProps) {
  const dict = getLocaleDictionary(locale, i18n);
  const containerRef = useRef<HTMLDivElement>(null);
  const bottomAnchorRef = useRef<HTMLDivElement>(null);
  const [shouldAutoScroll, setShouldAutoScroll] = useState<boolean>(true);
  const isProgrammaticScrollRef = useRef<boolean>(false);
  const programmaticTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // 平滑滚动到底部（设置标志位，区分程序化平滑滚动与用户主动上滑，避免动画过渡期误关吸底）
  const scrollToBottom = useCallback((behavior: ScrollBehavior = 'smooth') => {
    if (behavior === 'smooth') {
      isProgrammaticScrollRef.current = true;
      bottomAnchorRef.current?.scrollIntoView({ behavior: 'smooth' });
    } else {
      bottomAnchorRef.current?.scrollIntoView({ behavior: 'auto' });
    }
  }, []);

  // 当用户主动滚轮或触摸滑动时，立即复位程序化标记，准确响应用户交互意图
  const handleUserInteraction = useCallback(() => {
    isProgrammaticScrollRef.current = false;
  }, []);

  // 监听容器滚动，计算距底距离
  const handleScroll = useCallback(() => {
    const el = containerRef.current!;

    const distanceToBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    // 当滚动到达底部范围，平滑滚动自然完成，复位程序化标记并保持吸底
    if (distanceToBottom <= 40) {
      isProgrammaticScrollRef.current = false;
      setShouldAutoScroll(true);
      return;
    }

    // 若当前仍处于程序触发的平滑滚动过渡期，忽略中间过渡距离
    if (isProgrammaticScrollRef.current) return;

    // 用户主动向上滑动距离底部 > 80px 时暂停吸底
    if (distanceToBottom > 80) {
      setShouldAutoScroll(false);
    }
  }, []);

  // 监听浏览器原生 scrollend 事件，滚动彻底结束时复位程序化滚动状态
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const handleScrollEnd = () => {
      isProgrammaticScrollRef.current = false;
    };
    el.addEventListener?.('scrollend', handleScrollEnd);
    return () => {
      el.removeEventListener?.('scrollend', handleScrollEnd);
    };
  }, []);

  // 消息更新或流式增量吐字推进时，若吸底模式激活则平滑吸底（依赖指纹变化，杜绝数组引用不变导致漏触发）
  const lastMsg = messages[messages.length - 1];
  const streamFingerprint = `${messages.length}:${lastMsg?.id ?? ''}:${lastMsg?.content?.length ?? 0}:${lastMsg?.reasoning?.length ?? 0}`;
  const isInitialMountRef = useRef<boolean>(true);

  useEffect(() => {
    // 初次挂载由下方的 'auto' 统一处理，跳过首帧 smooth 避免阻塞初次滚动判定
    if (isInitialMountRef.current) {
      isInitialMountRef.current = false;
      return;
    }
    if (shouldAutoScroll) {
      scrollToBottom('smooth');
    }
  }, [messages, streamFingerprint, isLoading, shouldAutoScroll, scrollToBottom]);

  // 初次挂载即时吸底（零延迟）
  useEffect(() => {
    scrollToBottom('auto');
  }, [scrollToBottom]);

  if (messages.length === 0) {
    return (
      <div
        role="log"
        aria-live="polite"
        aria-relevant="additions text"
        aria-busy={isLoading}
        data-testid="ai-message-list-empty"
        className={`flex-1 flex flex-col items-center justify-center p-4 sm:p-6 text-center text-muted-foreground min-w-0 overflow-x-hidden overflow-y-auto ${className}`}
      >
        {emptyState ?? (
          <div className="space-y-3">
            <div className="w-12 h-12 rounded-full bg-primary/10 text-primary flex items-center justify-center mx-auto">
              <Bot className="w-6 h-6" />
            </div>
            <p className="text-sm">{dict.messageList.emptyPlaceholder}</p>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="relative flex-1 flex flex-col min-h-0 min-w-0 overflow-x-hidden">
      <div
        ref={containerRef}
        role="log"
        aria-live="polite"
        aria-relevant="additions text"
        aria-busy={isLoading}
        data-testid="ai-message-list-container"
        onScroll={handleScroll}
        onWheel={handleUserInteraction}
        onTouchMove={handleUserInteraction}
        className={`flex-1 overflow-y-auto overflow-x-hidden px-4 py-5 space-y-5 select-text min-w-0 max-w-full ${className}`}
      >
        {buildDisplaySegments(messages).map((segment) => {
          if (segment.kind === 'worked_group') {
            return (
              <WorkedStepsGroup
                key={segment.id}
                groupId={segment.id}
                items={segment.items}
                locale={locale}
                i18n={i18n}
                onLinkClick={onLinkClick}
              />
            );
          }

          const { msg, idx } = segment;
          const isUser = msg.role === 'user';
          const isLast = idx === messages.length - 1;
          const isAssistantStreaming = !isUser && isLast && isLoading;
          const isFollowedByAssistant = messages[idx + 1]?.role === 'assistant';

          if (isUser) {
            let userActionsNode: React.ReactNode = null;
            if (onEditResendMessage || onForkFromMessage) {
              userActionsNode = (
                <div className="opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity duration-150">
                  <AiMessageItemActions
                    messageId={msg.id}
                    role="user"
                    content={msg.content}
                    disabled={isLoading}
                    locale={locale}
                    onEditResend={onEditResendMessage}
                    onForkFromMessage={onForkFromMessage}
                  />
                </div>
              );
            }

            return (
              <div
                key={msg.id}
                data-testid="user-message-bubble"
                className="group flex flex-col items-end gap-1"
              >
                <div className="flex justify-end items-end gap-1.5 w-full">
                  <button
                    type="button"
                    title="复制内容"
                    aria-label="复制内容"
                    onClick={() => {
                      if (typeof navigator !== 'undefined' && navigator.clipboard) {
                        navigator.clipboard.writeText(msg.content);
                      }
                    }}
                    className="opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity duration-150 p-1 rounded-md hover:bg-muted/60 dark:hover:bg-neutral-800/70 text-muted-foreground/70 hover:text-foreground cursor-pointer shrink-0"
                  >
                    <Copy className="w-3.5 h-3.5" />
                  </button>
                  <div className="max-w-[85%] rounded-2xl px-3.5 py-2 text-sm leading-relaxed break-words select-text cursor-text bg-neutral-100/90 text-neutral-900 border border-neutral-200/75 dark:bg-neutral-800/85 dark:text-neutral-100 dark:border-neutral-700/60">
                    {msg.content}
                  </div>
                </div>
                {userActionsNode}
              </div>
            );
          }

          const hasCompletedWriteTools = Array.isArray(msg.toolInvocations)
            ? msg.toolInvocations.some(
                (t) =>
                  t.state === 'result' &&
                  (t.executionMode === ExecutionMode.HITL_CONFIRM ||
                    t.executionMode === ExecutionMode.HUMAN_ONLY ||
                    Boolean(t.requiresApproval)),
              )
            : false;

          const activeRevision =
            Array.isArray(msg.revisions) && msg.revisions.length > 0
              ? msg.revisions[msg.activeRevisionIndex ?? msg.revisions.length - 1]
              : undefined;
          const displayContent = activeRevision?.content ?? msg.content;

          const hasRevisions = Array.isArray(msg.revisions) && msg.revisions.length > 1;
          const hasItemActions = Boolean(
            onRegenerateMessage || onSwitchMessageRevision || onEditResendMessage || onForkFromMessage || hasRevisions,
          );
          const hasFeedback = Boolean(onSubmitFeedback);
          const showFooterBar =
            !isAssistantStreaming &&
            (!isFollowedByAssistant || hasRevisions) &&
            (Boolean(displayContent) || hasItemActions || hasFeedback);

          const assistantActionsNode = showFooterBar ? (
            <div
              className={`pt-0.5 flex flex-wrap items-center gap-1 transition-opacity duration-150 ${
                isLast
                  ? 'opacity-55 group-hover:opacity-100 group-focus-within:opacity-100'
                  : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100'
              }`}
            >
              {Boolean(displayContent) && (
                <AiSpeechOutputButton text={displayContent} locale={locale} />
              )}
              {hasItemActions && (
                <AiMessageItemActions
                  messageId={msg.id}
                  role={msg.role}
                  content={displayContent}
                  hasCompletedWriteTools={hasCompletedWriteTools}
                  revisions={msg.revisions}
                  activeRevisionIndex={msg.activeRevisionIndex}
                  disabled={isLoading}
                  locale={locale}
                  onRegenerate={onRegenerateMessage}
                  onSwitchRevision={onSwitchMessageRevision}
                  onEditResend={onEditResendMessage}
                  onForkFromMessage={onForkFromMessage}
                />
              )}
              {hasFeedback && (
                <AiMessageFeedback
                  messageId={msg.id}
                  sessionId={sessionId}
                  disabled={isLoading}
                  locale={locale}
                  onSubmitFeedback={onSubmitFeedback}
                />
              )}
            </div>
          ) : null;

          return (
            <div
              key={msg.id}
              data-testid="assistant-message-bubble"
              className="group w-full space-y-2 select-text"
            >
              {/* Reasoning accordion */}
              {Boolean(msg.reasoning) && (
                <AiReasoningCard
                  reasoning={msg.reasoning!}
                  isStreaming={isAssistantStreaming}
                  hasFinalContent={Boolean(msg.content)}
                  locale={locale}
                  i18n={i18n}
                />
              )}

              {/* Tool invocation state cards */}
              {Array.isArray(msg.toolInvocations) && msg.toolInvocations.length > 0 && (
                <div className="space-y-1.5 my-1" data-testid="tool-invocations-list">
                  {msg.toolInvocations.map((inv) => {
                    const { status, parsedArgs } = resolveInvocationStatus(inv);

                    return (
                      <ToolStateCard
                        key={inv.toolCallId}
                        toolCallId={inv.toolCallId}
                        toolName={inv.toolName || 'tool'}
                        executor={(inv as any).executor}
                        executionMode={(inv as any).executionMode}
                        toolLabel={(inv as any).toolLabel}
                        locale={locale}
                        status={status}
                        args={parsedArgs}
                        result={inv.result}
                        actionTicket={(inv as any).actionTicket}
                        ticketExpiresAt={(inv as any).ticketExpiresAt}
                        proposalVersion={(inv as any).proposalVersion}
                        onApprove={
                          onApproveTool
                            ? (finalArgs) =>
                                onApproveTool({
                                  toolCallId: inv.toolCallId,
                                  actionTicket: (inv as any).actionTicket,
                                  modifiedArgs: finalArgs,
                                }) as void | Promise<void>
                            : undefined
                        }
                        onReject={
                          onRejectTool
                            ? (reason) =>
                                onRejectTool({
                                  toolCallId: inv.toolCallId,
                                  reason,
                                }) as void | Promise<void>
                            : undefined
                        }
                        onRefreshTicket={
                          onRefreshToolTicket
                            ? (modifiedArgs) =>
                                onRefreshToolTicket({
                                  toolCallId: inv.toolCallId,
                                  modifiedArgs,
                                })
                            : undefined
                        }
                        regenerateDisabled={isLoading}
                        onRegenerate={
                          onReissueExpiredTool
                            ? () =>
                                onReissueExpiredTool({
                                  messageId: msg.id,
                                  toolCallId: inv.toolCallId,
                                  toolName: inv.toolName || 'tool',
                                  toolLabel: (inv as any).toolLabel,
                                  args: parsedArgs,
                                }) as void | Promise<void>
                            : onRegenerateMessage
                              ? () =>
                                  onRegenerateMessage({
                                    messageId: msg.id,
                                    disableWriteTools: hasCompletedWriteTools,
                                  })
                              : undefined
                        }
                        onRetry={
                          status === 'error' && onRegenerateMessage
                            ? () =>
                                onRegenerateMessage({
                                  messageId: msg.id,
                                  disableWriteTools: hasCompletedWriteTools,
                                })
                            : undefined
                        }
                        errorMessage={
                          inv.result?.errorMessage ||
                          inv.result?.message ||
                          (typeof inv.result?.error === 'string' ? inv.result.error : undefined)
                        }
                        defaultExpanded={status !== 'success'}
                      />
                    );
                  })}
                </div>
              )}

              {/* Assistant prose / streaming indicator */}
              {Boolean(displayContent) ? (
                <AiMarkdownViewer
                  content={displayContent}
                  isStreaming={isAssistantStreaming}
                  onLinkClick={onLinkClick}
                  locale={locale}
                  i18n={i18n}
                />
              ) : isAssistantStreaming ? (
                <div className="flex items-center gap-2 py-1.5 text-muted-foreground/75 text-xs">
                  <span className="w-1.5 h-1.5 rounded-full bg-muted-foreground/60 animate-pulse" />
                  <span>{dict.panel.inputDisabledPlaceholder}</span>
                </div>
              ) : null}

              {/* M19 知识库引用溯源角标 */}
              {Array.isArray(msg.annotations) &&
                msg.annotations
                  .filter((a: any) => a?.type === 'kb_citations' && Array.isArray(a.citations))
                  .map((kbAnn: any, kIdx: number) => (
                    <AiCitationList
                      key={`kb-cit-${kIdx}`}
                      citations={kbAnn.citations}
                      locale={locale}
                    />
                  ))}

              {/* M21 L1 预置业务交互卡片 */}
              {Array.isArray(msg.annotations) &&
                msg.annotations
                  .filter((a: any) => a?.type === 'ui_card' && a?.payload)
                  .map((cardAnn: any, cIdx: number) => (
                    <ApprovalActionCard
                      key={cardAnn.payload.cardId || `card-${cIdx}`}
                      payload={cardAnn.payload}
                      onAction={onCardAction}
                      locale={locale}
                    />
                  ))}

              {/* M33 月度预算软告警提示条 */}
              {Array.isArray(msg.annotations) &&
                msg.annotations
                  .filter((a: any) => a?.type === 'budget_warning' && a?.payload)
                  .map((bwAnn: any, bIdx: number) => (
                    <div
                      key={`budget-warn-${bIdx}`}
                      data-testid="budget-warning-banner"
                      className="mb-2 flex items-start gap-2 rounded-xl border border-amber-200/80 bg-amber-50/75 px-3 py-2 text-xs text-amber-800 dark:border-amber-800/60 dark:bg-amber-950/30 dark:text-amber-200"
                    >
                      <OctagonAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
                      <span>
                        {bwAnn.payload?.message ||
                          `月度 AI 预算已使用 ${Math.round((bwAnn.payload?.usageRatio || 0) * 100)}%，请注意控制额度。`}
                      </span>
                    </div>
                  ))}

              {/* M32 L2 参数化动态组合卡片 (A2UI) */}
              {Array.isArray(msg.annotations) &&
                msg.annotations
                  .filter((a: any) => a?.type === 'ui_schema_card' && a?.payload)
                  .map((schemaAnn: any, sIdx: number) => (
                    <DynamicSchemaCard
                      key={schemaAnn.payload.cardId || `schema-card-${sIdx}`}
                      payload={schemaAnn.payload}
                      onSubmit={onSubmitSchemaCard}
                      locale={locale}
                    />
                  ))}

              {/* M22 MCP Elicitation / OAuth 重授权交互卡片 */}
              {Array.isArray(msg.annotations) &&
                msg.annotations
                  .filter(
                    (a: any) =>
                      (a?.type === 'mcp_elicitation' || a?.type === 'mcp_oauth_required') &&
                      a?.payload,
                  )
                  .map((mcpAnn: any, mIdx: number) =>
                    mcpAnn.type === 'mcp_elicitation' ? (
                      <McpElicitationCard
                        key={mcpAnn.payload.elicitationId || `mcp-elic-${mIdx}`}
                        request={mcpAnn.payload}
                        onSubmitElicitation={onSubmitMcpElicitation}
                        locale={locale}
                      />
                    ) : (
                      <McpElicitationCard
                        key={mcpAnn.payload.serverKey || `mcp-oauth-${mIdx}`}
                        oauthRequired={mcpAnn.payload}
                        onRefreshOAuth={onRefreshMcpOAuth}
                        locale={locale}
                      />
                    ),
                  )}

              {/* M24 内联任务成果物卡片 */}
              {(() => {
                const msgArtifacts = extractArtifactsFromMessage(msg);
                if (msgArtifacts.length === 0) return null;
                return (
                  <div className="space-y-1.5 mt-2" data-testid="message-artifacts-list">
                    {msgArtifacts.map((art) => (
                      <div
                        key={art.id}
                        data-testid={`artifact-inline-card-${art.id}`}
                        className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl border border-border/70 bg-card/80 text-xs min-w-0"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <FileText className="w-4 h-4 text-muted-foreground shrink-0" />
                          <div className="min-w-0">
                            <div className="font-medium text-foreground truncate">{art.fileName}</div>
                            <div className="text-[11px] text-muted-foreground">
                              {art.kind.toUpperCase()} · {art.sizeBytes} B
                            </div>
                          </div>
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          {onOpenArtifact && (
                            <button
                              type="button"
                              data-testid={`artifact-preview-btn-${art.id}`}
                              onClick={() => onOpenArtifact(art)}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-border/70 bg-background hover:bg-muted text-[11px] font-medium cursor-pointer focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                            >
                              <Eye className="w-3 h-3" />
                              <span>{!locale || locale.startsWith('zh') ? '预览' : 'Preview'}</span>
                            </button>
                          )}
                          <button
                            type="button"
                            data-testid={`artifact-download-btn-${art.id}`}
                            onClick={() => downloadArtifact(art)}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-primary text-primary-foreground hover:bg-primary/90 text-[11px] font-medium cursor-pointer focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                          >
                            <Download className="w-3 h-3" />
                            <span>{!locale || locale.startsWith('zh') ? '下载' : 'Download'}</span>
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                );
              })()}

              {/* M14 多步失败阻断 & 转人工接管卡片 */}
              {Array.isArray(msg.annotations) &&
                msg.annotations
                  .filter((a: any) => a?.type === 'task_failed_blocked')
                  .map((blocked: any, bIdx: number) => (
                    <div
                      key={`blocked-${blocked.ticketId || bIdx}`}
                      role="alert"
                      data-testid="task-failed-blocked-card"
                      className="mt-2 rounded-xl border border-red-200/90 dark:border-red-900/60 bg-red-50/70 dark:bg-red-950/35 p-3 text-xs text-red-700 dark:text-red-300 space-y-2"
                    >
                      <div className="flex items-start gap-2">
                        <OctagonAlert className="w-4 h-4 shrink-0 mt-0.5 text-red-600 dark:text-red-400" aria-hidden="true" />
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="font-semibold text-red-800 dark:text-red-200">
                            任务多步执行已阻断 · 已创建人工接管工单
                          </div>
                          <p className="text-[11px] leading-relaxed opacity-90">
                            前置已生效步骤 {blocked.completedStepsCount ?? 0} 步已完整保留，未执行后续危险步骤。
                            {blocked.failedToolName ? ` 失败节点：${blocked.failedToolName}。` : ''}
                            {blocked.errorMessage ? ` 原因：${blocked.errorMessage}` : ''}
                          </p>
                        </div>
                      </div>
                      <div className="flex items-center justify-between gap-2 pt-1.5 border-t border-red-200/70 dark:border-red-900/50">
                        <span className="font-mono text-[11px] opacity-80">
                          工单编号：{blocked.ticketId}
                        </span>
                        <button
                          type="button"
                          data-testid="view-intervention-ticket-btn"
                          onClick={() => {
                            const url =
                              blocked.interventionUrl ||
                              `/ai-agent/interventions?id=${encodeURIComponent(blocked.ticketId || '')}`;
                            onNavigateIntervention?.(url, blocked.ticketId);
                          }}
                          className="inline-flex items-center gap-1 rounded-md border border-red-300/80 dark:border-red-800/80 bg-background/90 dark:bg-neutral-900/80 px-2.5 py-1 text-[11px] font-medium text-red-700 dark:text-red-300 hover:bg-red-100/70 dark:hover:bg-red-900/50 transition-colors cursor-pointer"
                        >
                          <span>查看并接管工单</span>
                          <ArrowUpRight className="w-3.5 h-3.5" aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  ))}

              {/* Compact unified footer bar (TTS + actions + feedback) */}
              {assistantActionsNode}
            </div>
          );
        })}

        {/* 底部吸底锚点 */}
        <div ref={bottomAnchorRef} className="h-px w-full" aria-hidden="true" />
      </div>

      {/* Scroll-to-bottom floating button (quiet Codex pill, no bounce) */}
      {!shouldAutoScroll && (
        <button
          type="button"
          data-testid="scroll-to-bottom-btn"
          aria-label="回到底部"
          onClick={() => {
            scrollToBottom('smooth');
            setShouldAutoScroll(true);
          }}
          className="absolute bottom-3 left-1/2 -translate-x-1/2 z-20 flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-foreground/85 bg-background/95 dark:bg-neutral-900/95 backdrop-blur-xs border border-border/80 dark:border-neutral-700/70 rounded-full shadow-sm hover:bg-muted dark:hover:bg-neutral-800 transition-colors cursor-pointer"
        >
          <ArrowDown className="w-3.5 h-3.5 text-muted-foreground" />
          <span>回到底部</span>
        </button>
      )}
    </div>
  );
}
