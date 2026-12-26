import React, { useCallback, useMemo, useState } from 'react';
import { AlertCircle, Check, Copy, RefreshCw, Bot } from 'lucide-react';
import type {
  AgentDisplayMode,
  AiArtifactItem,
  AiErrorPayload,
  AiMentionCandidate,
  AiQuickPromptItem,
  AiSlashCommandCandidate,
  AgentLocaleMessages,
  AttachmentParseResult,
  ChatAttachmentPayload,
  DynamicSchemaCardSubmitEvent,
  HitlTicketRefreshResponse,
  ApprovalActionCardPayload,
  ApplyBusinessPatchResult,
  McpElicitationResponse,
} from '@supertoolmarket/ai-agent-core';
import { AiMessageList, type AiChatMessage } from './AiMessageList';
import {
  AiPromptInput,
  type AiInputPlusMenuItem,
  type AiModelReasoningConfig,
} from './AiPromptInput';
import { AiQuickPrompts } from './AiQuickPrompts';
import { getLocaleDictionary } from '../locales';

export interface AgentChatPanelProps {
  /** 呈现模式 */
  mode?: AgentDisplayMode;
  /** 模式切换回调 */
  onModeChange?: (mode: AgentDisplayMode) => void;
  /** 对话面板标题 */
  title?: React.ReactNode;
  /** 快捷推荐指令列表 */
  quickPrompts?: string[];
  /** 结构化错误对象 */
  error?: AiErrorPayload | null;
  /** 是否可重试 */
  isRetryable?: boolean;
  /** 重试倒计时（秒） */
  retryCountdown?: number;
  /** 重试回调 */
  onRetry?: () => void;
  /** 中断/停止生成回调 */
  onStop?: () => void;
  /** 发送消息回调（M17 支持附带多模态/文档附件列表） */
  onSend: (message: string, attachments?: ChatAttachmentPayload[]) => void;
  /** M17 文档附件解析回调 */
  onParseAttachment?: (file: File) => Promise<AttachmentParseResult>;
  /** 是否开启多模态附件上传（默认 true） */
  enableAttachments?: boolean;
  /** 消息流列表 */
  messages: AiChatMessage[];
  /** 是否正在流式生成中 */
  isLoading: boolean;
  /** 输入框占位提示文本 */
  inputPlaceholder?: string;
  /** 自定义类名 */
  className?: string;
  /** 链接点击拦截回调 */
  onLinkClick?: (href: string, event: React.MouseEvent<HTMLAnchorElement>) => void;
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
  /** M24 场景化推荐词结构化列表 */
  quickPromptItems?: AiQuickPromptItem[];
  /** M24 空态推荐词上下文徽标 */
  quickPromptContextLabel?: string;
  /** M24 @ 实体提及候选项 */
  mentionCandidates?: AiMentionCandidate[];
  /** M24 / 快捷技能指令候选项 */
  slashCommands?: AiSlashCommandCandidate[];
  /** M24 本地草稿存储 Key（按租户 + 会话隔离） */
  draftStorageKey?: string;
  /** M24 点击成果物预览回调 */
  onOpenArtifact?: (artifact: AiArtifactItem) => void;
  /** M25 消息级重新生成回调（自动携带写操作防重标记） */
  onRegenerateMessage?: (params: { messageId: string; disableWriteTools: boolean }) => void;
  /** Reissue a fresh confirmation form forward when an HITL card has expired */
  onReissueExpiredTool?: (params: {
    messageId: string;
    toolCallId: string;
    toolName: string;
    toolLabel?: string;
    args?: Record<string, unknown>;
  }) => void | Promise<unknown>;
  /** M25 助手回复多版本切换回调 */
  onSwitchMessageRevision?: (messageId: string, nextIndex: number) => void;
  /** M25 用户消息编辑并重发回调 */
  onEditResendMessage?: (messageId: string, newContent: string) => void;
  /** M25 从指定消息节点分叉新建会话回调 */
  onForkFromMessage?: (messageId: string) => void;
  /** M32 L2 动态组合卡片提交回调 */
  onSubmitSchemaCard?: (event: DynamicSchemaCardSubmitEvent) => Promise<void> | void;
  /** M33 用户反馈回路回调 */
  onSubmitFeedback?: (dto: import('@supertoolmarket/ai-agent-core').SubmitAiMessageFeedbackDto) => Promise<void> | void;
  sessionId?: string;
  /** Codex 风格左下角 + 菜单中的扩展插件列表 */
  inputPlusMenuItems?: AiInputPlusMenuItem[];
  /** Codex 风格右下角模型与推理强度选择器配置 */
  modelReasoningConfig?: AiModelReasoningConfig;
}

/**
 * AI 智能助手统一对话交互面板组件
 * 包含：
 * 1. 消息流渲染与智能吸底 (<AiMessageList />)；
 * 2. 弹窗内醒目 Alert 警示条（支持可重试倒计时锁定与不可重试标记）；
 * 3. 快捷推荐指令横向滚动栏；
 * 4. 输入区（Enter 发送、Shift+Enter 换行、语音录入、生成中切换停止按钮）。
 */
export function AgentChatPanel({
  quickPrompts = ['帮我查询当前待办任务', '请假审批流程如何发起？', '统计最近一周工作流数据'],
  error = null,
  isRetryable = true,
  retryCountdown = 0,
  onRetry,
  onStop,
  onSend,
  messages = [],
  isLoading = false,
  inputPlaceholder,
  className = '',
  onLinkClick,
  locale,
  i18n,
  onApproveTool,
  onRejectTool,
  onRefreshToolTicket,
  onNavigateIntervention,
  onCardAction,
  onSubmitMcpElicitation,
  onRefreshMcpOAuth,
  onParseAttachment,
  enableAttachments = true,
  quickPromptItems,
  quickPromptContextLabel,
  mentionCandidates = [],
  slashCommands = [],
  draftStorageKey,
  onOpenArtifact,
  onRegenerateMessage,
  onReissueExpiredTool,
  onSwitchMessageRevision,
  onSubmitFeedback,
  sessionId,
  inputPlusMenuItems,
  modelReasoningConfig,
  onEditResendMessage,
  onForkFromMessage,
  onSubmitSchemaCard,
}: AgentChatPanelProps) {
  const dict = getLocaleDictionary(locale, i18n);
  const isZh = !locale || locale.startsWith('zh');
  const [copiedError, setCopiedError] = useState(false);

  const handleCopyError = () => {
    const text = error?.message
      ? error.code !== undefined && error.code !== null
        ? `${error.message} (${error.code})`
        : error.message
      : '';
    if (!text || typeof navigator === 'undefined' || !navigator.clipboard) return;
    void navigator.clipboard.writeText(text).then(() => {
      setCopiedError(true);
      setTimeout(() => setCopiedError(false), 1800);
    });
  };

  const resolvedQuickPrompts = useMemo<AiQuickPromptItem[]>(() => {
    if (quickPromptItems && quickPromptItems.length > 0) return quickPromptItems;
    return quickPrompts.map((p, idx) => ({
      id: `qp-${idx}`,
      title: p,
      prompt: p,
    }));
  }, [quickPromptItems, quickPrompts]);

  const handleQuickPromptClick = (prompt: string) => {
    onSend(prompt);
  };

  const handleReissueExpiredTool = useCallback(
    (params: {
      messageId: string;
      toolCallId: string;
      toolName: string;
      toolLabel?: string;
      args?: Record<string, unknown>;
    }) => {
      if (onReissueExpiredTool) {
        return onReissueExpiredTool(params);
      }
      const displayName = params.toolLabel || params.toolName;
      const prompt = isZh
        ? `上一次「${displayName}」的确认表单已过期，请基于当前信息重新生成一份新的确认表单。`
        : `The previous confirmation form for "${displayName}" has expired. Please generate a fresh confirmation form using the current details.`;
      onSend(prompt);
    },
    [isZh, onReissueExpiredTool, onSend],
  );

  const liveStatusText = error
    ? error.message || dict.error.genericTitle
    : isLoading
      ? isZh
        ? 'AI 助手正在生成回复'
        : 'AI assistant is generating a response'
      : messages.length > 0
        ? isZh
          ? '回复已更新'
          : 'Response updated'
        : '';

  const emptyStateNode =
    resolvedQuickPrompts.length > 0 ? (
      <div className="w-full max-w-md mx-auto space-y-4">
        <div className="space-y-2 text-center">
          <div className="w-11 h-11 rounded-full bg-primary/10 text-primary flex items-center justify-center mx-auto">
            <Bot className="w-5 h-5" />
          </div>
          <p className="text-sm text-muted-foreground">{dict.messageList.emptyPlaceholder}</p>
        </div>
        <AiQuickPrompts
          items={resolvedQuickPrompts}
          variant="empty"
          disabled={isLoading}
          contextLabel={quickPromptContextLabel}
          locale={locale}
          onSelect={handleQuickPromptClick}
        />
      </div>
    ) : undefined;

  return (
    <div
      data-testid="agent-chat-panel"
      className={`flex flex-col h-full w-full min-w-0 max-w-full bg-background text-foreground overflow-x-hidden overflow-y-hidden ${className}`}
    >
      {/* 屏幕阅读器实时状态播报器 */}
      <div className="sr-only" aria-live="polite" data-testid="chat-live-announcer">
        {liveStatusText}
      </div>

      {/* 消息流区域 */}
      <AiMessageList
        messages={messages}
        isLoading={isLoading}
        emptyState={emptyStateNode}
        onLinkClick={onLinkClick}
        locale={locale}
        i18n={i18n}
        onApproveTool={onApproveTool}
        onRejectTool={onRejectTool}
        onRefreshToolTicket={onRefreshToolTicket}
        onNavigateIntervention={onNavigateIntervention}
        onCardAction={onCardAction}
        onSubmitMcpElicitation={onSubmitMcpElicitation}
        onRefreshMcpOAuth={onRefreshMcpOAuth}
        onOpenArtifact={onOpenArtifact}
        onRegenerateMessage={onRegenerateMessage}
        onReissueExpiredTool={handleReissueExpiredTool}
        onSwitchMessageRevision={onSwitchMessageRevision}
        onSubmitFeedback={onSubmitFeedback}
        sessionId={sessionId}
        onEditResendMessage={onEditResendMessage}
        onForkFromMessage={onForkFromMessage}
        onSubmitSchemaCard={onSubmitSchemaCard}
      />

      {/* Codex-style inline error recovery strip */}
      {Boolean(error) && (
        <div
          role="alert"
          data-testid="chat-error-alert"
          className="mx-4 mb-2 px-3.5 py-2.5 rounded-xl border border-red-200/90 dark:border-red-900/60 bg-red-50/75 dark:bg-red-950/35 text-red-800 dark:text-red-200 text-xs flex items-start justify-between gap-3 animate-in fade-in duration-150"
        >
          <div className="flex items-start gap-2 min-w-0">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-600 dark:text-red-400" />
            <div className="space-y-0.5 min-w-0">
              <p className="font-medium leading-snug break-words">
                {error?.message || dict.error.genericTitle}
              </p>
              {Boolean(error?.code) && (
                <p className="text-[11px] font-mono text-red-700/75 dark:text-red-300/75">
                  {dict.error.errorCodePrefix}: {error?.code}
                </p>
              )}
            </div>
          </div>

          {/* Copy + Retry controls */}
          <div className="shrink-0 flex items-center gap-1.5">
            {Boolean(error?.message) && (
              <button
                type="button"
                onClick={handleCopyError}
                title={isZh ? '复制错误信息' : 'Copy error'}
                aria-label={isZh ? '复制错误信息' : 'Copy error'}
                className="p-1 rounded-md text-red-700/70 dark:text-red-300/70 hover:text-red-900 dark:hover:text-red-100 hover:bg-red-100/70 dark:hover:bg-red-900/40 transition-colors cursor-pointer"
              >
                {copiedError ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
              </button>
            )}
            {isRetryable ? (
              retryCountdown > 0 ? (
                <span
                  data-testid="retry-countdown"
                  className="px-2 py-0.5 rounded-md bg-red-100/70 dark:bg-red-900/40 text-red-700 dark:text-red-300 text-[11px] font-medium"
                >
                  {retryCountdown}{dict.error.retryCountdown}
                </span>
              ) : (
                <button
                  type="button"
                  data-testid="retry-button"
                  onClick={onRetry}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-red-300/80 dark:border-red-800/80 bg-background/90 dark:bg-neutral-900/80 text-red-700 dark:text-red-300 hover:bg-red-100/70 dark:hover:bg-red-900/50 text-xs font-medium transition-colors cursor-pointer"
                >
                  <RefreshCw className="w-3 h-3" />
                  <span>{dict.common.retry}</span>
                </button>
              )
            ) : (
              <span
                data-testid="non-retryable-badge"
                className="px-2 py-0.5 rounded-md border border-red-200/80 dark:border-red-900/60 bg-background/60 dark:bg-neutral-900/50 text-red-700/80 dark:text-red-300/80 text-[11px] font-medium"
              >
                {dict.error.nonRetryable}
              </span>
            )}
          </div>
        </div>
      )}

      {/* 已有对话后展示紧凑横向快捷指令条 */}
      {resolvedQuickPrompts.length > 0 && messages.length > 0 && messages.length <= 2 && (
        <AiQuickPrompts
          items={resolvedQuickPrompts}
          variant="compact"
          disabled={isLoading}
          locale={locale}
          onSelect={handleQuickPromptClick}
        />
      )}

      {/* M24 富交互输入框（@ 实体提及 / / 技能指令 / 本地草稿暂存 / 附件 / 语音） */}
      <AiPromptInput
        onSend={onSend}
        onStop={onStop}
        isLoading={isLoading}
        inputPlaceholder={inputPlaceholder}
        locale={locale}
        i18n={i18n}
        enableAttachments={enableAttachments}
        onParseAttachment={onParseAttachment}
        mentionCandidates={mentionCandidates}
        slashCommands={slashCommands}
        draftStorageKey={draftStorageKey}
        inputPlusMenuItems={inputPlusMenuItems}
        modelReasoningConfig={modelReasoningConfig}
      />
    </div>
  );
}
