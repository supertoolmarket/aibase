import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  Brain,
  Check,
  Pencil,
  Pin,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type {
  AiMemoryCategory,
  AiMemorySettings,
  AiUserMemoryItem,
} from '@supertoolmarket/ai-agent-core';
import { extractErrorMessage } from '../utils/error';

export interface AiMemoryDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  items: AiUserMemoryItem[];
  settings: AiMemorySettings | null;
  loading?: boolean;
  error?: string | null;
  onClearError?: () => void;
  locale?: string;
  onRefresh?: () => void | Promise<void>;
  onCreateMemory?: (input: { category: AiMemoryCategory; content: string }) => Promise<void>;
  onUpdateMemory?: (
    id: string,
    patch: { category?: AiMemoryCategory; content?: string; isPinned?: boolean },
  ) => Promise<void>;
  onDeleteMemory?: (id: string) => Promise<void>;
  onClearMemories?: () => Promise<void>;
  onToggleMemoryEnabled?: (enabled: boolean) => Promise<void>;
  onToggleAutoExtract?: (enabled: boolean) => Promise<void>;
  statusFilter?: 'active' | 'archived';
  onStatusFilterChange?: (status: 'active' | 'archived') => void;
  onRestoreMemory?: (id: string) => Promise<void>;
}

const CATEGORY_LABELS: Record<AiMemoryCategory, { zh: string; en: string }> = {
  preference: { zh: '偏好习惯', en: 'Preference' },
  profile: { zh: '个人画像', en: 'Profile' },
  workflow_habit: { zh: '工作习惯', en: 'Workflow' },
  domain_fact: { zh: '业务事实', en: 'Domain Fact' },
};

const ALL_CATEGORIES: AiMemoryCategory[] = [
  'preference',
  'profile',
  'workflow_habit',
  'domain_fact',
];

/**
 * M18 跨会话长期记忆基础治理与透明度抽屉 ([REQ-02-08])
 * - 透明展示 AI 沉淀的个人长期偏好事实、来源与命中次数；
 * - 支持分类筛选、关键词搜索、手动新增、行内编辑、置顶、单条物理删除、一键清空与全局总开关；
 * - 所有接口错误均在抽屉内部以 role="alert" 醒目展示。
 */
export function AiMemoryDrawer({
  open,
  onOpenChange,
  items = [],
  settings,
  loading = false,
  error = null,
  onClearError,
  locale = 'zh-CN',
  onRefresh,
  onCreateMemory,
  onUpdateMemory,
  onDeleteMemory,
  onClearMemories,
  onToggleMemoryEnabled,
  onToggleAutoExtract,
  statusFilter: controlledStatusFilter,
  onStatusFilterChange,
  onRestoreMemory,
}: AiMemoryDrawerProps) {
  const isZh = !locale || locale.startsWith('zh');
  const [internalStatusFilter, setInternalStatusFilter] = useState<'active' | 'archived'>('active');
  const effectiveStatusFilter = controlledStatusFilter ?? internalStatusFilter;
  const handleStatusTabChange = (next: 'active' | 'archived') => {
    setInternalStatusFilter(next);
    onStatusFilterChange?.(next);
  };
  const [activeCategory, setActiveCategory] = useState<'all' | AiMemoryCategory>('all');
  const [keyword, setKeyword] = useState('');
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [newCategory, setNewCategory] = useState<AiMemoryCategory>('preference');
  const [newContent, setNewContent] = useState('');

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editContent, setEditContent] = useState('');
  const [editCategory, setEditCategory] = useState<AiMemoryCategory>('preference');

  const [confirmClear, setConfirmClear] = useState(false);
  const [busy, setBusy] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  const memoryEnabled = settings?.memoryEnabled ?? true;
  const autoExtractEnabled = settings?.autoExtractEnabled ?? true;
  const displayError = localError || error;

  const filteredItems = useMemo(() => {
    const kw = keyword.trim().toLowerCase();
    return items.filter((item) => {
      if (activeCategory !== 'all' && item.category !== activeCategory) return false;
      if (kw && !item.content.toLowerCase().includes(kw) && !item.factKey.toLowerCase().includes(kw)) {
        return false;
      }
      return true;
    });
  }, [items, activeCategory, keyword]);

  if (!open) return null;

  const runAction = async (fn: () => Promise<void>) => {
    setLocalError(null);
    setBusy(true);
    try {
      await fn();
    } catch (err: any) {
      setLocalError(extractErrorMessage(err, isZh ? '操作失败，请重试' : 'Operation failed'));
    } finally {
      setBusy(false);
    }
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newContent.trim();
    if (!trimmed) {
      setLocalError(isZh ? '请输入要记住的偏好事实内容' : 'Memory content cannot be empty');
      return;
    }
    await runAction(async () => {
      await onCreateMemory!({ category: newCategory, content: trimmed });
      setNewContent('');
      setShowCreateForm(false);
    });
  };

  const startEdit = (item: AiUserMemoryItem) => {
    setLocalError(null);
    setEditingId(item.id);
    setEditContent(item.content);
    setEditCategory(item.category);
  };

  const handleSaveEdit = async (id: string) => {
    const trimmed = editContent.trim();
    if (!trimmed) {
      setLocalError(isZh ? '记忆内容不能为空' : 'Memory content cannot be empty');
      return;
    }
    await runAction(async () => {
      await onUpdateMemory!(id, { category: editCategory, content: trimmed });
      setEditingId(null);
    });
  };

  return (
    <div
      data-testid="ai-memory-drawer"
      className="absolute inset-0 z-40 flex flex-col bg-background text-foreground animate-in fade-in duration-150"
    >
      {/* 头部标题与全局开关 */}
      <div className="px-4 py-3 border-b border-border flex items-center justify-between bg-card">
        <div className="flex items-center gap-2 min-w-0">
          <Brain className="w-4 h-4 text-primary shrink-0" />
          <h3 className="text-sm font-semibold truncate">
            {isZh ? '长期记忆' : 'Long-term Memory'}
          </h3>
          <span
            data-testid="memory-count-badge"
            className="px-1.5 py-0.5 rounded-full text-[11px] font-medium bg-muted text-muted-foreground"
          >
            {items.length}
          </span>
        </div>

        <div className="flex items-center gap-1">
          {onRefresh && (
            <button
              type="button"
              data-testid="memory-refresh-btn"
              disabled={loading || busy}
              onClick={() => void onRefresh()}
              title={isZh ? '刷新记忆列表' : 'Refresh'}
              aria-label={isZh ? '刷新记忆列表' : 'Refresh'}
              className="p-1.5 rounded-md text-muted-foreground hover:text-foreground hover:bg-muted transition-colors cursor-pointer disabled:opacity-40"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>
          )}
          <button
            type="button"
            data-testid="memory-drawer-close-btn"
            onClick={() => onOpenChange(false)}
            title={isZh ? '返回对话' : 'Close'}
            aria-label={isZh ? '关闭长期记忆面板' : 'Close memory drawer'}
            className="p-1.5 rounded-md text-muted-foreground hover:text-foreground hover:bg-muted transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* 全局开关治理栏 */}
      <div className="px-4 py-2.5 border-b border-border/60 bg-muted/20 flex flex-wrap items-center justify-between gap-2 text-xs">
        <label className="inline-flex items-center gap-2 cursor-pointer select-none">
          <input
            type="checkbox"
            data-testid="memory-enabled-toggle"
            checked={memoryEnabled}
            disabled={busy}
            onChange={(e) => {
              if (!onToggleMemoryEnabled) return;
              void runAction(() => onToggleMemoryEnabled(e.target.checked));
            }}
            className="rounded border-input accent-primary cursor-pointer"
          />
          <span className="font-medium">
            {isZh ? '启用跨会话长期记忆' : 'Enable Long-term Memory'}
          </span>
        </label>

        <label className="inline-flex items-center gap-1.5 cursor-pointer select-none text-muted-foreground">
          <input
            type="checkbox"
            data-testid="memory-auto-extract-toggle"
            checked={autoExtractEnabled}
            disabled={busy || !memoryEnabled}
            onChange={(e) => {
              if (!onToggleAutoExtract) return;
              void runAction(() => onToggleAutoExtract(e.target.checked));
            }}
            className="rounded border-input accent-primary cursor-pointer"
          />
          <span>{isZh ? '对话自动沉淀' : 'Auto-extract'}</span>
        </label>
      </div>

      {/* 生命周期状态切换 Tab（活跃 / 已归档） */}
      <div className="px-4 py-2 border-b border-border/50 flex items-center gap-2 text-xs">
        <button
          type="button"
          data-testid="memory-tab-active"
          onClick={() => handleStatusTabChange('active')}
          className={`px-2.5 py-1 rounded-md font-medium transition-colors cursor-pointer ${
            effectiveStatusFilter === 'active'
              ? 'bg-primary text-primary-foreground'
              : 'bg-muted/60 text-muted-foreground hover:text-foreground'
          }`}
        >
          {isZh ? '活跃记忆' : 'Active'}
        </button>
        <button
          type="button"
          data-testid="memory-tab-archived"
          onClick={() => handleStatusTabChange('archived')}
          className={`px-2.5 py-1 rounded-md font-medium transition-colors cursor-pointer ${
            effectiveStatusFilter === 'archived'
              ? 'bg-primary text-primary-foreground'
              : 'bg-muted/60 text-muted-foreground hover:text-foreground'
          }`}
        >
          {isZh ? '已归档' : 'Archived'}
        </button>
      </div>

      {/* 关闭状态提示 */}
      {!memoryEnabled && (
        <div
          data-testid="memory-disabled-banner"
          className="mx-4 mt-3 px-3 py-2 rounded-md border border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-400 text-xs"
        >
          {isZh
            ? '记忆功能已关闭，AI 将不再引用或沉淀您的个人偏好。'
            : 'Memory is disabled. AI will neither inject nor save your personal preferences.'}
        </div>
      )}

      {/* 抽屉内醒目报错警示条 */}
      {displayError && (
        <div
          role="alert"
          data-testid="memory-drawer-error"
          className="mx-4 mt-3 px-3 py-2 rounded-md border border-destructive/40 bg-destructive/10 text-destructive text-xs flex items-start justify-between gap-2"
        >
          <div className="flex items-start gap-1.5 min-w-0">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span className="break-words">{displayError}</span>
          </div>
          <button
            type="button"
            data-testid="memory-drawer-error-close"
            onClick={() => {
              setLocalError(null);
              onClearError?.();
            }}
            className="shrink-0 hover:opacity-70 cursor-pointer"
            aria-label="关闭错误提示"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* 搜索、分类与手动新增栏 */}
      <div className="px-4 py-2.5 border-b border-border/60 space-y-2">
        <div className="flex items-center gap-2">
          <div className="relative flex-1">
            <Search className="w-3.5 h-3.5 text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              data-testid="memory-search-input"
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              placeholder={isZh ? '搜索记住的偏好或事实...' : 'Search memories...'}
              className="w-full pl-8 pr-2.5 py-1.5 text-xs rounded-md border border-input bg-background focus:outline-none focus:ring-1 focus:ring-ring"
            />
          </div>
          <button
            type="button"
            data-testid="memory-add-toggle-btn"
            disabled={busy}
            onClick={() => {
              setLocalError(null);
              setShowCreateForm((v) => !v);
            }}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md text-xs font-medium bg-primary text-primary-foreground hover:bg-primary/90 disabled:opacity-40 transition-colors cursor-pointer shrink-0"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>{isZh ? '新增记忆' : 'Add'}</span>
          </button>
        </div>

        {/* 分类筛选标签 */}
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            data-testid="memory-filter-all"
            onClick={() => setActiveCategory('all')}
            className={`px-2 py-0.5 rounded-full text-[11px] transition-colors cursor-pointer ${
              activeCategory === 'all'
                ? 'bg-primary text-primary-foreground font-medium'
                : 'bg-muted text-muted-foreground hover:text-foreground'
            }`}
          >
            {isZh ? '全部' : 'All'}
          </button>
          {ALL_CATEGORIES.map((cat) => (
            <button
              key={cat}
              type="button"
              data-testid={`memory-filter-${cat}`}
              onClick={() => setActiveCategory(cat)}
              className={`px-2 py-0.5 rounded-full text-[11px] transition-colors cursor-pointer ${
                activeCategory === cat
                  ? 'bg-primary text-primary-foreground font-medium'
                  : 'bg-muted text-muted-foreground hover:text-foreground'
              }`}
            >
              {isZh ? CATEGORY_LABELS[cat].zh : CATEGORY_LABELS[cat].en}
            </button>
          ))}
        </div>

        {/* 折叠式手动新增表单 */}
        {showCreateForm && (
          <form
            onSubmit={(e) => void handleCreate(e)}
            data-testid="memory-create-form"
            className="p-2.5 rounded-lg border border-border bg-muted/30 space-y-2"
          >
            <div className="flex items-center gap-2">
              <select
                data-testid="memory-create-category"
                value={newCategory}
                onChange={(e) => setNewCategory(e.target.value as AiMemoryCategory)}
                className="h-7 rounded-md border border-input bg-background px-2 text-xs"
              >
                {ALL_CATEGORIES.map((cat) => (
                  <option key={cat} value={cat}>
                    {isZh ? CATEGORY_LABELS[cat].zh : CATEGORY_LABELS[cat].en}
                  </option>
                ))}
              </select>
              <span className="text-[11px] text-muted-foreground">
                {isZh ? '将自动执行防注入与 PII 脱敏' : 'Auto sanitized & PII masked'}
              </span>
            </div>
            <textarea
              data-testid="memory-create-content"
              rows={2}
              value={newContent}
              onChange={(e) => setNewContent(e.target.value)}
              placeholder={
                isZh
                  ? '例如：我的常驻办公地点是北京 / 以后审批意见只需列出两点'
                  : 'e.g. Always reply concisely in bullet points'
              }
              className="w-full rounded-md border border-input bg-background px-2.5 py-1.5 text-xs focus:outline-none focus:ring-1 focus:ring-ring resize-none"
            />
            <div className="flex justify-end gap-1.5">
              <button
                type="button"
                onClick={() => setShowCreateForm(false)}
                className="px-2.5 py-1 rounded-md text-xs border border-border hover:bg-muted cursor-pointer"
              >
                {isZh ? '取消' : 'Cancel'}
              </button>
              <button
                type="submit"
                data-testid="memory-create-submit"
                disabled={busy}
                className="px-2.5 py-1 rounded-md text-xs font-medium bg-primary text-primary-foreground hover:bg-primary/90 disabled:opacity-40 cursor-pointer"
              >
                {isZh ? '保存记忆' : 'Save'}
              </button>
            </div>
          </form>
        )}
      </div>

      {/* 记忆卡片列表 */}
      <div className="flex-1 overflow-y-auto p-4 space-y-2.5" data-testid="memory-list">
        {filteredItems.length === 0 ? (
          <div className="py-12 text-center text-xs text-muted-foreground space-y-1">
            <p>
              {loading
                ? isZh ? '正在加载长期记忆...' : 'Loading memories...'
                : isZh ? '暂无匹配的长期记忆条目' : 'No memories found'}
            </p>
            {!loading && items.length === 0 && (
              <p className="text-[11px] opacity-80">
                {isZh
                  ? '在对话中告诉 AI 您的偏好（如“我的常驻办公地点是北京”），或点击上方「新增记忆」手动添加。'
                  : 'Share preferences in chat or click Add to create one manually.'}
              </p>
            )}
          </div>
        ) : (
          filteredItems.map((item) => {
            const isEditing = editingId === item.id;
            return (
              <div
                key={item.id}
                data-testid="memory-card"
                className="p-3 rounded-lg border border-border bg-card space-y-2 shadow-2xs"
              >
                <div className="flex items-center justify-between gap-2 text-[11px]">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className="px-1.5 py-0.5 rounded bg-primary/10 text-primary font-medium">
                      {isZh
                        ? CATEGORY_LABELS[item.category]?.zh || item.category
                        : CATEGORY_LABELS[item.category]?.en || item.category}
                    </span>
                    <span className="px-1.5 py-0.5 rounded bg-muted text-muted-foreground">
                      {item.source === 'manual'
                        ? isZh ? '手动添加' : 'Manual'
                        : isZh ? '自动沉淀' : 'Auto'}
                    </span>
                    <span className="text-muted-foreground">
                      {isZh ? `命中 ${item.hitCount} 次` : `${item.hitCount} hits`}
                    </span>
                    {Array.isArray(item.mergedFromIds) && item.mergedFromIds.length > 0 && (
                      <span
                        data-testid={`memory-merged-badge-${item.id}`}
                        className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-amber-500/10 text-amber-700 dark:text-amber-400"
                      >
                        <Sparkles className="w-3 h-3" />
                        <span>
                          {isZh
                            ? `已语义合并（来自 ${item.mergedFromIds.length} 条记录）`
                            : `Consolidated (${item.mergedFromIds.length})`}
                        </span>
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-1 shrink-0">
                    {onRestoreMemory && (item.status === 'archived' || item.status === 'merged') && (
                      <button
                        type="button"
                        data-testid={`memory-restore-btn-${item.id}`}
                        disabled={busy}
                        onClick={() => void runAction(() => onRestoreMemory(item.id))}
                        title={isZh ? '恢复为活跃记忆' : 'Restore memory'}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-primary/40 bg-primary/10 text-primary hover:bg-primary/20 text-[11px] font-medium cursor-pointer"
                      >
                        <RotateCcw className="w-3 h-3" />
                        <span>{isZh ? '恢复' : 'Restore'}</span>
                      </button>
                    )}
                    {onUpdateMemory && (
                      <button
                        type="button"
                        data-testid={`memory-pin-btn-${item.id}`}
                        disabled={busy}
                        onClick={() =>
                          void runAction(() =>
                            onUpdateMemory(item.id, { isPinned: !item.isPinned }),
                          )
                        }
                        title={item.isPinned ? (isZh ? '取消置顶' : 'Unpin') : (isZh ? '置顶优先注入' : 'Pin')}
                        className={`p-1 rounded hover:bg-muted cursor-pointer ${
                          item.isPinned ? 'text-primary' : 'text-muted-foreground'
                        }`}
                      >
                        <Pin className="w-3.5 h-3.5" />
                      </button>
                    )}
                    {onUpdateMemory && !isEditing && (
                      <button
                        type="button"
                        data-testid={`memory-edit-btn-${item.id}`}
                        disabled={busy}
                        onClick={() => startEdit(item)}
                        title={isZh ? '编辑记忆' : 'Edit'}
                        className="p-1 rounded text-muted-foreground hover:text-foreground hover:bg-muted cursor-pointer"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                      </button>
                    )}
                    {onDeleteMemory && (
                      <button
                        type="button"
                        data-testid={`memory-delete-btn-${item.id}`}
                        disabled={busy}
                        onClick={() => void runAction(() => onDeleteMemory(item.id))}
                        title={isZh ? '永久删除此条记忆' : 'Delete memory'}
                        className="p-1 rounded text-muted-foreground hover:text-destructive hover:bg-muted cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>

                {isEditing ? (
                  <div className="space-y-2" data-testid={`memory-edit-form-${item.id}`}>
                    <select
                      value={editCategory}
                      onChange={(e) => setEditCategory(e.target.value as AiMemoryCategory)}
                      className="h-7 rounded-md border border-input bg-background px-2 text-xs"
                    >
                      {ALL_CATEGORIES.map((cat) => (
                        <option key={cat} value={cat}>
                          {isZh ? CATEGORY_LABELS[cat].zh : CATEGORY_LABELS[cat].en}
                        </option>
                      ))}
                    </select>
                    <textarea
                      data-testid={`memory-edit-textarea-${item.id}`}
                      rows={2}
                      value={editContent}
                      onChange={(e) => setEditContent(e.target.value)}
                      className="w-full rounded-md border border-input bg-background px-2.5 py-1.5 text-xs focus:outline-none focus:ring-1 focus:ring-ring resize-none"
                    />
                    <div className="flex justify-end gap-1.5">
                      <button
                        type="button"
                        onClick={() => setEditingId(null)}
                        className="px-2 py-1 rounded text-xs border border-border hover:bg-muted cursor-pointer"
                      >
                        {isZh ? '取消' : 'Cancel'}
                      </button>
                      <button
                        type="button"
                        data-testid={`memory-edit-save-${item.id}`}
                        disabled={busy}
                        onClick={() => void handleSaveEdit(item.id)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded text-xs bg-primary text-primary-foreground hover:bg-primary/90 disabled:opacity-40 cursor-pointer"
                      >
                        <Check className="w-3 h-3" />
                        <span>{isZh ? '保存' : 'Save'}</span>
                      </button>
                    </div>
                  </div>
                ) : (
                  <p className="text-xs leading-relaxed text-foreground break-words">
                    {item.content}
                  </p>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* 底部一键清空栏 */}
      {items.length > 0 && onClearMemories && (
        <div className="px-4 py-2.5 border-t border-border bg-card flex items-center justify-between text-xs">
          {confirmClear ? (
            <>
              <span className="text-destructive font-medium">
                {isZh ? '确认永久清空全部长期记忆？' : 'Permanently clear all memories?'}
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setConfirmClear(false)}
                  className="px-2 py-1 rounded border border-border hover:bg-muted cursor-pointer"
                >
                  {isZh ? '取消' : 'Cancel'}
                </button>
                <button
                  type="button"
                  data-testid="memory-clear-confirm-btn"
                  disabled={busy}
                  onClick={() =>
                    void runAction(async () => {
                      await onClearMemories();
                      setConfirmClear(false);
                    })
                  }
                  className="px-2.5 py-1 rounded bg-destructive text-destructive-foreground hover:bg-destructive/90 cursor-pointer"
                >
                  {isZh ? '确认清空' : 'Confirm'}
                </button>
              </div>
            </>
          ) : (
            <>
              <span className="text-muted-foreground text-[11px]">
                {isZh ? '删除后后续新会话立即生效' : 'Deletions take effect immediately'}
              </span>
              <button
                type="button"
                data-testid="memory-clear-btn"
                disabled={busy}
                onClick={() => setConfirmClear(true)}
                className="text-destructive hover:underline cursor-pointer"
              >
                {isZh ? '清空全部记忆' : 'Clear all'}
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
