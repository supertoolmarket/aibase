import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  ArchiveRestore,
  BookOpen,
  Brain,
  Bug,
  FileOutput,
  Pin,
  PinOff,
  Puzzle,
  Settings,
  Share2,
  X,
  Zap,
} from 'lucide-react';
import type {
  AgentDisplayMode,
  AiArtifactItem,
  AiMemoryCategory,
  AiMemorySettings,
  AiMemoryStatus,
  AiSessionShareRecord,
  AiSessionSummary,
  AiUserMemoryItem,
  CreateSessionShareDto,
  ResolvedSkillView,
  UpdateAiMemorySettingsInput,
  UpdateAiUserMemoryInput,
  ViewportContextPayload,
} from '@supertoolmarket/ai-agent-core';
import { AgentDrawer } from './AgentDrawer';
import { AiArtifactsPanel } from './AiArtifactsPanel';
import { AiMemoryDrawer } from './AiMemoryDrawer';
import type { AiChatMessage } from './AiMessageList';
import type { AiInputPlusMenuItem } from './AiPromptInput';
import { AiSessionShareModal } from './AiSessionShareModal';
import { SkillSwitchModal } from './SkillSwitchModal';
import { ViewportContextBadge } from './ViewportContextBadge';
import { AiDevToolsDrawer } from '../devtools/AiDevToolsDrawer';
import { extractArtifactsFromMessages } from '../utils/artifacts';

export interface AiAssistantWorkspaceRenderChatContext {
  inputPlusMenuItems: AiInputPlusMenuItem[];
  onOpenArtifact: (artifact: AiArtifactItem) => void;
}

export interface AiAssistantWorkspaceProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  mode: AgentDisplayMode;
  onModeChange: (mode: AgentDisplayMode) => void;
  sidebarWidth?: number;
  onSidebarWidthChange?: (width: number) => void;
  locale?: string;
  sessions: AiSessionSummary[];
  currentSessionId: string;
  onSelectSession: (sessionId: string) => void;
  onCreateSession: () => void | Promise<void>;
  onRenameSession?: (sessionId: string, title: string) => void | Promise<void>;
  onTogglePinSession?: (sessionId: string, isPinned: boolean) => void | Promise<void>;
  onArchiveSession?: (sessionId: string, isArchived: boolean) => void | Promise<void>;
  onDeleteSession?: (sessionId: string) => void | Promise<void>;
  onClearSessions?: () => void | Promise<void>;
  isSessionSidebarOpen?: boolean;
  onSessionSidebarOpenChange?: (open: boolean) => void;
  viewport?: ViewportContextPayload;
  messages: AiChatMessage[];
  enableKnowledgeBase: boolean;
  onToggleKnowledgeBase: () => void;
  skills: ResolvedSkillView[];
  skillLoading?: boolean;
  skillError?: string | null;
  onClearSkillError?: () => void;
  onRefreshSkills?: () => void | Promise<void>;
  onToggleSkill?: (skillId: string, enabled: boolean) => Promise<void>;
  memories?: AiUserMemoryItem[];
  memorySettings?: AiMemorySettings | null;
  memoryLoading?: boolean;
  memoryError?: string | null;
  onClearMemoryError?: () => void;
  memoryStatusFilter?: 'active' | 'archived';
  onMemoryStatusFilterChange?: (status: 'active' | 'archived') => void;
  onRefreshMemories?: (statusOverride?: AiMemoryStatus | 'active' | 'archived') => void | Promise<void>;
  onCreateMemory?: (input: {
    category?: AiMemoryCategory;
    factKey?: string;
    content: string;
    isPinned?: boolean;
  }) => Promise<unknown>;
  onUpdateMemory?: (id: string, patch: UpdateAiUserMemoryInput) => Promise<unknown>;
  onDeleteMemory?: (id: string) => Promise<unknown>;
  onRestoreMemory?: (id: string) => Promise<unknown>;
  onClearMemories?: () => Promise<unknown>;
  onUpdateMemorySettings?: (patch: UpdateAiMemorySettingsInput) => Promise<AiMemorySettings>;
  existingShares?: AiSessionShareRecord[];
  onLoadShares?: (sessionId: string) => Promise<AiSessionShareRecord[]>;
  onCreateShareLink?: (
    sessionId: string,
    opts: CreateSessionShareDto,
  ) => Promise<AiSessionShareRecord>;
  onRevokeShareLink?: (shareId: string) => Promise<void>;
  tenantName?: string;
  operatorName?: string;
  canManageSkills?: boolean;
  showDevTools?: boolean;
  onManageExtensions?: () => void;
  pinnedStorageKey?: string;
  renderChat: (ctx: AiAssistantWorkspaceRenderChatContext) => React.ReactNode;
}

/**
 * 通用 AI 智能助手工作台容器（含 Chrome 拼图扩展栏、5 大附属抽屉/弹窗与权限门禁）
 */
export function AiAssistantWorkspace({
  open,
  onOpenChange,
  mode,
  onModeChange,
  sidebarWidth,
  onSidebarWidthChange,
  locale = 'zh-CN',
  sessions = [],
  currentSessionId,
  onSelectSession,
  onCreateSession,
  onRenameSession,
  onTogglePinSession,
  onArchiveSession,
  onDeleteSession,
  onClearSessions,
  isSessionSidebarOpen,
  onSessionSidebarOpenChange,
  viewport,
  messages,
  enableKnowledgeBase,
  onToggleKnowledgeBase,
  skills = [],
  skillLoading = false,
  skillError = null,
  onClearSkillError,
  onRefreshSkills,
  onToggleSkill,
  memories = [],
  memorySettings = null,
  memoryLoading = false,
  memoryError = null,
  onClearMemoryError,
  memoryStatusFilter = 'active',
  onMemoryStatusFilterChange,
  onRefreshMemories,
  onCreateMemory,
  onUpdateMemory,
  onDeleteMemory,
  onRestoreMemory,
  onClearMemories,
  onUpdateMemorySettings,
  existingShares: controlledShares,
  onLoadShares,
  onCreateShareLink,
  onRevokeShareLink,
  tenantName,
  operatorName,
  canManageSkills = false,
  showDevTools = false,
  onManageExtensions,
  pinnedStorageKey = 'gocats_ai_pinned_tools',
  renderChat,
}: AiAssistantWorkspaceProps) {
  const [devToolsOpen, setDevToolsOpen] = useState(false);
  const [artifactsOpen, setArtifactsOpen] = useState(false);
  const [shareModalOpen, setShareModalOpen] = useState(false);
  const [internalShares, setInternalShares] = useState<AiSessionShareRecord[]>([]);
  const [activeArtifactId, setActiveArtifactId] = useState<string | null>(null);
  const [memoryDrawerOpen, setMemoryDrawerOpen] = useState(false);
  const [skillModalOpen, setSkillModalOpen] = useState(false);
  const [extensionsMenuOpen, setExtensionsMenuOpen] = useState(false);
  const extensionsMenuRef = useRef<HTMLDivElement>(null);
  const [pinnedToolIds, setPinnedToolIds] = useState<string[]>(() => {
    try {
      const raw = window.localStorage.getItem(pinnedStorageKey);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) return parsed.filter((x) => typeof x === 'string');
      }
    } catch {
      // ignore storage read error
    }
    return ['skills', 'kb'];
  });

  const existingShares = controlledShares ?? internalShares;

  const togglePinTool = useCallback(
    (id: string) => {
      setPinnedToolIds((prev) => {
        const next = prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id];
        window.localStorage.setItem(pinnedStorageKey, JSON.stringify(next));
        return next;
      });
    },
    [pinnedStorageKey],
  );

  useEffect(() => {
    if (!extensionsMenuOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (extensionsMenuRef.current && !extensionsMenuRef.current.contains(e.target as Node)) {
        setExtensionsMenuOpen(false);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setExtensionsMenuOpen(false);
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleEsc);
    };
  }, [extensionsMenuOpen]);

  useEffect(() => {
    if (skillModalOpen) {
      void onRefreshSkills?.();
    }
  }, [skillModalOpen, onRefreshSkills]);

  useEffect(() => {
    if (memoryDrawerOpen) {
      void onRefreshMemories?.();
    }
  }, [memoryDrawerOpen, onRefreshMemories]);

  useEffect(() => {
    if (shareModalOpen && currentSessionId && onLoadShares) {
      void onLoadShares(currentSessionId)
        .then((items) => setInternalShares(items))
        .catch(() => setInternalShares([]));
    }
  }, [shareModalOpen, currentSessionId, onLoadShares]);

  const isZh = !locale || locale.startsWith('zh');
  const currentSession = useMemo(
    () => sessions.find((s) => s.id === currentSessionId),
    [sessions, currentSessionId],
  );
  const isCurrentSessionArchived = Boolean(
    currentSession && (currentSession.status === 'archived' || currentSession.isArchived),
  );

  const sessionArtifacts = useMemo(() => extractArtifactsFromMessages(messages), [messages]);
  const enabledSkillCount = useMemo(
    () => skills.filter((s) => s.effectiveEnabled).length,
    [skills],
  );

  const extensions = useMemo(
    () => [
      {
        id: 'skills',
        testId: 'open-skill-modal-btn',
        label: '技能',
        description: '管理当前会话动态装载的 Agent 技能包',
        icon: <Zap className="w-3.5 h-3.5" />,
        badge: skills.length > 0 ? String(enabledSkillCount) : undefined,
        active: enabledSkillCount > 0,
        onClick: () => setSkillModalOpen(true),
      },
      {
        id: 'kb',
        testId: 'toggle-kb-btn',
        label: '知识库',
        description: enableKnowledgeBase ? '已开启企业知识库 RAG 检索' : '点击开启企业知识库检索',
        icon: <BookOpen className="w-3.5 h-3.5" />,
        active: enableKnowledgeBase,
        onClick: onToggleKnowledgeBase,
      },
      {
        id: 'memory',
        testId: 'open-memory-drawer-btn',
        label: '记忆',
        description: '查看与管理跨会话长期记忆',
        icon: <Brain className="w-3.5 h-3.5" />,
        active: memoryDrawerOpen,
        onClick: () => setMemoryDrawerOpen(true),
      },
      {
        id: 'artifacts',
        testId: 'open-artifacts-btn',
        label: '成果物',
        description: '查看当前会话生成的任务成果物',
        icon: <FileOutput className="w-3.5 h-3.5" />,
        badge: sessionArtifacts.length > 0 ? String(sessionArtifacts.length) : undefined,
        active: artifactsOpen,
        onClick: () => setArtifactsOpen(true),
      },
      {
        id: 'share',
        testId: 'open-share-modal-btn',
        label: '导出/共享',
        description: '导出会话或生成团队只读分享链接',
        icon: <Share2 className="w-3.5 h-3.5" />,
        active: shareModalOpen,
        onClick: () => setShareModalOpen(true),
      },
      ...(showDevTools
        ? [
            {
              id: 'devtools',
              testId: 'open-devtools-btn',
              label: '探针',
              description: '开发者就地调试探针 (Prompt / Trace / Token)',
              icon: <Bug className="w-3.5 h-3.5" />,
              active: devToolsOpen,
              onClick: () => setDevToolsOpen(true),
            },
          ]
        : []),
    ],
    [
      skills.length,
      enabledSkillCount,
      enableKnowledgeBase,
      onToggleKnowledgeBase,
      memoryDrawerOpen,
      sessionArtifacts.length,
      artifactsOpen,
      shareModalOpen,
      showDevTools,
      devToolsOpen,
    ],
  );

  const pinnedExtensions = useMemo(
    () => extensions.filter((ext) => pinnedToolIds.includes(ext.id)),
    [extensions, pinnedToolIds],
  );

  const inputPlusMenuItems = useMemo<AiInputPlusMenuItem[]>(
    () => [
      {
        id: 'skills',
        label: '技能包',
        description: '动态启用或配置当前会话技能',
        icon: <Zap className="w-4 h-4 text-amber-500" />,
        badge: skills.length > 0 ? String(enabledSkillCount) : undefined,
        onClick: () => setSkillModalOpen(true),
      },
      {
        id: 'kb',
        label: '企业知识库',
        description: '检索企业内部文档与 RAG 知识库',
        icon: <BookOpen className="w-4 h-4 text-emerald-500" />,
        active: enableKnowledgeBase,
        onClick: onToggleKnowledgeBase,
      },
      {
        id: 'memory',
        label: '长期记忆',
        description: '管理跨会话沉淀的用户偏好与记忆',
        icon: <Brain className="w-4 h-4 text-primary" />,
        onClick: () => setMemoryDrawerOpen(true),
      },
      {
        id: 'artifacts',
        label: '任务成果物',
        description: '浏览当前会话产出的文档与图表',
        icon: <FileOutput className="w-4 h-4 text-primary" />,
        badge: sessionArtifacts.length > 0 ? String(sessionArtifacts.length) : undefined,
        onClick: () => setArtifactsOpen(true),
      },
    ],
    [
      skills.length,
      enabledSkillCount,
      enableKnowledgeBase,
      onToggleKnowledgeBase,
      sessionArtifacts.length,
    ],
  );

  return (
    <AgentDrawer
      open={open}
      onOpenChange={onOpenChange}
      mode={mode}
      onModeChange={onModeChange}
      sidebarPosition="inline"
      sidebarWidth={sidebarWidth}
      onSidebarWidthChange={onSidebarWidthChange}
      locale={locale}
      showSessionSidebar={true}
      sessions={sessions}
      currentSessionId={currentSessionId}
      onSelectSession={onSelectSession}
      onCreateSession={onCreateSession}
      onRenameSession={onRenameSession}
      onTogglePinSession={onTogglePinSession}
      onArchiveSession={onArchiveSession}
      onDeleteSession={onDeleteSession}
      onClearSessions={onClearSessions}
      isSessionSidebarOpen={isSessionSidebarOpen}
      onSessionSidebarOpenChange={onSessionSidebarOpenChange}
      contentClassName="relative flex-1 flex flex-col min-h-0 overflow-hidden"
    >
      <div className="px-4 py-1.5 border-b border-border/40 bg-transparent flex items-center justify-between gap-2 min-w-0">
        {viewport ? <ViewportContextBadge viewport={viewport} locale={locale} /> : <span />}

        <div className="flex items-center gap-1 shrink-0" ref={extensionsMenuRef}>
          {pinnedExtensions.map((ext) => (
            <button
              key={ext.id}
              type="button"
              data-testid={ext.testId}
              onClick={ext.onClick}
              title={`${ext.label} · ${ext.description}`}
              aria-label={ext.label}
              className={`relative w-7 h-7 rounded-full flex items-center justify-center transition-colors cursor-pointer ${
                ext.active
                  ? 'bg-muted/80 text-foreground hover:bg-muted dark:bg-neutral-800 dark:text-neutral-100'
                  : 'text-muted-foreground hover:text-foreground hover:bg-muted/60 dark:hover:bg-neutral-800/70'
              }`}
            >
              {ext.icon}
              {ext.badge && (
                <span className="absolute -top-0.5 -right-0.5 min-w-[14px] h-[14px] px-0.5 rounded-full bg-primary text-primary-foreground text-[9px] font-semibold flex items-center justify-center leading-none">
                  {ext.badge}
                </span>
              )}
            </button>
          ))}

          {pinnedExtensions.length > 0 && (
            <div className="w-px h-4 bg-border/60 mx-0.5" aria-hidden="true" />
          )}

          <div className="relative">
            <button
              type="button"
              data-testid="extensions-menu-btn"
              onClick={() => setExtensionsMenuOpen((v) => !v)}
              title="扩展工具"
              aria-label="扩展工具"
              className={`w-7 h-7 rounded-full flex items-center justify-center transition-colors cursor-pointer ${
                extensionsMenuOpen
                  ? 'bg-muted text-foreground'
                  : 'text-muted-foreground hover:text-foreground hover:bg-muted/70'
              }`}
            >
              <Puzzle className="w-4 h-4" />
            </button>

            {extensionsMenuOpen && (
              <div
                data-testid="extensions-menu-popover"
                className="absolute right-0 top-full mt-2 w-72 rounded-xl border border-border bg-popover text-popover-foreground shadow-xl z-50 overflow-hidden"
              >
                <div className="flex items-center justify-between px-3.5 py-2.5 border-b border-border/60">
                  <span className="text-sm font-semibold">扩展工具</span>
                  <button
                    type="button"
                    onClick={() => setExtensionsMenuOpen(false)}
                    aria-label="关闭扩展菜单"
                    className="w-6 h-6 rounded-full flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted transition-colors cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>

                <div className="px-3.5 pt-2 pb-1">
                  <div className="text-[11px] font-medium text-foreground">工具与能力</div>
                  <div className="text-[11px] text-muted-foreground">
                    点击图标可将常用工具固定到顶部栏。
                  </div>
                </div>

                <div className="p-1.5 space-y-0.5 max-h-72 overflow-y-auto">
                  {extensions.map((ext) => {
                    const isPinned = pinnedToolIds.includes(ext.id);
                    return (
                      <div
                        key={ext.id}
                        className="flex items-center gap-1 rounded-lg hover:bg-accent/70 transition-colors pr-1"
                      >
                        <button
                          type="button"
                          onClick={() => {
                            ext.onClick();
                            setExtensionsMenuOpen(false);
                          }}
                          className="flex-1 min-w-0 flex items-center gap-2.5 px-2.5 py-2 text-left cursor-pointer"
                        >
                          <span className="w-5 h-5 flex items-center justify-center shrink-0">
                            {ext.icon}
                          </span>
                          <div className="flex-1 min-w-0">
                            <div className="flex items-center gap-1.5">
                              <span className="text-xs font-medium truncate">{ext.label}</span>
                              {ext.badge && (
                                <span className="text-[10px] px-1.5 py-0 rounded-full bg-muted text-muted-foreground">
                                  {ext.badge}
                                </span>
                              )}
                              {ext.id === 'kb' && ext.active && (
                                <span className="text-[10px] px-1.5 py-0 rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">
                                  已开启
                                </span>
                              )}
                            </div>
                          </div>
                        </button>
                        <button
                          type="button"
                          onClick={() => togglePinTool(ext.id)}
                          title={isPinned ? '从顶部工具栏取消固定' : '固定到顶部工具栏'}
                          aria-label={isPinned ? '取消固定' : '固定'}
                          className={`w-7 h-7 rounded-md flex items-center justify-center transition-colors cursor-pointer shrink-0 ${
                            isPinned
                              ? 'text-primary hover:bg-muted'
                              : 'text-muted-foreground hover:text-foreground hover:bg-muted'
                          }`}
                        >
                          {isPinned ? <Pin className="w-3.5 h-3.5" /> : <PinOff className="w-3.5 h-3.5" />}
                        </button>
                      </div>
                    );
                  })}
                </div>

                {canManageSkills && onManageExtensions && (
                  <div className="border-t border-border/60 p-1.5">
                    <button
                      type="button"
                      data-testid="manage-skills-extensions-btn"
                      onClick={() => {
                        setExtensionsMenuOpen(false);
                        onManageExtensions();
                      }}
                      className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-xs text-foreground hover:bg-accent transition-colors cursor-pointer text-left"
                    >
                      <Settings className="w-3.5 h-3.5 text-muted-foreground shrink-0" />
                      <span>管理技能与扩展</span>
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {isCurrentSessionArchived && (
        <div
          data-testid="archived-session-banner"
          className="px-4 py-2 border-b border-amber-500/20 bg-amber-500/10 text-amber-800 dark:text-amber-300 text-xs flex items-center justify-between gap-2"
        >
          <div className="flex items-center gap-2 min-w-0">
            <Archive className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">
              {isZh
                ? '当前会话已归档，发送新消息将自动恢复'
                : 'This conversation is archived. Sending a message will restore it.'}
            </span>
          </div>
          {onArchiveSession && (
            <button
              type="button"
              data-testid="restore-archived-session-btn"
              onClick={() => onArchiveSession(currentSessionId, false)}
              className="shrink-0 inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-amber-500/30 bg-background/80 hover:bg-background text-amber-800 dark:text-amber-200 font-medium transition-colors cursor-pointer"
            >
              <ArchiveRestore className="w-3 h-3" />
              <span>{isZh ? '恢复会话' : 'Restore'}</span>
            </button>
          )}
        </div>
      )}

      {renderChat({
        inputPlusMenuItems,
        onOpenArtifact: (art) => {
          setActiveArtifactId(art.id);
          setArtifactsOpen(true);
        },
      })}

      <AiMemoryDrawer
        open={memoryDrawerOpen}
        onOpenChange={setMemoryDrawerOpen}
        items={memories}
        settings={memorySettings}
        loading={memoryLoading}
        error={memoryError}
        onClearError={onClearMemoryError}
        locale={locale}
        onRefresh={onRefreshMemories}
        onCreateMemory={async (input) => {
          await onCreateMemory?.(input);
          await onRefreshMemories?.();
        }}
        onUpdateMemory={async (id, patch) => {
          await onUpdateMemory?.(id, patch);
          await onRefreshMemories?.();
        }}
        onDeleteMemory={async (id) => {
          await onDeleteMemory?.(id);
          await onRefreshMemories?.();
        }}
        onClearMemories={async () => {
          await onClearMemories?.();
          await onRefreshMemories?.();
        }}
        onToggleMemoryEnabled={async (enabled) => {
          await onUpdateMemorySettings?.({ memoryEnabled: enabled });
        }}
        onToggleAutoExtract={async (enabled) => {
          await onUpdateMemorySettings?.({ autoExtractEnabled: enabled });
        }}
        statusFilter={memoryStatusFilter}
        onStatusFilterChange={(nextStatus) => {
          onMemoryStatusFilterChange?.(nextStatus);
          void onRefreshMemories?.(nextStatus);
        }}
        onRestoreMemory={async (id) => {
          await onRestoreMemory?.(id);
          await onRefreshMemories?.();
        }}
      />

      <SkillSwitchModal
        open={skillModalOpen}
        onOpenChange={setSkillModalOpen}
        skills={skills}
        loading={skillLoading}
        error={skillError}
        onClearError={onClearSkillError}
        onRefresh={async () => {
          await onRefreshSkills?.();
        }}
        locale={locale}
        onToggleSkill={async (skillId, enabled) => {
          await onToggleSkill?.(skillId, enabled);
        }}
      />

      <AiDevToolsDrawer
        open={devToolsOpen}
        onOpenChange={setDevToolsOpen}
        messages={messages}
        locale={locale}
      />

      <AiArtifactsPanel
        open={artifactsOpen}
        onOpenChange={setArtifactsOpen}
        artifacts={sessionArtifacts}
        activeArtifactId={activeArtifactId}
        onSelectArtifact={setActiveArtifactId}
        locale={locale}
      />

      <AiSessionShareModal
        open={shareModalOpen}
        onOpenChange={setShareModalOpen}
        sessionId={currentSessionId || undefined}
        sessionTitle={sessions.find((s) => s.id === currentSessionId)?.title || 'AI 会话归档'}
        tenantName={tenantName}
        operatorName={operatorName}
        messages={messages}
        locale={locale}
        onCreateShareLink={
          currentSessionId && onCreateShareLink
            ? async (opts) => {
                const created = await onCreateShareLink(currentSessionId, opts);
                setInternalShares((prev) => [created, ...prev]);
                return created;
              }
            : undefined
        }
        existingShares={existingShares}
        onRevokeShareLink={
          onRevokeShareLink
            ? async (shareId) => {
                await onRevokeShareLink(shareId);
                setInternalShares((prev) =>
                  prev.map((s) => (s.id === shareId ? { ...s, revokedAt: new Date().toISOString() } : s)),
                );
              }
            : undefined
        }
      />
    </AgentDrawer>
  );
}
