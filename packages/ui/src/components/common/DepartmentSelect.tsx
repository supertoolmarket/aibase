import React, { useState, useEffect, useRef, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Building2,
  Network,
  FolderTree,
  ChevronDown,
  ChevronRight,
  Check,
  X,
  Loader2,
} from 'lucide-react';
import { cn } from '../../lib/utils.js';
import { apiGet } from '../../http/client.js';
import { useLocalName } from '../../lib/local-name.js';
import { Badge } from '../ui/badge.js';

export interface DepartmentOption {
  id: string;
  name: string;
  i18n_name?: Record<string, string> | null;
  i18nName?: Record<string, string> | null;
  code?: string | null;
  parentId?: string | null;
  parent_id?: string | null;
  sortOrder?: number;
  sort_order?: number;
  isActive?: boolean;
  children?: DepartmentOption[];
}

interface NormalizedDeptNode {
  id: string;
  name: string;
  code?: string | null;
  parentId: string | null;
  sortOrder: number;
  isActive?: boolean;
  fullLabel: string;
  depth: number;
  children: NormalizedDeptNode[];
}

export interface DepartmentSelectProps {
  value?: string[] | string | null;
  onChange?: (value: any, selectedOptions: DepartmentOption[]) => void;
  placeholder?: string;
  disabled?: boolean;
  readOnly?: boolean;
  className?: string;
  multiple?: boolean;
  allowClear?: boolean;
  staticDepartments?: DepartmentOption[];
}

function buildDepartmentTree(
  rawList: DepartmentOption[],
  resolveName: (item: DepartmentOption) => string,
): {
  roots: NormalizedDeptNode[];
  flat: NormalizedDeptNode[];
  byId: Map<string, NormalizedDeptNode>;
} {
  const rawMap = new Map<string, NormalizedDeptNode>();

  const ingest = (items: DepartmentOption[], inheritedParentId: string | null) => {
    for (const item of items) {
      if (!item?.id) continue;
      const parentId = item.parentId ?? item.parent_id ?? inheritedParentId ?? null;
      const displayName = resolveName(item) || item.name || String(item.id);
      if (!rawMap.has(item.id)) {
        rawMap.set(item.id, {
          id: String(item.id),
          name: displayName,
          code: item.code ?? null,
          parentId: parentId ? String(parentId) : null,
          sortOrder: Number(item.sortOrder ?? item.sort_order ?? 0),
          isActive: item.isActive,
          fullLabel: displayName,
          depth: 0,
          children: [],
        });
      }
      if (Array.isArray(item.children) && item.children.length > 0) {
        ingest(item.children, String(item.id));
      }
    }
  };

  ingest(rawList, null);

  const roots: NormalizedDeptNode[] = [];
  for (const node of rawMap.values()) {
    if (node.parentId && node.parentId !== node.id && rawMap.has(node.parentId)) {
      rawMap.get(node.parentId)!.children.push(node);
    } else {
      roots.push(node);
    }
  }

  const flat: NormalizedDeptNode[] = [];
  const visit = (nodes: NormalizedDeptNode[], prefix: string[], depth: number) => {
    nodes.sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
    for (const node of nodes) {
      const trail = [...prefix, node.name];
      node.fullLabel = trail.join(' / ');
      node.depth = depth;
      flat.push(node);
      if (node.children.length > 0) {
        visit(node.children, trail, depth + 1);
      }
    }
  };
  visit(roots, [], 0);

  const byId = new Map<string, NormalizedDeptNode>();
  for (const item of flat) byId.set(item.id, item);

  return { roots, flat, byId };
}

function collectExpandableIds(nodes: NormalizedDeptNode[], acc = new Set<string>()): Set<string> {
  for (const n of nodes) {
    if (n.children.length > 0) {
      acc.add(n.id);
      collectExpandableIds(n.children, acc);
    }
  }
  return acc;
}

/**
 * Hierarchical department selector matching MemberSelect visual grammar.
 * Supports single and multi-select, inline keyword filtering, and org-tree browsing.
 */
export function DepartmentSelect({
  value,
  onChange,
  placeholder,
  disabled = false,
  readOnly = false,
  className,
  multiple = false,
  allowClear = true,
  staticDepartments,
}: DepartmentSelectProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [keyword, setKeyword] = useState('');
  const [rawDepts, setRawDepts] = useState<DepartmentOption[]>(staticDepartments || []);
  const [loading, setLoading] = useState(false);
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());

  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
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

  useEffect(() => {
    if (staticDepartments) {
      setRawDepts(staticDepartments);
      return;
    }
    let active = true;
    setLoading(true);
    void apiGet<any>('/org/departments')
      .then((res) => {
        if (!active) return;
        const rows = Array.isArray(res) ? res : Array.isArray(res?.items) ? res.items : [];
        setRawDepts(rows);
      })
      .catch(() => {
        if (active) setRawDepts([]);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [staticDepartments]);

  const getLocalName = useLocalName();
  const { roots, flat, byId } = useMemo(
    () => buildDepartmentTree(rawDepts, (item) => getLocalName(item)),
    [rawDepts, getLocalName],
  );

  useEffect(() => {
    if (roots.length > 0) {
      setExpandedIds(collectExpandableIds(roots));
    }
  }, [roots]);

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

  const filteredFlat = useMemo(() => {
    const term = keyword.trim().toLowerCase();
    if (!term) return [];
    return flat.filter(
      (d) =>
        d.name.toLowerCase().includes(term) ||
        d.fullLabel.toLowerCase().includes(term) ||
        (d.code || '').toLowerCase().includes(term),
    );
  }, [flat, keyword]);

  const emitChange = (nextIds: string[]) => {
    const nextOptions: DepartmentOption[] = nextIds.map((id) => {
      const node = byId.get(id);
      return node ? { id: node.id, name: node.name, code: node.code, parentId: node.parentId } : { id, name: id };
    });
    if (multiple) {
      onChange?.(nextIds, nextOptions);
    } else {
      onChange?.(nextIds[0] || '', nextOptions);
    }
  };

  const handleSelectNode = (node: NormalizedDeptNode) => {
    if (multiple) {
      const exists = normalizedValue.includes(node.id);
      const nextIds = exists ? normalizedValue.filter((id) => id !== node.id) : [...normalizedValue, node.id];
      emitChange(nextIds);
      setKeyword('');
    } else {
      emitChange([node.id]);
      setOpen(false);
      setKeyword('');
    }
  };

  const handleClearItem = (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    const nextIds = multiple ? normalizedValue.filter((v) => v !== id) : [];
    emitChange(nextIds);
  };

  const toggleExpand = (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const renderDepthIcon = (depth: number, isSelected: boolean) => {
    const cls = cn('h-3.5 w-3.5 shrink-0', isSelected ? 'text-primary' : 'text-muted-foreground');
    if (depth === 0) return <Building2 className={cls} />;
    if (depth === 1) return <Network className={cls} />;
    return <FolderTree className={cls} />;
  };

  const renderTreeNodes = (nodes: NormalizedDeptNode[]) =>
    nodes.map((node) => {
      const hasChildren = node.children.length > 0;
      const isExpanded = expandedIds.has(node.id);
      const isSelected = normalizedValue.includes(node.id);
      return (
        <div key={node.id}>
          <div
            onClick={() => handleSelectNode(node)}
            style={{ paddingLeft: `${node.depth * 14 + 6}px` }}
            className={cn(
              'flex items-center justify-between gap-2 py-1.5 pr-2.5 rounded-sm transition-colors cursor-pointer select-none',
              isSelected ? 'bg-primary/10 text-primary font-medium hover:bg-primary/15' : 'hover:bg-muted/70 hover:text-foreground',
            )}
          >
            <div className="flex items-center gap-1.5 min-w-0 flex-1">
              {hasChildren ? (
                <button
                  type="button"
                  onClick={(e) => toggleExpand(node.id, e)}
                  className="flex h-5 w-5 shrink-0 items-center justify-center rounded hover:bg-muted text-muted-foreground"
                >
                  {isExpanded ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                </button>
              ) : (
                <span className="w-5 shrink-0" />
              )}
              {renderDepthIcon(node.depth, isSelected)}
              <span className="truncate">{node.name}</span>
              {node.code && (
                <span className="text-[10px] text-muted-foreground font-mono shrink-0">{node.code}</span>
              )}
            </div>
            {isSelected && <Check className="h-3.5 w-3.5 text-primary shrink-0" />}
          </div>
          {hasChildren && isExpanded && <div>{renderTreeNodes(node.children)}</div>}
        </div>
      );
    });

  if (readOnly) {
    const labels = normalizedValue.map((id) => byId.get(id)?.fullLabel || id);
    return (
      <div className={cn('w-full rounded-md border border-border bg-muted/40 px-3 py-2 text-sm text-foreground', className)}>
        {labels.length > 0 ? labels.join('、') : '—'}
      </div>
    );
  }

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
            : 'min-h-9 px-3 py-1.5 flex-nowrap overflow-hidden',
          disabled && 'opacity-50 cursor-not-allowed bg-muted/30',
        )}
      >
        {multiple &&
          normalizedValue.map((id) => {
            const dept = byId.get(id);
            return (
              <Badge
                key={id}
                variant="secondary"
                className="text-[11px] h-6 px-1.5 gap-1 bg-muted hover:bg-muted font-normal text-foreground"
                title={dept?.fullLabel || id}
              >
                <Building2 className="h-3 w-3 shrink-0 text-muted-foreground" />
                <span className="truncate max-w-[160px]">{dept?.fullLabel || id}</span>
                {!isInteracting && allowClear && (
                  <button
                    type="button"
                    onClick={(e) => handleClearItem(id, e)}
                    className="hover:text-destructive transition-colors rounded-xs"
                    title={t('ui:deptPicker.clearSelection', '清空选择')}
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
            className="text-[11px] h-5.5 px-1.5 gap-1 bg-primary/10 text-primary border border-primary/20 font-medium shrink-0 max-w-[220px]"
            title={byId.get(normalizedValue[0])?.fullLabel || normalizedValue[0]}
          >
            <Building2 className="h-3 w-3 shrink-0" />
            <span className="truncate">{byId.get(normalizedValue[0])?.fullLabel || normalizedValue[0]}</span>
            {!isInteracting && allowClear && (
              <button
                type="button"
                onClick={(e) => handleClearItem(normalizedValue[0], e)}
                className="hover:text-destructive transition-colors rounded-xs ml-0.5 shrink-0"
                title={t('ui:deptPicker.clearSelection', '清空选择')}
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
                    ? t('ui:deptPicker.selectMultiPlaceholder', '搜索或选择部门（支持多选）...')
                    : t('ui:deptPicker.selectPlaceholder', '请选择部门...'))
                : multiple
                  ? t('ui:deptPicker.continueSearchPlaceholder', '继续搜索添加部门...')
                  : t('ui:deptPicker.replacePlaceholder', '搜索更换部门...')
            }
            className="w-full min-w-0 bg-transparent border-none outline-none text-xs placeholder:text-muted-foreground focus:outline-none truncate"
          />
        </div>

        <ChevronDown className={cn('h-3.5 w-3.5 text-muted-foreground shrink-0 transition-transform', open && 'rotate-180')} />
      </div>

      {open && (
        <div className="absolute top-full left-0 mt-1 min-w-[260px] w-full rounded-md border border-border bg-popover shadow-md z-50 overflow-hidden text-xs">
          <div className="flex items-center justify-between gap-2 px-3 py-1.5 bg-muted/40 border-b border-border/40 text-[11px] text-muted-foreground select-none whitespace-nowrap">
            <span>
              {t('ui:deptPicker.totalCount', {
                total: flat.length,
                defaultValue: `共 ${flat.length} 个部门`,
              })}
            </span>
            <span className="text-[10px] opacity-80">{t('ui:deptPicker.treeHint', '支持组织层级选择与搜索')}</span>
          </div>

          <div className="max-h-64 overflow-y-auto p-1">
            {loading ? (
              <div className="flex items-center justify-center py-6 text-muted-foreground gap-2">
                <Loader2 className="h-4 w-4 animate-spin text-primary" />
                <span>{t('ui:deptPicker.loadingDepts', '正在加载部门...')}</span>
              </div>
            ) : keyword.trim() ? (
              filteredFlat.length === 0 ? (
                <div className="py-6 text-center text-muted-foreground">{t('ui:deptPicker.noMatch', '未找到匹配部门')}</div>
              ) : (
                filteredFlat.map((node) => {
                  const isSelected = normalizedValue.includes(node.id);
                  return (
                    <div
                      key={node.id}
                      onClick={() => handleSelectNode(node)}
                      className={cn(
                        'flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-sm transition-colors cursor-pointer select-none',
                        isSelected ? 'bg-primary/10 text-primary font-medium hover:bg-primary/15' : 'hover:bg-muted/70 hover:text-foreground',
                      )}
                    >
                      <div className="flex items-center gap-1.5 min-w-0">
                        {renderDepthIcon(node.depth, isSelected)}
                        <span className="truncate">{node.fullLabel}</span>
                      </div>
                      {isSelected && <Check className="h-3.5 w-3.5 text-primary shrink-0" />}
                    </div>
                  );
                })
              )
            ) : roots.length === 0 ? (
              <div className="py-6 text-center text-muted-foreground">{t('ui:deptPicker.noDepts', '暂无组织部门')}</div>
            ) : (
              renderTreeNodes(roots)
            )}
          </div>
        </div>
      )}
    </div>
  );
}
