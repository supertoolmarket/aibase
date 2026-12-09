import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Search, Loader2, X, Check, ChevronDown, User, Shield, FolderTree } from 'lucide-react';
import { cn } from '../../lib/utils.js';
import { apiGet } from '../../http/client.js';
import { useLocalName } from '../../lib/local-name.js';
import { Badge } from '../ui/badge.js';
import { MemberTreeSelectModal } from './MemberTreeSelectModal.js';

export interface MemberOption {
  id: string;
  name?: string | null;
  i18n_name?: Record<string, string> | null;
  i18nName?: Record<string, string> | null;
  username?: string | null;
  identifier?: string | null;
  status?: string;
  avatar?: string | null;
  roles?: Array<{ id: string; name: string }>;
  isSuperAdmin?: boolean;
}

export interface MemberSelectProps {
  value?: string[] | string;
  onChange?: (value: any, selectedOptions: MemberOption[]) => void;
  onSelectMember?: (member: MemberOption) => void;
  placeholder?: string;
  disabled?: boolean;
  readOnly?: boolean;
  className?: string;
  multiple?: boolean;
  allowClear?: boolean;
  includeDisabled?: boolean;
  excludeIds?: string[];
  staticMembers?: MemberOption[];
  initialOptions?: MemberOption[];
  showTreeModal?: boolean;
}

export function MemberSelect({
  value,
  onChange,
  onSelectMember,
  placeholder,
  disabled = false,
  readOnly = false,
  className,
  multiple = false,
  allowClear = true,
  includeDisabled: _includeDisabled = false,
  excludeIds = [],
  staticMembers,
  initialOptions,
  showTreeModal = true,
}: MemberSelectProps) {
  const { t } = useTranslation();
  const getLocalName = useLocalName();
  const getMemberLabel = useCallback(
    (m?: MemberOption | null, fallback?: string) => getLocalName(m) || m?.name || m?.username || fallback || '',
    [getLocalName],
  );
  const isCompact = !multiple && Boolean(className?.includes('h-8'));

  const [open, setOpen] = useState(false);
  const [treeModalOpen, setTreeModalOpen] = useState(false);
  const [keyword, setKeyword] = useState('');
  const [list, setList] = useState<MemberOption[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [selectedMap, setSelectedMap] = useState<Map<string, MemberOption>>(() => {
    const initMap = new Map<string, MemberOption>();
    if (initialOptions && Array.isArray(initialOptions)) {
      initialOptions.forEach((opt) => {
        if (opt?.id) initMap.set(opt.id, opt);
      });
    }
    return initMap;
  });

  useEffect(() => {
    if (initialOptions && Array.isArray(initialOptions) && initialOptions.length > 0) {
      setSelectedMap((prev) => {
        const next = new Map(prev);
        let changed = false;
        initialOptions.forEach((opt) => {
          if (opt?.id && !next.has(opt.id)) {
            next.set(opt.id, opt);
            changed = true;
          }
        });
        return changed ? next : prev;
      });
    }
  }, [initialOptions]);

  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const resolvedIdsRef = useRef<Set<string>>(new Set());
  const selectedMapRef = useRef(selectedMap);
  selectedMapRef.current = selectedMap;
  const isInteracting = disabled || readOnly;

  const normalizedValue = useMemo(() => {
    if (Array.isArray(value)) {
      return value.map(String).filter(Boolean);
    }
    if (value !== undefined && value !== null && String(value).trim() !== '') {
      return [String(value).trim()];
    }
    return [];
  }, [value]);

  // Resolve preset member IDs to display names before the dropdown is opened
  useEffect(() => {
    if (normalizedValue.length === 0) return;

    if (staticMembers) {
      const matched = staticMembers.filter(
        (m) => m?.id && normalizedValue.includes(m.id) && !selectedMapRef.current.has(m.id),
      );
      if (matched.length > 0) {
        setSelectedMap((prev) => {
          const next = new Map(prev);
          matched.forEach((m) => next.set(m.id, m));
          return next;
        });
      }
      return;
    }

    const missingIds = normalizedValue.filter(
      (id) => !selectedMapRef.current.has(id) && !resolvedIdsRef.current.has(id),
    );
    if (missingIds.length === 0) return;

    missingIds.forEach((id) => resolvedIdsRef.current.add(id));
    let cancelled = false;
    void apiGet<{ items: MemberOption[]; total: number }>('/members?page=1&pageSize=100')
      .then((resp) => {
        if (cancelled) return;
        const items = resp?.items || [];
        if (items.length === 0) return;
        setSelectedMap((prev) => {
          const next = new Map(prev);
          items.forEach((item) => {
            if (item?.id) next.set(item.id, item);
          });
          return next;
        });
      })
      .catch(() => {
        // Keep ID fallback label if member lookup fails or runs under error-mocked tests
      });

    return () => {
      cancelled = true;
    };
  }, [normalizedValue, staticMembers]);

  const fetchMembers = useCallback(
    async (searchKey: string, pageNum: number, append: boolean) => {
      if (staticMembers) {
        const term = searchKey.trim().toLowerCase();
        const filtered = staticMembers.filter((m) => {
          if (!term) return true;
          return (
            (m.name || '').toLowerCase().includes(term) ||
            (m.identifier || '').toLowerCase().includes(term) ||
            (m.username || '').toLowerCase().includes(term)
          );
        });
        const pSize = 20;
        const offset = (pageNum - 1) * pSize;
        const pageItems = filtered.slice(offset, offset + pSize);
        if (append) {
          setList((prev) => [...prev, ...pageItems]);
        } else {
          setList(pageItems);
        }
        setTotal(filtered.length);
        return;
      }

      if (pageNum === 1) setLoading(true);
      else setLoadingMore(true);

      try {
        const params = new URLSearchParams({
          page: String(pageNum),
          pageSize: '20',
        });
        if (searchKey.trim()) {
          params.set('keyword', searchKey.trim());
        }
        const resp = await apiGet<{ items: MemberOption[]; total: number }>(`/members?${params.toString()}`);
        const items = resp?.items || [];
        setSelectedMap((prev) => {
          const next = new Map(prev);
          items.forEach((item) => {
            next.set(item.id, item);
          });
          return next;
        });

        if (append) {
          setList((prev) => [...prev, ...items]);
        } else {
          setList(items);
        }
        setTotal(resp?.total ?? 0);
      } catch {
        if (!append) setList([]);
      } finally {
        setLoading(false);
        setLoadingMore(false);
      }
    },
    [staticMembers],
  );

  useEffect(() => {
    if (!open) return;
    const timer = setTimeout(() => {
      setPage(1);
      void fetchMembers(keyword, 1, false);
    }, keyword.trim() ? 200 : 0);
    return () => clearTimeout(timer);
  }, [open, fetchMembers, keyword]);

  const handleScroll = (e: React.UIEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 35) {
      if (list.length < total && !loadingMore && !loading) {
        const nextPage = page + 1;
        setPage(nextPage);
        void fetchMembers(keyword, nextPage, true);
      }
    }
  };

  useEffect(() => {
    if (!open) return;
    const handleOutside = (e: MouseEvent | TouchEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('touchstart', handleOutside, { passive: true });
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('touchstart', handleOutside);
    };
  }, [open]);

  const triggerChange = (nextIds: string[], nextMembers: MemberOption[]) => {
    if (!multiple) {
      onChange?.(nextIds[0] || '', nextMembers);
    } else {
      onChange?.(nextIds, nextMembers);
    }
  };

  const handleSelect = (member: MemberOption) => {
    setSelectedMap((prev) => new Map(prev).set(member.id, member));
    onSelectMember?.(member);

    if (!multiple) {
      triggerChange([member.id], [member]);
      setOpen(false);
      setKeyword('');
    } else {
      const isSelected = normalizedValue.includes(member.id);
      const nextIds = isSelected ? normalizedValue.filter((id) => id !== member.id) : [...normalizedValue, member.id];
      const nextMembers = nextIds
        .map((id) => selectedMap.get(id) || (id === member.id ? member : ({ id, name: id } as MemberOption)))
        .filter(Boolean);
      triggerChange(nextIds, nextMembers);
      setKeyword('');
    }
  };

  const handleRemoveTag = (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    const nextIds = normalizedValue.filter((v) => v !== id);
    const nextMembers = nextIds.map((vid) => selectedMap.get(vid) || ({ id: vid, name: vid } as MemberOption));
    triggerChange(nextIds, nextMembers);
  };

  return (
    <div ref={containerRef} className={cn('relative w-full', className)}>
      <div
        onClick={() => {
          if (!isInteracting) {
            setOpen(true);
            inputRef.current?.focus();
          }
        }}
        className={cn(
          'w-full rounded-md border border-input bg-background text-xs text-foreground cursor-pointer transition-all flex items-center gap-1.5 focus-within:ring-1 focus-within:ring-ring focus-within:border-ring',
          multiple
            ? 'min-h-9 max-h-28 overflow-y-auto px-3 py-1.5 flex-wrap'
            : isCompact
              ? 'h-8 px-2.5 py-0 flex-nowrap overflow-hidden'
              : 'min-h-9 px-3 py-1.5 flex-nowrap overflow-hidden',
          disabled && 'opacity-50 cursor-not-allowed bg-muted/30',
        )}
      >
        {multiple &&
          normalizedValue.map((id) => {
            const m = selectedMap.get(id);
            return (
              <Badge
                key={id}
                variant="secondary"
                className="text-[11px] h-6 px-1.5 gap-1 bg-muted hover:bg-muted font-normal text-foreground"
              >
                <span>{getMemberLabel(m, id)}</span>
                {!isInteracting && (
                  <button
                    type="button"
                    onClick={(e) => handleRemoveTag(id, e)}
                    className="hover:text-destructive transition-colors rounded-xs"
                  >
                    <X className="h-3 w-3" />
                  </button>
                )}
              </Badge>
            );
          })}

        {!multiple && normalizedValue.length > 0 && !keyword && (
          <Badge
            variant="secondary"
            className="text-[11px] h-5.5 px-1.5 gap-1 bg-primary/10 text-primary border border-primary/20 font-medium shrink-0 max-w-[120px]"
          >
            <User className="h-3 w-3 shrink-0" />
            <span className="truncate">{getMemberLabel(selectedMap.get(normalizedValue[0]), normalizedValue[0])}</span>
            {!isInteracting && allowClear && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  triggerChange([], []);
                }}
                className="hover:text-destructive transition-colors rounded-xs ml-0.5 shrink-0"
                title={t('ui:memberPicker.clearSelection', '清空选择')}
              >
                <X className="h-3 w-3" />
              </button>
            )}
          </Badge>
        )}

        <div className={cn('flex-1 flex items-center gap-1', multiple ? 'min-w-[120px]' : 'min-w-0')}>
          <input
            ref={inputRef}
            type="text"
            value={keyword}
            disabled={isInteracting}
            onChange={(e) => {
              setKeyword(e.target.value);
              if (!open) setOpen(true);
            }}
            placeholder={
              normalizedValue.length === 0
                ? placeholder ||
                  (multiple
                    ? t('ui:memberPicker.searchMultiPlaceholder', '搜索姓名、手机号选择成员...')
                    : t('ui:memberPicker.selectPlaceholder', '选择成员...'))
                : multiple
                  ? t('ui:memberPicker.continueSearchPlaceholder', '继续搜索添加...')
                  : t('ui:memberPicker.replacePlaceholder', '搜索更换成员...')
            }
            className="w-full min-w-0 bg-transparent border-none outline-none text-xs placeholder:text-muted-foreground focus:outline-none truncate"
          />
        </div>

        {showTreeModal && !isInteracting && (
          <button
            type="button"
            tabIndex={-1}
            title={t('ui:memberPicker.treeBtnTitle', '从组织架构树按部门找人')}
            onClick={(e) => {
              e.stopPropagation();
              setOpen(false);
              setTreeModalOpen(true);
            }}
            className="p-1 rounded text-muted-foreground hover:text-primary hover:bg-primary/10 cursor-pointer transition-colors shrink-0"
          >
            <FolderTree className="h-3.5 w-3.5" />
          </button>
        )}

        <ChevronDown className={cn('h-3.5 w-3.5 text-muted-foreground shrink-0 transition-transform', open && 'rotate-180')} />
      </div>

      {open && (
        <div className="absolute top-full left-0 mt-1 min-w-[280px] w-full rounded-md border border-border bg-popover shadow-md z-50 overflow-hidden text-xs">
          {/* 顶部统计与分组提示栏 */}
          <div className="flex items-center justify-between gap-2 px-3 py-1.5 bg-muted/40 border-b border-border/40 text-[11px] text-muted-foreground select-none whitespace-nowrap">
            <span>
              {t('ui:memberPicker.loadedCount', {
                loaded: list.length,
                total,
                defaultValue: `已加载 ${list.length} / 共 ${total} 人`,
              })}
            </span>
            <span className="text-[10px] opacity-80">{t('ui:memberPicker.scrollHint', '滚动加载更多 · 支持检索')}</span>
          </div>

          <div onScroll={handleScroll} className="max-h-60 overflow-y-auto p-1 divide-y divide-border/30">
            {loading ? (
              <div className="flex items-center justify-center py-6 text-muted-foreground gap-2">
                <Loader2 className="h-4 w-4 animate-spin text-primary" />
                <span>{t('ui:memberPicker.loadingMembers', '正在加载成员...')}</span>
              </div>
            ) : list.length === 0 ? (
              <div className="py-6 text-center text-muted-foreground">{t('ui:memberPicker.noMatch', '未找到匹配成员')}</div>
            ) : (
              <>
                {list.map((m) => {
                  const isSelected = normalizedValue.includes(m.id);
                  const isExcluded = excludeIds.includes(m.id);
                  return (
                    <div
                      key={m.id}
                      onClick={() => !isExcluded && handleSelect(m)}
                      className={cn(
                        'flex items-center justify-between p-2 rounded-sm transition-colors cursor-pointer select-none',
                        isExcluded
                          ? 'opacity-40 cursor-not-allowed bg-muted/20'
                          : isSelected
                            ? 'bg-primary/10 text-primary font-medium hover:bg-primary/15'
                            : 'hover:bg-muted/70 hover:text-foreground',
                      )}
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <div className="h-6 w-6 rounded-full bg-primary/10 text-primary flex items-center justify-center font-bold text-[10px] shrink-0">
                          {(getMemberLabel(m, 'M')).slice(0, 1)}
                        </div>
                        <div className="flex flex-col min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="truncate">{getMemberLabel(m, m.id)}</span>
                            {m.isSuperAdmin && (
                              <Badge variant="outline" className="text-[9px] px-1 py-0 h-3.5 border-primary/30 text-primary shrink-0">
                                {t('ui:memberPicker.superAdmin', '超管')}
                              </Badge>
                            )}
                          </div>
                          {m.identifier && (
                            <span className="text-[10px] text-muted-foreground font-mono truncate">{m.identifier}</span>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center gap-1 shrink-0">
                        {isExcluded && <span className="text-[10px] text-muted-foreground">{t('ui:memberPicker.alreadyInGroup', '已在组内')}</span>}
                        {isSelected && <Check className="h-3.5 w-3.5 text-primary" />}
                      </div>
                    </div>
                  );
                })}
                {loadingMore && (
                  <div className="py-2 text-center text-xs text-muted-foreground flex items-center justify-center gap-1.5">
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" />
                    <span>{t('ui:memberPicker.loadingMore', '正在加载下一组成员...')}</span>
                  </div>
                )}
                {!loadingMore && list.length > 0 && list.length >= total && (
                  <div className="py-1.5 px-2 text-center text-[10px] text-muted-foreground bg-muted/30 border-t border-border/40 select-none">
                    {t('ui:memberPicker.loadedAll', {
                      total,
                      defaultValue: `已加载全量 ${total} 名候选成员`,
                    })}
                  </div>
                )}
              </>
            )}
          </div>

          {showTreeModal && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setOpen(false);
                setTreeModalOpen(true);
              }}
              className="w-full flex items-center justify-center gap-1.5 py-2 text-xs text-primary hover:bg-primary/10 border-t border-border/40 font-medium transition-colors cursor-pointer select-none bg-muted/20"
            >
              <FolderTree className="h-3.5 w-3.5" />
              <span>{t('ui:memberPicker.treeBtnFooter', '从组织架构树按部门找人…')}</span>
            </button>
          )}
        </div>
      )}

      {/* 组织架构树选人模态框 */}
      {showTreeModal && (
        <MemberTreeSelectModal
          open={treeModalOpen}
          onOpenChange={setTreeModalOpen}
          value={normalizedValue}
          multiple={multiple}
          excludeIds={excludeIds}
          onConfirm={(nextIds, nextMembers) => {
            setSelectedMap((prev) => {
              const next = new Map(prev);
              nextMembers.forEach((m) => {
                if (!next.has(m.id)) next.set(m.id, m);
              });
              return next;
            });
            triggerChange(nextIds, nextMembers);
          }}
        />
      )}
    </div>
  );
}
