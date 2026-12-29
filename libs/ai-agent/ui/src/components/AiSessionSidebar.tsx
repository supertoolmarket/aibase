import React, { useState, useMemo } from 'react';
import {
  Pin,
  PinOff,
  Plus,
  Trash2,
  Edit2,
  MessageSquare,
  MoreVertical,
  Check,
  X,
  Search,
  Archive,
  ArchiveRestore,
  Sparkles,
  AlertTriangle,
} from 'lucide-react';
import type { AiSessionSummary } from '@supertoolmarket/ai-agent-core';

export interface AiSessionSidebarProps {
  /** 会话列表 */
  sessions: AiSessionSummary[];
  /** 当前选中的会话 ID */
  currentSessionId?: string;
  /** 选择会话回调 */
  onSelectSession: (sessionId: string) => void;
  /** 新建会话回调 */
  onCreateSession: () => void;
  /** 重命名会话回调 */
  onRenameSession?: (sessionId: string, newTitle: string) => void | Promise<void>;
  /** 切换置顶状态回调 */
  onTogglePinSession?: (sessionId: string, isPinned: boolean) => void | Promise<void>;
  /** 归档 / 取消归档回调 (M21 REQ-02-12) */
  onArchiveSession?: (sessionId: string, isArchived: boolean) => void | Promise<void>;
  /** 删除单个会话回调 */
  onDeleteSession?: (sessionId: string) => void | Promise<void>;
  /** 一键清空所有活跃会话回调 (M21 REQ-02-12) */
  onClearSessions?: () => void | Promise<void>;
  /** 自定义类名 */
  className?: string;
  /** 当前语言环境 */
  locale?: string;
}

/**
 * M21 升级：按 5 段日期跨度分组（置顶、今天、昨天、近 7 天、更早）
 */
export function groupSessionsByDate(sessions: AiSessionSummary[]): {
  pinned: AiSessionSummary[];
  today: AiSessionSummary[];
  yesterday: AiSessionSummary[];
  previous7Days: AiSessionSummary[];
  earlier: AiSessionSummary[];
} {
  const now = new Date();
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const yesterdayStart = todayStart - 24 * 60 * 60 * 1000;
  const sevenDaysAgo = todayStart - 7 * 24 * 60 * 60 * 1000;

  const pinned: AiSessionSummary[] = [];
  const today: AiSessionSummary[] = [];
  const yesterday: AiSessionSummary[] = [];
  const previous7Days: AiSessionSummary[] = [];
  const earlier: AiSessionSummary[] = [];

  for (const session of sessions) {
    const isPinned = Boolean(session.pinned || (session as any).isPinned);
    if (isPinned) {
      pinned.push(session);
      continue;
    }

    const rawTime = session.updatedAt || session.createdAt;
    const time = rawTime ? new Date(rawTime).getTime() : 0;

    if (time >= todayStart) {
      today.push(session);
    } else if (time >= yesterdayStart) {
      yesterday.push(session);
    } else if (time >= sevenDaysAgo) {
      previous7Days.push(session);
    } else {
      earlier.push(session);
    }
  }

  return { pinned, today, yesterday, previous7Days, earlier };
}

/**
 * M21 多会话全生命周期大盘组件
 * 支持 5 段分组、关键词即时搜索、活跃/归档双视图、会话归档/置顶/重命名/删除及一键清空防误触
 */
export function AiSessionSidebar({
  sessions = [],
  currentSessionId,
  onSelectSession,
  onCreateSession,
  onRenameSession,
  onTogglePinSession,
  onArchiveSession,
  onDeleteSession,
  onClearSessions,
  className = '',
  locale = 'zh-CN',
}: AiSessionSidebarProps) {
  const isZh = !locale || locale.startsWith('zh');

  // 当前视图：active (活跃) | archived (已归档)
  const [activeTab, setActiveTab] = useState<'active' | 'archived'>('active');
  // 关键词过滤
  const [searchKeyword, setSearchKeyword] = useState<string>('');

  // 正在重命名的会话 ID 及临时标题
  const [editingSessionId, setEditingSessionId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState('');

  // 当前展开浮层菜单的会话 ID
  const [activeMenuSessionId, setActiveMenuSessionId] = useState<string | null>(null);

  // 待单条删除确认的会话 ID
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  // 一键清空防误触确认条开关
  const [showClearConfirm, setShowClearConfirm] = useState(false);
  const [clearing, setClearing] = useState(false);

  const archivedCount = useMemo(
    () => sessions.filter((s) => s.status === 'archived' || Boolean(s.isArchived)).length,
    [sessions],
  );

  // 根据当前 Tab 与搜索关键词筛选会话
  const filteredSessions = useMemo(() => {
    return sessions.filter((s) => {
      const isArchived = s.status === 'archived' || Boolean(s.isArchived);
      if (activeTab === 'active' && isArchived) return false;
      if (activeTab === 'archived' && !isArchived) return false;

      if (searchKeyword.trim()) {
        const kw = searchKeyword.trim().toLowerCase();
        return (s.title || '').toLowerCase().includes(kw);
      }
      return true;
    });
  }, [sessions, activeTab, searchKeyword]);

  const { pinned, today, yesterday, previous7Days, earlier } = useMemo(
    () => groupSessionsByDate(filteredSessions),
    [filteredSessions],
  );

  const startRename = (session: AiSessionSummary) => {
    setEditingSessionId(session.id);
    setEditingTitle(session.title || '');
    setActiveMenuSessionId(null);
  };

  const submitRename = async (sessionId: string) => {
    const trimmed = editingTitle.trim();
    if (trimmed && onRenameSession) {
      await onRenameSession(sessionId, trimmed);
    }
    setEditingSessionId(null);
  };

  const cancelRename = () => {
    setEditingSessionId(null);
    setEditingTitle('');
  };

  const handleTogglePin = async (session: AiSessionSummary) => {
    const isPinned = Boolean(session.pinned || (session as any).isPinned);
    if (onTogglePinSession) {
      await onTogglePinSession(session.id, !isPinned);
    }
    setActiveMenuSessionId(null);
  };

  const handleToggleArchive = async (session: AiSessionSummary) => {
    const isArchived = session.status === 'archived' || Boolean(session.isArchived);
    if (onArchiveSession) {
      await onArchiveSession(session.id, !isArchived);
    }
    setActiveMenuSessionId(null);
  };

  const handleDelete = async (sessionId: string) => {
    if (onDeleteSession) {
      await onDeleteSession(sessionId);
    }
    setConfirmDeleteId(null);
    setActiveMenuSessionId(null);
  };

  const handleConfirmClearAll = async () => {
    setClearing(true);
    try {
      await onClearSessions!();
      setShowClearConfirm(false);
    } finally {
      setClearing(false);
    }
  };

  const renderSessionItem = (session: AiSessionSummary) => {
    const isSelected = currentSessionId === session.id;
    const isEditing = editingSessionId === session.id;
    const isMenuOpen = activeMenuSessionId === session.id;
    const isDeleting = confirmDeleteId === session.id;
    const isPinned = Boolean(session.pinned || (session as any).isPinned);
    const isArchived = session.status === 'archived' || Boolean(session.isArchived);

    if (isEditing) {
      return (
        <div
          key={session.id}
          className="flex items-center gap-1.5 px-2 py-1.5 rounded-md bg-accent/60 border border-border"
        >
          <input
            type="text"
            value={editingTitle}
            onChange={(e) => setEditingTitle(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') submitRename(session.id);
              if (e.key === 'Escape') cancelRename();
            }}
            autoFocus
            aria-label="编辑会话标题"
            className="flex-1 min-w-0 bg-transparent text-xs text-foreground outline-none px-1"
          />
          <button
            type="button"
            aria-label="确认重命名"
            onClick={() => submitRename(session.id)}
            className="p-1 hover:text-primary transition-colors cursor-pointer"
          >
            <Check className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            aria-label="取消重命名"
            onClick={cancelRename}
            className="p-1 hover:text-destructive transition-colors cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      );
    }

    if (isDeleting) {
      return (
        <div
          key={session.id}
          className="flex items-center justify-between px-2 py-1.5 rounded-md bg-destructive/10 border border-destructive/30 text-xs"
        >
          <span className="text-destructive font-medium truncate mr-1">
            {isZh ? '确认删除此对话？' : 'Delete session?'}
          </span>
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              aria-label="确认删除"
              onClick={() => handleDelete(session.id)}
              className="px-1.5 py-0.5 rounded text-[11px] bg-destructive text-destructive-foreground hover:bg-destructive/90 cursor-pointer"
            >
              {isZh ? '删除' : 'Delete'}
            </button>
            <button
              type="button"
              aria-label="取消删除"
              onClick={() => setConfirmDeleteId(null)}
              className="px-1.5 py-0.5 rounded text-[11px] bg-secondary text-secondary-foreground hover:bg-secondary/80 cursor-pointer"
            >
              {isZh ? '取消' : 'Cancel'}
            </button>
          </div>
        </div>
      );
    }

    return (
      <div
        key={session.id}
        data-testid={`session-item-${session.id}`}
        className={`group relative flex items-center justify-between px-2.5 py-2 rounded-md cursor-pointer transition-colors text-xs ${
          isSelected
            ? 'bg-accent text-accent-foreground font-medium'
            : 'hover:bg-accent/40 text-muted-foreground hover:text-foreground'
        }`}
        onClick={() => onSelectSession(session.id)}
      >
        <div className="flex items-center gap-2 min-w-0 flex-1 mr-1">
          {isPinned ? (
            <Pin className="w-3.5 h-3.5 text-primary shrink-0 rotate-45" aria-label="置顶" />
          ) : isArchived ? (
            <Archive className="w-3.5 h-3.5 shrink-0 opacity-70 text-amber-500" />
          ) : (
            <MessageSquare className="w-3.5 h-3.5 shrink-0 opacity-70" />
          )}
          <span className="truncate" title={session.title}>
            {session.title || (isZh ? '新对话' : 'New Chat')}
          </span>
        </div>

        {/* 悬浮操作菜单按钮 */}
        <div
          className={`shrink-0 flex items-center gap-0.5 ${
            isMenuOpen ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100'
          } transition-opacity`}
          onClick={(e) => e.stopPropagation()}
        >
          {onArchiveSession && (
            <button
              type="button"
              data-testid={`quick-archive-${session.id}`}
              aria-label={
                isArchived
                  ? isZh
                    ? '恢复会话'
                    : 'Restore Conversation'
                  : isZh
                    ? '归档会话'
                    : 'Archive Conversation'
              }
              title={
                isArchived
                  ? isZh
                    ? '恢复会话'
                    : 'Restore Conversation'
                  : isZh
                    ? '归档会话'
                    : 'Archive Conversation'
              }
              onClick={() => handleToggleArchive(session)}
              className="p-1 rounded hover:bg-background/80 text-muted-foreground hover:text-foreground cursor-pointer"
            >
              {isArchived ? (
                <ArchiveRestore className="w-3.5 h-3.5" />
              ) : (
                <Archive className="w-3.5 h-3.5" />
              )}
            </button>
          )}
          <button
            type="button"
            aria-label="会话操作菜单"
            onClick={() => setActiveMenuSessionId(isMenuOpen ? null : session.id)}
            className="p-1 rounded hover:bg-background/80 text-muted-foreground hover:text-foreground cursor-pointer"
          >
            <MoreVertical className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* 下拉浮层菜单 */}
        {isMenuOpen && (
          <div
            className="absolute right-2 top-8 z-50 w-32 bg-popover text-popover-foreground rounded-md border border-border shadow-md py-1 text-xs select-none"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              onClick={() => startRename(session)}
              className="w-full flex items-center gap-1.5 px-2.5 py-1.5 hover:bg-accent hover:text-accent-foreground text-left cursor-pointer"
            >
              <Edit2 className="w-3 h-3" />
              <span>{isZh ? '重命名' : 'Rename'}</span>
            </button>
            <button
              type="button"
              onClick={() => handleTogglePin(session)}
              className="w-full flex items-center gap-1.5 px-2.5 py-1.5 hover:bg-accent hover:text-accent-foreground text-left cursor-pointer"
            >
              {isPinned ? (
                <>
                  <PinOff className="w-3 h-3" />
                  <span>{isZh ? '取消置顶' : 'Unpin'}</span>
                </>
              ) : (
                <>
                  <Pin className="w-3 h-3" />
                  <span>{isZh ? '置顶' : 'Pin'}</span>
                </>
              )}
            </button>
            {onArchiveSession && (
              <button
                type="button"
                data-testid={`toggle-archive-${session.id}`}
                onClick={() => handleToggleArchive(session)}
                className="w-full flex items-center gap-1.5 px-2.5 py-1.5 hover:bg-accent hover:text-accent-foreground text-left cursor-pointer"
              >
                {isArchived ? (
                  <>
                    <ArchiveRestore className="w-3 h-3" />
                    <span>{isZh ? '恢复会话' : 'Unarchive'}</span>
                  </>
                ) : (
                  <>
                    <Archive className="w-3 h-3" />
                    <span>{isZh ? '归档会话' : 'Archive'}</span>
                  </>
                )}
              </button>
            )}
            <div className="h-px bg-border my-1" />
            <button
              type="button"
              onClick={() => {
                setConfirmDeleteId(session.id);
                setActiveMenuSessionId(null);
              }}
              className="w-full flex items-center gap-1.5 px-2.5 py-1.5 hover:bg-destructive/10 text-destructive text-left cursor-pointer"
            >
              <Trash2 className="w-3 h-3" />
              <span>{isZh ? '删除对话' : 'Delete'}</span>
            </button>
          </div>
        )}
      </div>
    );
  };

  const renderSection = (title: string, list: AiSessionSummary[]) => {
    if (list.length === 0) return null;
    return (
      <div className="space-y-1 mb-3">
        <div className="px-2.5 text-[11px] font-semibold text-muted-foreground/70 uppercase tracking-wider select-none">
          {title}
        </div>
        <div className="space-y-0.5">{list.map(renderSessionItem)}</div>
      </div>
    );
  };

  return (
    <div
      data-testid="session-sidebar"
      className={`flex flex-col h-full bg-card border-r border-border w-64 select-none ${className}`}
    >
      {/* 顶部控制栏：新建对话 */}
      <div className="p-3 pb-2 border-b border-border space-y-2">
        <button
          type="button"
          data-testid="new-chat-btn"
          onClick={onCreateSession}
          className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-md bg-primary text-primary-foreground hover:bg-primary/90 font-medium text-xs transition-colors shadow-xs cursor-pointer"
        >
          <Plus className="w-4 h-4" />
          <span>{isZh ? '新建对话' : 'New Chat'}</span>
        </button>

        {/* 关键词即时搜索框 */}
        <div className="relative flex items-center">
          <Search className="w-3.5 h-3.5 absolute left-2.5 text-muted-foreground pointer-events-none" />
          <input
            type="text"
            data-testid="session-search-input"
            value={searchKeyword}
            onChange={(e) => setSearchKeyword(e.target.value)}
            placeholder={isZh ? '搜索历史对话...' : 'Search sessions...'}
            className="w-full text-xs rounded-md border border-input bg-background/50 pl-8 pr-7 py-1.5 text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-primary transition-all"
          />
          {searchKeyword && (
            <button
              type="button"
              aria-label="清空搜索"
              onClick={() => setSearchKeyword('')}
              className="absolute right-2 p-0.5 text-muted-foreground hover:text-foreground cursor-pointer"
            >
              <X className="w-3 h-3" />
            </button>
          )}
        </div>

        {/* 活跃 / 归档 双视图切换 Tab */}
        <div className="flex items-center rounded-lg bg-muted p-0.5 text-xs">
          <button
            type="button"
            data-testid="tab-active-sessions"
            onClick={() => setActiveTab('active')}
            className={`flex-1 py-1 rounded-md font-medium text-[11px] transition-all cursor-pointer ${
              activeTab === 'active'
                ? 'bg-background text-foreground shadow-xs'
                : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            {isZh ? '活跃对话' : 'Active'}
          </button>
          <button
            type="button"
            data-testid="tab-archived-sessions"
            onClick={() => setActiveTab('archived')}
            className={`flex-1 py-1 rounded-md font-medium text-[11px] transition-all cursor-pointer ${
              activeTab === 'archived'
                ? 'bg-background text-foreground shadow-xs'
                : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            <span>{isZh ? '已归档' : 'Archived'}</span>
            {archivedCount > 0 && (
              <span
                data-testid="archived-sessions-count"
                className="ml-1 inline-flex items-center justify-center rounded-full bg-muted-foreground/15 px-1.5 text-[10px] leading-4 text-muted-foreground"
              >
                {archivedCount}
              </span>
            )}
          </button>
        </div>
      </div>

      {/* 列表区：5段分组 */}
      <div className="flex-1 overflow-y-auto p-2">
        {filteredSessions.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-48 text-muted-foreground text-xs text-center px-4">
            <Sparkles className="w-6 h-6 mb-2 opacity-50 text-primary" />
            <p>
              {searchKeyword
                ? (isZh ? '无匹配的历史对话' : 'No matching sessions')
                : activeTab === 'archived'
                  ? (isZh ? '暂无归档对话' : 'No archived sessions')
                  : (isZh ? '暂无历史对话' : 'No history sessions')}
            </p>
          </div>
        ) : (
          <>
            {renderSection(isZh ? '置顶对话' : 'Pinned', pinned)}
            {renderSection(isZh ? '今天' : 'Today', today)}
            {renderSection(isZh ? '昨天' : 'Yesterday', yesterday)}
            {renderSection(isZh ? '近 7 天' : 'Previous 7 Days', previous7Days)}
            {renderSection(isZh ? '更早' : 'Earlier', earlier)}
          </>
        )}
      </div>

      {/* 底部：一键清空防误触确认区 */}
      {onClearSessions && activeTab === 'active' && sessions.length > 0 && (
        <div className="p-2 border-t border-border">
          {showClearConfirm ? (
            <div
              role="alert"
              data-testid="clear-all-confirm-banner"
              className="rounded-md border border-destructive/30 bg-destructive/10 p-2 space-y-2 text-xs"
            >
              <div className="flex items-start gap-1.5 text-destructive font-medium">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                <span>{isZh ? '确定清空所有活跃会话？归档会话将保留。' : 'Clear all active sessions?'}</span>
              </div>
              <div className="flex items-center justify-end gap-1.5">
                <button
                  type="button"
                  data-testid="cancel-clear-all-btn"
                  onClick={() => setShowClearConfirm(false)}
                  disabled={clearing}
                  className="px-2 py-0.5 rounded text-[11px] bg-secondary text-secondary-foreground hover:bg-secondary/80 cursor-pointer disabled:opacity-50"
                >
                  {isZh ? '取消' : 'Cancel'}
                </button>
                <button
                  type="button"
                  data-testid="confirm-clear-all-btn"
                  onClick={handleConfirmClearAll}
                  disabled={clearing}
                  className="px-2 py-0.5 rounded text-[11px] bg-destructive text-destructive-foreground hover:bg-destructive/90 cursor-pointer disabled:opacity-50"
                >
                  {clearing ? (isZh ? '清空中...' : 'Clearing...') : (isZh ? '确认清空' : 'Confirm')}
                </button>
              </div>
            </div>
          ) : (
            <button
              type="button"
              data-testid="open-clear-all-dialog-btn"
              onClick={() => setShowClearConfirm(true)}
              className="w-full flex items-center justify-center gap-1.5 py-1.5 text-xs text-muted-foreground hover:text-destructive transition-colors rounded hover:bg-destructive/10 cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>{isZh ? '清空历史会话' : 'Clear All Sessions'}</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
}
