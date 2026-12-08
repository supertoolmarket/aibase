import React, { useMemo } from 'react';
import {
  AgentChatPanel,
  TaskStatusAlert,
  resolveContextualQuickPrompts,
  type AiChatMessage,
  type AiInputPlusMenuItem,
  type AiModelReasoningConfig,
} from '@supertoolmarket/ai-agent-ui';
import { spaNavigate } from '@supertoolmarket/admin-ui';
import type {
  AgentDisplayMode,
  AiArtifactItem,
  AiErrorPayload,
  AiMentionCandidate,
  AiSlashCommandCandidate,
  CancelStage,
  ChatAttachmentPayload,
  ConfirmedWriteOperation,
  HitlTicketRefreshResponse,
  ApprovalActionCardPayload,
  ApplyBusinessPatchResult,
  McpElicitationResponse,
  ViewportContextPayload,
} from '@supertoolmarket/ai-agent-core';
import { useAiI18n } from '@supertoolmarket/ai-agent-react';
import { admin2AiAdminApi } from '../context/Admin2AiHostAdapter.js';

export interface AiAssistantChatProps {
  isOpen?: boolean;
  messages: AiChatMessage[];
  isLoading: boolean;
  onSend: (message: string, attachments?: ChatAttachmentPayload[]) => void;
  onStop?: () => void;
  onRetry?: () => void;
  error?: AiErrorPayload | null;
  isRetryable?: boolean;
  retryCountdown?: number;
  cancelStage?: CancelStage;
  confirmedOperations?: ConfirmedWriteOperation[];
  reconcileRequired?: boolean;
  mode?: AgentDisplayMode;
  onModeChange?: (mode: AgentDisplayMode) => void;
  locale?: string;
  className?: string;
  onApproveTool?: (params: {
    toolCallId: string;
    actionTicket?: string;
    modifiedArgs?: Record<string, unknown>;
  }) => void | Promise<unknown>;
  onRejectTool?: (params: {
    toolCallId: string;
    reason?: string;
  }) => void | Promise<unknown>;
  onRefreshToolTicket?: (params: {
    toolCallId: string;
    modifiedArgs?: Record<string, unknown>;
  }) => Promise<HitlTicketRefreshResponse | void>;
  onCardAction?: (action: {
    cardId: string;
    cardType: string;
    action: 'approve' | 'reject' | 'apply_filter' | 'adopt_comment' | 'refresh';
    payload: ApprovalActionCardPayload;
    comment?: string;
    baseVersion?: number;
  }) => Promise<ApplyBusinessPatchResult | void> | ApplyBusinessPatchResult | void;
  onSubmitMcpElicitation?: (
    elicitationId: string,
    response: McpElicitationResponse,
  ) => Promise<unknown> | void;
  onRefreshMcpOAuth?: (
    serverKey: string,
    token: string,
    pendingRequestId?: string,
  ) => Promise<unknown> | void;
  viewport?: ViewportContextPayload;
  mentionCandidates?: AiMentionCandidate[];
  slashCommands?: AiSlashCommandCandidate[];
  draftStorageKey?: string;
  onOpenArtifact?: (artifact: AiArtifactItem) => void;
  onRegenerateMessage?: (params: { messageId: string; disableWriteTools: boolean }) => void;
  onSwitchMessageRevision?: (messageId: string, nextIndex: number) => void;
  onEditResendMessage?: (messageId: string, newContent: string) => void;
  onForkFromMessage?: (messageId: string) => void;
  onSubmitSchemaCard?: (event: any) => Promise<void> | void;
  sessionId?: string;
  onSubmitFeedback?: (dto: any) => Promise<void> | void;
  inputPlusMenuItems?: AiInputPlusMenuItem[];
  modelReasoningConfig?: AiModelReasoningConfig;
}

const PROMPTS_BY_LOCALE: Record<string, string[]> = {
  'zh-CN': [
    '查询我的待办审批任务',
    '汇总当前待办分布与待处理项',
    '打开我的待办中心页面',
    '帮我查看某个待办任务详情',
  ],
  'en-US': [
    'Query my pending approval tasks',
    'Summarize my current todo distribution',
    'Open the pending approvals page',
    'Inspect details of a pending task',
  ],
  'ja-JP': [
    '保留中の承認タスクを照会する',
    '現在の未処理タスク分布を集計する',
    '承認待ちセンターを開く',
    '承認タスクの詳細を確認する',
  ],
};

export function AiAssistantChat({
  messages,
  isLoading,
  onSend,
  onStop,
  onRetry,
  error,
  isRetryable,
  retryCountdown,
  cancelStage,
  confirmedOperations,
  reconcileRequired,
  mode,
  onModeChange,
  locale: propLocale,
  className = '',
  onApproveTool,
  onRejectTool,
  onRefreshToolTicket,
  onCardAction,
  onSubmitMcpElicitation,
  onRefreshMcpOAuth,
  viewport,
  mentionCandidates = [],
  slashCommands = [],
  draftStorageKey,
  onOpenArtifact,
  onRegenerateMessage,
  onSwitchMessageRevision,
  onEditResendMessage,
  onForkFromMessage,
  onSubmitSchemaCard,
  sessionId,
  onSubmitFeedback,
  inputPlusMenuItems,
  modelReasoningConfig,
}: AiAssistantChatProps) {
  const { locale: contextLocale } = useAiI18n();
  const activeLocale = propLocale || contextLocale || 'zh-CN';
  const prompts = PROMPTS_BY_LOCALE[activeLocale] || PROMPTS_BY_LOCALE['zh-CN'];
  const quickPromptItems = useMemo(
    () =>
      resolveContextualQuickPrompts({
        pathname: viewport?.pathname,
        businessContext: viewport?.businessContext,
        locale: activeLocale,
      }),
    [viewport?.pathname, viewport?.businessContext, activeLocale],
  );
  const quickPromptContextLabel = viewport?.title || viewport?.pathname;

  return (
    <div className={`flex flex-1 min-h-0 flex-col ${className}`}>
      {(cancelStage || reconcileRequired) && (
        <div className="px-4 pt-2">
          <TaskStatusAlert
            cancelStage={cancelStage}
            confirmedOperations={confirmedOperations}
            reconcileRequired={reconcileRequired}
          />
        </div>
      )}
      <AgentChatPanel
        messages={messages}
        isLoading={isLoading}
        onSend={onSend}
        onStop={onStop}
        onRetry={onRetry}
        error={error}
        isRetryable={isRetryable}
        retryCountdown={retryCountdown}
        mode={mode}
        onModeChange={onModeChange}
        quickPrompts={prompts}
        quickPromptItems={quickPromptItems}
        quickPromptContextLabel={quickPromptContextLabel}
        mentionCandidates={mentionCandidates}
        slashCommands={slashCommands}
        draftStorageKey={draftStorageKey}
        onOpenArtifact={onOpenArtifact}
        onRegenerateMessage={onRegenerateMessage}
        onSwitchMessageRevision={onSwitchMessageRevision}
        onEditResendMessage={onEditResendMessage}
        onForkFromMessage={onForkFromMessage}
        onSubmitSchemaCard={onSubmitSchemaCard}
        sessionId={sessionId}
        onSubmitFeedback={onSubmitFeedback}
        inputPlusMenuItems={inputPlusMenuItems}
        modelReasoningConfig={modelReasoningConfig}
        locale={activeLocale}
        onApproveTool={onApproveTool}
        onRejectTool={onRejectTool}
        onRefreshToolTicket={onRefreshToolTicket}
        onCardAction={onCardAction}
        onSubmitMcpElicitation={onSubmitMcpElicitation}
        onRefreshMcpOAuth={onRefreshMcpOAuth}
        onNavigateIntervention={(url) => spaNavigate(url)}
        onParseAttachment={admin2AiAdminApi.parseAiAttachment}
        className="flex-1 min-h-0"
      />
    </div>
  );
}
