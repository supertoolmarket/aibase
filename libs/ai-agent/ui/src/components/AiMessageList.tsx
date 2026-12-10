import React, { useEffect, useRef, useState, useCallback } from 'react';
import { Bot, User, ArrowDown, Copy, OctagonAlert, ArrowUpRight, FileText, Download, Eye } from 'lucide-react';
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

/**
 * AI 对话消息流展示组件
 * 1. 渲染用户与助手消息气泡；
 * 2. 深度集成 DeepSeek / 思考链折叠器 (<ReasoningAccordion />)；
 * 3. 富文本安全渲染与代码高亮 (<AiMarkdownViewer />)；
 * 4. 智能平滑吸底：向上滑动 > 80px 暂停吸底并弹出“回到底部”悬浮按钮，回到底部时自动恢复吸底。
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
        className={`flex-1 overflow-y-auto overflow-x-hidden p-4 space-y-6 select-text min-w-0 max-w-full ${className}`}
      >
        {messages.map((msg, idx) => {
          const isUser = msg.role === 'user';
          const isLast = idx === messages.length - 1;
          const isAssistantStreaming = !isUser && isLast && isLoading;

          if (isUser) {
            let userActionsNode: React.ReactNode = null;
            if (onEditResendMessage || onForkFromMessage) {
              userActionsNode = (
                <div className="pr-9">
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
                <div className="flex justify-end items-end gap-2 w-full">
                  <button
                    type="button"
                    title="复制内容"
                    aria-label="复制内容"
                    onClick={() => {
                      if (typeof navigator !== 'undefined' && navigator.clipboard) {
                        navigator.clipboard.writeText(msg.content);
                      }
                    }}
                    className="opacity-0 group-hover:opacity-100 transition-opacity p-1 rounded hover:bg-muted text-muted-foreground hover:text-foreground cursor-pointer shrink-0"
                  >
                    <Copy className="w-3.5 h-3.5" />
                  </button>
                  <div className="max-w-[85%] rounded-2xl rounded-tr-xs px-4 py-2.5 bg-primary text-primary-foreground text-sm shadow-xs break-words select-text cursor-text">
                    {msg.content}
                  </div>
                  <div className="w-7 h-7 rounded-full bg-primary/20 text-primary flex items-center justify-center shrink-0">
                    <User className="w-4 h-4" />
                  </div>
                </div>
                {userActionsNode}
              </div>
            );
          }

          let assistantActionsNode: React.ReactNode = null;
          const hasRevisions = Array.isArray(msg.revisions) && msg.revisions.length > 1;
          const hasItemActions = Boolean(
            onRegenerateMessage || onSwitchMessageRevision || onEditResendMessage || onForkFromMessage || hasRevisions,
          );
          const hasFeedback = Boolean(onSubmitFeedback);
          if (!isAssistantStreaming && (hasItemActions || hasFeedback)) {
            assistantActionsNode = (
              <div className="pt-1 flex flex-wrap items-center gap-2">
                {hasItemActions && (
                  <AiMessageItemActions
                    messageId={msg.id}
                    role={msg.role}
                    content={
                      Array.isArray(msg.revisions) && msg.revisions.length > 0
                        ? msg.revisions[
                            msg.activeRevisionIndex ?? msg.revisions.length - 1
                          ]?.content ?? msg.content
                        : msg.content
                    }
                    hasCompletedWriteTools={
                      Array.isArray(msg.toolInvocations)
                        ? msg.toolInvocations.some(
                            (t) =>
                              t.state === 'result' &&
                              (t.executionMode === ExecutionMode.HITL_CONFIRM ||
                                t.executionMode === ExecutionMode.HUMAN_ONLY ||
                                Boolean(t.requiresApproval)),
                          )
                        : false
                    }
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
            );
          }

          return (
            <div
              key={msg.id}
              data-testid="assistant-message-bubble"
              className="flex justify-start items-start gap-3"
            >
              <div className="w-7 h-7 rounded-full bg-primary/10 text-primary flex items-center justify-center shrink-0 mt-0.5 border border-primary/20">
                <Bot className="w-4 h-4" />
              </div>
              <div className="flex-1 min-w-0 max-w-[90%] space-y-2 select-text">
                {/* 思考链展示折叠区 (M17: 推演中自动展开计时，出正文或结束后自动折叠) */}
                {Boolean(msg.reasoning) && (
                  <AiReasoningCard
                    reasoning={msg.reasoning!}
                    isStreaming={isAssistantStreaming}
                    hasFinalContent={Boolean(msg.content)}
                    locale={locale}
                    i18n={i18n}
                  />
                )}

                {/* 工具调用状态卡片 */}
                {Array.isArray(msg.toolInvocations) && msg.toolInvocations.length > 0 && (
                  <div className="space-y-2 my-1" data-testid="tool-invocations-list">
                    {msg.toolInvocations.map((inv) => {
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
                        (Boolean((inv as any).requiresApproval) ||
                          (inv as any).executionMode === 'hitl_confirm');
                      const status = isResult
                        ? isDenied
                          ? TaskStatus.REJECTED
                          : isErr
                            ? 'error'
                            : 'success'
                        : isHitlWaiting
                          ? TaskStatus.WAITING_APPROVAL
                          : 'calling';

                      return (
                        <ToolStateCard
                          key={inv.toolCallId}
                          toolCallId={inv.toolCallId}
                          toolName={inv.toolName || 'tool'}
                          executor={(inv as any).executor}
                          executionMode={(inv as any).executionMode}
                          toolLabel={(inv as any).toolLabel}
                          status={status}
                          args={typeof parsedArgs === 'object' && parsedArgs !== null ? parsedArgs : undefined}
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

                {/* 消息正文与打字机输出 */}
                {(() => {
                  const activeRevision =
                    Array.isArray(msg.revisions) && msg.revisions.length > 0
                      ? msg.revisions[msg.activeRevisionIndex ?? msg.revisions.length - 1]
                      : undefined;
                  const displayContent = activeRevision?.content ?? msg.content;
                  return Boolean(displayContent) ? (
                    <>
                      <AiMarkdownViewer
                        content={displayContent}
                        isStreaming={isAssistantStreaming}
                        onLinkClick={onLinkClick}
                        locale={locale}
                        i18n={i18n}
                      />
                      {!isAssistantStreaming && (
                        <div className="flex items-center gap-2 pt-1">
                          <AiSpeechOutputButton text={displayContent} locale={locale} />
                        </div>
                      )}
                    </>
                  ) : isAssistantStreaming ? (
                    <div className="flex items-center gap-1.5 py-2 text-muted-foreground text-xs">
                      <span className="w-1.5 h-1.5 rounded-full bg-primary/70 animate-bounce" />
                      <span className="w-1.5 h-1.5 rounded-full bg-primary/70 animate-bounce [animation-delay:0.2s]" />
                      <span className="w-1.5 h-1.5 rounded-full bg-primary/70 animate-bounce [animation-delay:0.4s]" />
                      <span className="ml-1">{dict.panel.inputDisabledPlaceholder}</span>
                    </div>
                  ) : null;
                })()}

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
                        className="mb-2 flex items-start gap-2 rounded-lg border border-amber-400/60 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-500/40 dark:bg-amber-950/40 dark:text-amber-200"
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
                          className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg border border-border bg-card/80 text-xs min-w-0"
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <FileText className="w-4 h-4 text-primary shrink-0" />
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
                                className="inline-flex items-center gap-1 px-2 py-1 rounded border border-border bg-background hover:bg-muted text-[11px] font-medium cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                              >
                                <Eye className="w-3 h-3" />
                                <span>{!locale || locale.startsWith('zh') ? '预览' : 'Preview'}</span>
                              </button>
                            )}
                            <button
                              type="button"
                              data-testid={`artifact-download-btn-${art.id}`}
                              onClick={() => downloadArtifact(art)}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded bg-primary text-primary-foreground hover:bg-primary/90 text-[11px] font-medium cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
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
                        className="mt-2 rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-xs text-destructive space-y-2"
                      >
                        <div className="flex items-start gap-2">
                          <OctagonAlert className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="font-semibold text-destructive">
                              任务多步执行已阻断 · 已创建人工接管工单
                            </div>
                            <p className="text-[11px] leading-relaxed text-destructive/90">
                              前置已生效步骤 {blocked.completedStepsCount ?? 0} 步已完整保留，未执行后续危险步骤。
                              {blocked.failedToolName ? ` 失败节点：${blocked.failedToolName}。` : ''}
                              {blocked.errorMessage ? ` 原因：${blocked.errorMessage}` : ''}
                            </p>
                          </div>
                        </div>
                        <div className="flex items-center justify-between gap-2 pt-1 border-t border-destructive/20">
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
                            className="inline-flex items-center gap-1 rounded-md bg-destructive px-2.5 py-1 text-[11px] font-medium text-destructive-foreground hover:bg-destructive/90 transition-colors cursor-pointer"
                          >
                            <span>查看并接管工单</span>
                            <ArrowUpRight className="w-3.5 h-3.5" aria-hidden="true" />
                          </button>
                        </div>
                      </div>
                    ))}

                {/* M25 消息级原子操作栏 + M33 内联点赞/点踩反馈 */}
                {assistantActionsNode}
              </div>
            </div>
          );
        })}

        {/* 底部吸底锚点 */}
        <div ref={bottomAnchorRef} className="h-px w-full" aria-hidden="true" />
      </div>

      {/* 向上滚动 > 80px 时弹出的平滑回底按钮 */}
      {!shouldAutoScroll && (
        <button
          type="button"
          data-testid="scroll-to-bottom-btn"
          aria-label="回到底部"
          onClick={() => {
            scrollToBottom('smooth');
            setShouldAutoScroll(true);
          }}
          className="absolute bottom-3 left-1/2 -translate-x-1/2 z-20 flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-foreground bg-card/90 backdrop-blur-xs border border-border rounded-full shadow-md hover:bg-accent hover:text-accent-foreground transition-all cursor-pointer"
        >
          <ArrowDown className="w-3.5 h-3.5 text-primary animate-bounce" />
          <span>回到底部</span>
        </button>
      )}
    </div>
  );
}
