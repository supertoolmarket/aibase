import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { ArrowRight, Clock, Search, Trash2, X } from 'lucide-react';
import { Button } from '../ui/button.js';
import { useAuthStore } from '../../stores/auth.store.js';
import { useLanguageSwitch } from '../../hooks/use-language-switch.js';
import { DEFAULT_CORE_NAV_ITEMS, buildMergedNavTree } from '../sidebar/defaultNav.js';
import {
  applyTenantMenuLayout,
  filterMenuByPermissions,
  type NavMenuItem,
} from '../sidebar/filterMenuByPermissions.js';
import { spaNavigate } from '../../router/spaNavigate.js';

const SEARCH_HISTORY_KEY = 'boyunji_search_history_v1';
const MAX_HISTORY_ITEMS = 8;

export interface SearchableMenuEntry {
  code: string;
  label: string;
  path: string;
  parentLabel?: string;
  searchText: string;
}

export function flattenSearchableMenus(
  tree: NavMenuItem[],
  resolveLabel: (item: NavMenuItem) => string = (item) => item.label,
): SearchableMenuEntry[] {
  const out: SearchableMenuEntry[] = [];

  function walk(nodes: NavMenuItem[], parentLabel?: string) {
    for (const node of nodes) {
      const label = resolveLabel(node);
      if (node.children && node.children.length > 0) {
        walk(node.children, label);
      } else if (node.path) {
        const i18nLabels = node.labelI18n ? Object.values(node.labelI18n).filter(Boolean) : [];
        out.push({
          code: node.code,
          label,
          path: node.path,
          parentLabel,
          searchText: [label, node.label, node.code, node.path, parentLabel || '', ...i18nLabels]
            .join(' ')
            .toLowerCase(),
        });
      }
    }
  }

  walk(tree);
  return out;
}

export interface GlobalSearchCommandProps {
  customNavItems?: NavMenuItem[];
  onNavigate?: (path: string) => void;
}

export const GlobalSearchCommand: React.FC<GlobalSearchCommandProps> = ({
  customNavItems = [],
  onNavigate,
}) => {
  const { t } = useTranslation();
  const { current: currentLang } = useLanguageSwitch();
  const permissions = useAuthStore((s) => s.permissions);
  const isPlatformOperator = useAuthStore((s) => s.isPlatformOperator);
  const deploymentMode = useAuthStore((s) => s.deploymentMode);
  const tenantIsSuperAdmin = useAuthStore((s) => s.tenantIsSuperAdmin);
  const passwordResetRequired = useAuthStore((s) => s.passwordResetRequired);
  const currentTenant = useAuthStore((s) => s.currentTenant);
  const isSystemTenant = Boolean(currentTenant && (currentTenant.slug === 'platform' || (currentTenant as any).isSystem === true));
  const menuLayout = useAuthStore((s) => s.menuLayout);

  const [isOpen, setIsOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [history, setHistory] = useState<string[]>([]);

  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    try {
      const raw = localStorage.getItem(SEARCH_HISTORY_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) setHistory(parsed);
      }
    } catch {
      /* ignore */
    }
  }, []);

  const addHistoryItem = useCallback((term: string) => {
    const trimmed = term.trim();
    setHistory((prev) => {
      const next = [trimmed, ...prev.filter((i) => i !== trimmed)].slice(0, MAX_HISTORY_ITEMS);
      try {
        localStorage.setItem(SEARCH_HISTORY_KEY, JSON.stringify(next));
      } catch {
        /* ignore */
      }
      return next;
    });
  }, []);

  const removeHistoryItem = useCallback((term: string, e?: React.MouseEvent) => {
    e?.stopPropagation();
    setHistory((prev) => {
      const next = prev.filter((i) => i !== term);
      try {
        localStorage.setItem(SEARCH_HISTORY_KEY, JSON.stringify(next));
      } catch {
        /* ignore */
      }
      return next;
    });
  }, []);

  const clearHistory = useCallback((e?: React.MouseEvent) => {
    e?.stopPropagation();
    setHistory([]);
    try {
      localStorage.removeItem(SEARCH_HISTORY_KEY);
    } catch {
      /* ignore */
    }
  }, []);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setIsOpen((prev) => !prev);
      } else if (e.key === 'Escape' && isOpen) {
        e.preventDefault();
        setIsOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen]);

  useEffect(() => {
    if (isOpen) {
      setQuery('');
      setSelectedIndex(0);
      const timer = setTimeout(() => inputRef.current?.focus(), 50);
      return () => clearTimeout(timer);
    }
  }, [isOpen]);

  const resolveLabel = useCallback(
    (item: NavMenuItem) => {
      if (item.labelI18n?.[currentLang]) return item.labelI18n[currentLang]!;
      return item.i18nKey ? t(item.i18nKey, item.label) : item.label;
    },
    [currentLang, t],
  );

  const searchableItems = useMemo(() => {
    const merged = buildMergedNavTree(DEFAULT_CORE_NAV_ITEMS, customNavItems);
    const layoutApplied = applyTenantMenuLayout(merged, menuLayout);
    const filtered = filterMenuByPermissions(layoutApplied, permissions, {
      isPlatformOperator,
      deploymentMode,
      isSystemTenant,
      hasTenantContext: Boolean(currentTenant),
      isTenantSuperAdmin: tenantIsSuperAdmin,
      passwordResetRequired,
    });
    return flattenSearchableMenus(filtered, resolveLabel);
  }, [customNavItems, menuLayout, permissions, isPlatformOperator, deploymentMode, currentTenant, isSystemTenant, tenantIsSuperAdmin, passwordResetRequired, resolveLabel]);

  const matchedItems = useMemo(() => {
    const kw = query.trim().toLowerCase();
    if (!kw) return searchableItems.slice(0, 12);
    return searchableItems.filter((item) => item.searchText.includes(kw));
  }, [searchableItems, query]);

  useEffect(() => {
    setSelectedIndex(0);
  }, [query]);

  const navigateToItem = useCallback(
    (item: SearchableMenuEntry) => {
      if (query.trim()) {
        addHistoryItem(query.trim());
      } else {
        addHistoryItem(item.label);
      }
      setIsOpen(false);
      if (onNavigate) {
        onNavigate(item.path);
      } else {
        spaNavigate(item.path);
      }
    },
    [query, addHistoryItem, onNavigate],
  );

  const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (matchedItems.length === 0) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSelectedIndex((prev) => (prev + 1) % matchedItems.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSelectedIndex((prev) => (prev - 1 + matchedItems.length) % matchedItems.length);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const target = matchedItems[selectedIndex];
      navigateToItem(target);
    }
  };

  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => setIsOpen(true)}
        data-testid="global-search-trigger"
        className="h-8 gap-2 px-2.5 text-xs text-muted-foreground hover:text-foreground border-border/70 bg-muted/30 cursor-pointer"
      >
        <Search className="size-3.5" />
        <span className="hidden md:inline">{t('ui:search.triggerLabel', '搜索菜单...')}</span>
        <kbd className="hidden sm:inline-flex items-center rounded border border-border bg-background px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
          Ctrl K
        </kbd>
      </Button>

      {isOpen &&
        createPortal(
          <div
            data-testid="global-search-modal"
            className="fixed inset-0 z-50 flex items-start justify-center bg-black/50 pt-[12vh] px-4 backdrop-blur-xs"
            onClick={() => setIsOpen(false)}
          >
            <div
              className="w-full max-w-xl rounded-xl border border-border bg-popover text-popover-foreground shadow-2xl overflow-hidden"
              onClick={(e) => e.stopPropagation()}
            >
              {/* 搜索输入框 */}
              <div className="flex items-center gap-2.5 border-b px-4 py-3">
                <Search className="size-4 text-muted-foreground shrink-0" />
                <input
                  ref={inputRef}
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  onKeyDown={handleInputKeyDown}
                  placeholder={t('ui:search.inputPlaceholder', '输入菜单名称、路径或编码快速跳转...')}
                  data-testid="global-search-input"
                  className="flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
                />
                {query && (
                  <button
                    type="button"
                    onClick={() => setQuery('')}
                    className="text-muted-foreground hover:text-foreground cursor-pointer"
                  >
                    <X className="size-4" />
                  </button>
                )}
                <kbd className="rounded border border-border px-1.5 py-0.5 text-[10px] text-muted-foreground font-mono">
                  ESC
                </kbd>
              </div>

              {/* 搜索历史（仅无输入时展示） */}
              {!query.trim() && history.length > 0 && (
                <div className="border-b px-4 py-2.5 space-y-1.5 bg-muted/20">
                  <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                    <span className="flex items-center gap-1">
                      <Clock className="size-3" />
                      {t('ui:search.recentTitle', '最近搜索')}
                    </span>
                    <button
                      type="button"
                      onClick={clearHistory}
                      className="inline-flex items-center gap-1 hover:text-foreground cursor-pointer"
                    >
                      <Trash2 className="size-3" />
                      {t('ui:search.clear', '清空')}
                    </button>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {history.map((term) => (
                      <span
                        key={term}
                        onClick={() => setQuery(term)}
                        className="inline-flex items-center gap-1 rounded-md border bg-background px-2 py-0.5 text-xs hover:bg-muted cursor-pointer"
                      >
                        <span>{term}</span>
                        <X
                          className="size-3 text-muted-foreground hover:text-foreground"
                          onClick={(e) => removeHistoryItem(term, e)}
                        />
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {/* 匹配结果列表 */}
              <div className="max-h-80 overflow-y-auto p-2 space-y-1" data-testid="global-search-results">
                {matchedItems.length === 0 ? (
                  <div className="py-10 text-center text-xs text-muted-foreground">
                    {t('ui:search.empty', '未找到匹配的菜单或功能入口')}
                  </div>
                ) : (
                  matchedItems.map((item, idx) => (
                    <button
                      key={item.code}
                      type="button"
                      onClick={() => navigateToItem(item)}
                      onMouseEnter={() => setSelectedIndex(idx)}
                      data-testid={`global-search-item-${item.code}`}
                      className={`w-full flex items-center justify-between rounded-lg px-3 py-2 text-left text-xs transition-colors cursor-pointer ${
                        idx === selectedIndex
                          ? 'bg-primary/10 text-primary font-medium'
                          : 'text-foreground hover:bg-muted/60'
                      }`}
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        {item.parentLabel && (
                          <span className="text-muted-foreground shrink-0">{item.parentLabel} /</span>
                        )}
                        <span className="truncate">{item.label}</span>
                        <code className="text-[10px] text-muted-foreground font-mono hidden sm:inline">
                          {item.path}
                        </code>
                      </div>
                      <ArrowRight className="size-3.5 shrink-0 opacity-60" />
                    </button>
                  ))
                )}
              </div>
            </div>
          </div>,
          document.body,
        )}
    </>
  );
};
