import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  spaNavigate,
  useAuthStore,
  useExtensionAiToolCardRenderers,
  useLocalName,
} from '@supertoolmarket/admin-ui';
import {
  AI_PERMISSIONS,
  type AiMemorySettings,
  type AiMentionCandidate,
  type AiSlashCommandCandidate,
  type AiUserMemoryItem,
  type ResolvedSkillView,
} from '@supertoolmarket/ai-agent-core';
import {
  AiAssistantWorkspace,
  ToolCardRendererProvider,
  type ToolCardBodyRenderer,
} from '@supertoolmarket/ai-agent-ui';
import { admin2SilentAiAdminApi } from '../context/Admin2AiHostAdapter.js';
import { useAiAssistant, useOptionalAiAssistant } from '../context/AiAssistantProvider.js';
import { AiAssistantChat } from './AiAssistantChat.js';

export function AiAssistantHostPanel() {
  const ctx = useOptionalAiAssistant();
  if (!ctx) {
    return null;
  }
  return <AiAssistantHostPanelInner />;
}

function AiAssistantHostPanelInner() {
  const {
    isOpen,
    setIsOpen,
    effectiveMode,
    setMode,
    sidebarWidth,
    setSidebarWidth,
    locale,
    sessions,
    currentSessionId,
    setCurrentSessionId,
    isSessionSidebarOpen,
    setIsSessionSidebarOpen,
    enableDeepThinking,
    setEnableDeepThinking,
    reasoningEffort,
    setReasoningEffort,
    supportedReasoningEfforts,
    defaultReasoningEffort,
    availableModels,
    selectedModelId,
    setSelectedModelId,
    enableKnowledgeBase,
    setEnableKnowledgeBase,
    skillOverrides,
    setSkillOverrides,
    sanitizedViewport,
    messages,
    isLoading,
    chatError,
    isRetryable,
    retryCountdown,
    cancelStage,
    confirmedOperations,
    reconcileRequired,
    handleSendMessage,
    handleRegenerateMessage,
    handleSwitchMessageRevision,
    handleEditResendMessage,
    handleForkFromMessage,
    handleReload,
    stop,
    handleCreateSession,
    handleRenameSession,
    handleTogglePinSession,
    handleArchiveSession,
    handleDeleteSession,
    handleClearSessions,
    handleCardAction,
    handleSubmitMcpElicitation,
    handleRefreshMcpOAuth,
    approveHitlTool,
    rejectHitlTool,
    refreshHitlTicket,
  } = useAiAssistant();

  const account = useAuthStore((s) => s.account);
  const member = useAuthStore((s) => s.member);
  const getLocalName = useLocalName();
  const permissions = useAuthStore((s) => s.permissions);
  const roles = useAuthStore((s) => s.roles);
  const isPlatformOperator = useAuthStore((s) => s.isPlatformOperator);
  const currentTenant = useAuthStore((s) => s.currentTenant);
  const isSwitchingTenant = useAuthStore((s) => s.isSwitchingTenant);

  const accountId = account?.id;
  const currentTenantId = currentTenant?.id;
  const isSuperAdmin =
    Boolean(isPlatformOperator) ||
    (Array.isArray(roles) && roles.some((r: any) => Boolean(r?.isSuperAdmin))) ||
    permissions.includes('*');
  const canManageSkills = isSuperAdmin || permissions.includes(AI_PERMISSIONS.SKILL_MANAGE);
  const showDevTools =
    Boolean(isPlatformOperator) ||
    (typeof import.meta !== 'undefined' && Boolean((import.meta as any).env?.DEV));

  const [memoryStatusFilter, setMemoryStatusFilter] = useState<'active' | 'archived'>('active');
  const [memoryItems, setMemoryItems] = useState<AiUserMemoryItem[]>([]);
  const [memorySettings, setMemorySettings] = useState<AiMemorySettings | null>(null);
  const [memoryLoading, setMemoryLoading] = useState(false);
  const [memoryError, setMemoryError] = useState<string | null>(null);
  const [skillViews, setSkillViews] = useState<ResolvedSkillView[]>([]);
  const [skillLoading, setSkillLoading] = useState(false);
  const [skillError, setSkillError] = useState<string | null>(null);

  useEffect(() => {
    setMemoryItems([]);
    setMemorySettings(null);
    setMemoryError(null);
    setSkillViews([]);
    setSkillError(null);
    setSkillOverrides({});
  }, [accountId, currentTenantId, setSkillOverrides]);

  const loadSkills = useCallback(async () => {
    if (!accountId || !currentTenantId || isSwitchingTenant) return;
    setSkillLoading(true);
    setSkillError(null);
    try {
      const res = await admin2SilentAiAdminApi.listAiSkills(currentSessionId || undefined);
      setSkillViews(res?.skills || []);
      setSkillOverrides(res?.sessionOverrides || {});
    } catch (err: any) {
      setSkillError(err?.message || '加载技能配置失败');
    } finally {
      setSkillLoading(false);
    }
  }, [accountId, currentTenantId, isSwitchingTenant, currentSessionId, setSkillOverrides]);

  useEffect(() => {
    if (isOpen && accountId && currentTenantId && !isSwitchingTenant) {
      void loadSkills();
    }
  }, [isOpen, accountId, currentTenantId, isSwitchingTenant, currentSessionId, loadSkills]);

  const loadMemories = useCallback(
    async (statusOverride?: 'active' | 'archived') => {
      setMemoryLoading(true);
      setMemoryError(null);
      try {
        const overview = await admin2SilentAiAdminApi.listAiMemories({
          status: statusOverride ?? memoryStatusFilter,
        });
        setMemoryItems(overview?.items || []);
        setMemorySettings(overview?.settings || null);
      } catch (err: any) {
        setMemoryError(err?.message || '加载长期记忆失败');
      } finally {
        setMemoryLoading(false);
      }
    },
    [memoryStatusFilter],
  );

  const mentionCandidates = useMemo<AiMentionCandidate[]>(() => {
    const list: AiMentionCandidate[] = [];
    const bc = sanitizedViewport?.businessContext;
    if (bc?.entityId || bc?.entityType) {
      const label = bc.title || `${bc.entityType || '单据'} #${bc.entityId || ''}`;
      list.push({
        id: `ctx-${bc.entityType || 'entity'}-${bc.entityId || 'current'}`,
        label,
        category: 'entity',
        description: `当前视口挂载实体 (${bc.entityType || 'entity'})`,
        insertText: `@${label}`,
      });
    }
    if (sanitizedViewport?.pathname) {
      list.push({
        id: 'ctx-current-page',
        label: sanitizedViewport.title || sanitizedViewport.pathname,
        category: 'document',
        description: `当前页面路径 ${sanitizedViewport.pathname}`,
        insertText: `@${sanitizedViewport.title || sanitizedViewport.pathname}`,
      });
    }
    return list;
  }, [sanitizedViewport]);

  const slashCommands = useMemo<AiSlashCommandCandidate[]>(() => {
    const base: AiSlashCommandCandidate[] = [
      {
        id: 'cmd-todo',
        command: '/todo',
        label: '查询我的待办',
        description: '快速查询并汇总当前名下待审批任务',
        insertText: '帮我查询我的待办审批任务，并标出超时风险项',
        badge: '内置',
      },
      {
        id: 'cmd-export',
        command: '/export',
        label: '导出 CSV 报表',
        description: '将查询结果整理为可下载的 CSV 成果物',
        insertText: '请将结果整理为带 title="report.csv" 的 CSV 成果物代码块',
        badge: '成果物',
      },
    ];
    for (const s of skillViews) {
      if (!s.effectiveEnabled) continue;
      base.push({
        id: `skill-${s.id}`,
        command: `/${s.id}`,
        label: s.name || s.id,
        description: s.description || '已启用技能包',
        insertText: `请使用技能【${s.name || s.id}】协助处理：`,
        badge: '技能',
      });
    }
    return base;
  }, [skillViews]);

  const extensionToolCardRenderers = useExtensionAiToolCardRenderers();
  const toolCardRenderers = useMemo(() => {
    const map: Record<string, ToolCardBodyRenderer> = {};
    for (const entry of extensionToolCardRenderers) {
      if (entry?.toolName && entry?.component && !map[entry.toolName]) {
        map[entry.toolName] = entry.component as ToolCardBodyRenderer;
      }
    }
    return map;
  }, [extensionToolCardRenderers]);

  const draftStorageKey = `ai-agent:draft:${currentTenantId || 'default'}:${currentSessionId || 'new'}`;

  return (
    <AiAssistantWorkspace
      open={isOpen}
      onOpenChange={setIsOpen}
      mode={effectiveMode}
      onModeChange={setMode}
      sidebarWidth={sidebarWidth}
      onSidebarWidthChange={setSidebarWidth}
      locale={locale}
      sessions={sessions}
      currentSessionId={currentSessionId}
      onSelectSession={(id) => setCurrentSessionId(id)}
      onCreateSession={handleCreateSession}
      onRenameSession={handleRenameSession}
      onTogglePinSession={handleTogglePinSession}
      onArchiveSession={handleArchiveSession}
      onDeleteSession={handleDeleteSession}
      onClearSessions={handleClearSessions}
      isSessionSidebarOpen={isSessionSidebarOpen}
      onSessionSidebarOpenChange={setIsSessionSidebarOpen}
      viewport={sanitizedViewport}
      messages={messages}
      enableKnowledgeBase={enableKnowledgeBase}
      onToggleKnowledgeBase={() => setEnableKnowledgeBase((v) => !v)}
      skills={skillViews}
      skillLoading={skillLoading}
      skillError={skillError}
      onClearSkillError={() => setSkillError(null)}
      onRefreshSkills={loadSkills}
      onToggleSkill={async (skillId, enabled) => {
        setSkillError(null);
        try {
          if (currentSessionId) {
            const res = await admin2SilentAiAdminApi.updateSessionSkillOverrides(currentSessionId, {
              [skillId]: enabled,
            });
            setSkillViews(res.skills || []);
            setSkillOverrides(res.sessionOverrides || {});
          } else {
            const nextOverrides = { ...skillOverrides, [skillId]: enabled };
            setSkillOverrides(nextOverrides);
            setSkillViews((prev) =>
              prev.map((s) =>
                s.id === skillId
                  ? { ...s, effectiveEnabled: enabled, source: 'session_override' }
                  : s,
              ),
            );
          }
        } catch (err: any) {
          setSkillError(err?.message || '切换技能开关失败');
        }
      }}
      memories={memoryItems}
      memorySettings={memorySettings}
      memoryLoading={memoryLoading}
      memoryError={memoryError}
      onClearMemoryError={() => setMemoryError(null)}
      memoryStatusFilter={memoryStatusFilter}
      onMemoryStatusFilterChange={setMemoryStatusFilter}
      onRefreshMemories={(statusOverride) =>
        loadMemories(statusOverride === 'archived' || statusOverride === 'active' ? statusOverride : undefined)
      }
      onCreateMemory={admin2SilentAiAdminApi.createAiMemory}
      onUpdateMemory={admin2SilentAiAdminApi.updateAiMemory}
      onDeleteMemory={admin2SilentAiAdminApi.deleteAiMemory}
      onRestoreMemory={admin2SilentAiAdminApi.restoreAiMemory}
      onClearMemories={admin2SilentAiAdminApi.clearAiMemories}
      onUpdateMemorySettings={async (patch) => {
        const next = await admin2SilentAiAdminApi.updateAiMemorySettings(patch);
        setMemorySettings(next);
        return next;
      }}
      onLoadShares={async (sessionId) => {
        const res = await admin2SilentAiAdminApi.listAiSessionShares(sessionId);
        return res?.items || [];
      }}
      onCreateShareLink={(sessionId, opts) =>
        admin2SilentAiAdminApi.createAiSessionShare(sessionId, opts)
      }
      onRevokeShareLink={async (shareId) => {
        await admin2SilentAiAdminApi.revokeAiSessionShare(shareId);
      }}
      tenantName={getLocalName(currentTenant as any) || currentTenant?.name || currentTenantId}
      operatorName={getLocalName(member as any) || account?.displayName || accountId}
      canManageSkills={canManageSkills}
      showDevTools={showDevTools}
      onManageExtensions={() => spaNavigate('/ai-agent/skills')}
      pinnedStorageKey="admin2_ai_pinned_tools"
      renderChat={({ inputPlusMenuItems, onOpenArtifact }) => (
        <ToolCardRendererProvider renderers={toolCardRenderers}>
          <AiAssistantChat
            key={currentSessionId}
            isOpen={isOpen}
            messages={messages}
            isLoading={isLoading}
            onSend={handleSendMessage}
            onStop={stop}
            onRetry={handleReload}
            error={chatError}
            isRetryable={isRetryable}
            retryCountdown={retryCountdown}
            cancelStage={cancelStage}
            confirmedOperations={confirmedOperations}
            reconcileRequired={reconcileRequired}
            mode={effectiveMode}
            onModeChange={setMode}
            locale={locale}
            onApproveTool={(params) => approveHitlTool(params)}
            onRejectTool={(params) => rejectHitlTool(params)}
            onRefreshToolTicket={(params) => refreshHitlTicket(params)}
            onCardAction={handleCardAction}
            onSubmitMcpElicitation={handleSubmitMcpElicitation}
            onRefreshMcpOAuth={handleRefreshMcpOAuth}
            viewport={sanitizedViewport}
            mentionCandidates={mentionCandidates}
            slashCommands={slashCommands}
            draftStorageKey={draftStorageKey}
            onOpenArtifact={onOpenArtifact}
            onRegenerateMessage={(params) => {
              void handleRegenerateMessage(params);
            }}
            onSwitchMessageRevision={handleSwitchMessageRevision}
            onEditResendMessage={(messageId, newContent) => {
              void handleEditResendMessage(messageId, newContent);
            }}
            onForkFromMessage={(messageId) => {
              void handleForkFromMessage(messageId);
            }}
            sessionId={currentSessionId || undefined}
            onSubmitFeedback={async (dto: any) => {
              await admin2SilentAiAdminApi.submitAiMessageFeedback(dto);
            }}
            inputPlusMenuItems={inputPlusMenuItems}
            modelReasoningConfig={{
              models: availableModels,
              selectedModelId,
              onSelectModel: setSelectedModelId,
              reasoningEffort,
              supportedReasoningEfforts,
              defaultReasoningEffort,
              onChangeReasoningEffort: setReasoningEffort,
            }}
            onSubmitSchemaCard={async (event) => {
              const summary = JSON.stringify(event.values);
              await handleSendMessage(
                `已提交动态表单 [${event.actionName}]（卡片 ${event.cardId}）：${summary}`,
              );
            }}
          />
        </ToolCardRendererProvider>
      )}
    />
  );
}
