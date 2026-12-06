import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Search,
  X,
  Building2,
  Check,
  Loader2,
  User,
  Users,
  FolderTree,
  ChevronsUpDown,
  ChevronsDownUp,
} from 'lucide-react';
import { cn } from '../../lib/utils.js';
import { OrgDeptTree } from './OrgDeptTree.js';
import { apiGet } from '../../http/client.js';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '../ui/dialog.js';
import { Button } from '../ui/button.js';
import { Input } from '../ui/input.js';
import { Badge } from '../ui/badge.js';

export interface DepartmentNode {
  id: string;
  name: string;
  code?: string | null;
  parentId?: string | null;
  sortOrder?: number;
  depth: number;
  children: DepartmentNode[];
}

export interface TreeMemberItem {
  id: string;
  name: string;
  identifier?: string;
  position?: string;
  isPrimary?: boolean;
  avatar?: string | null;
  deptName?: string;
}

export interface MemberTreeSelectModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 当前选中的成员 ID 列表（单选可传 string 或 string[]） */
  value?: string[] | string;
  /** 确认回调，返回选中的成员 ID 列表及对应的成员对象数组 */
  onConfirm: (selectedIds: string[], selectedMembers: TreeMemberItem[]) => void;
  /** 弹窗标题，默认“选择组织成员” */
  title?: string;
  /** 是否多选，默认 false */
  multiple?: boolean;
  /** 最多可选数量（可选） */
  maxCount?: number;
  /** 排除不可选的成员 ID 列表（如已在当前群组的成员） */
  excludeIds?: string[];
}

/** 辅助高亮搜索关键字 */
function HighlightText({ text, highlight }: { text: string; highlight: string }) {
  const regex = new RegExp(`(${highlight.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'gi');
  const parts = text.split(regex);
  return (
    <span>
      {parts.map((part, i) =>
        regex.test(part) ? (
          <span key={i} className="rounded bg-primary/20 text-primary font-semibold px-0.5">
            {part}
          </span>
        ) : (
          part
        ),
      )}
    </span>
  );
}

const DEFAULT_VALUE: string[] = [];
const DEFAULT_EXCLUDE_IDS: string[] = [];

/**
 * 现代企业级双栏组织架构选人弹窗：
 * 1. 【左栏】：部门拓扑树（按部门层级组织，支持展开/收起、深度缩进与部门编码）；
 * 2. 【右栏】：聚焦部门成员列表（按部门按需加载直属成员，避免万人组织一次性卡顿）；
 * 3. 【顶部全局检索】：输入姓名/手机号即时搜索，跨部门平铺展现；
 * 4. 【底部选择看板】：实时统计已选成员徽章与一键移除/清空；
 * 5. 【单选与多选自适应】：多选带复选框，单选纯净打勾且支持双击快速确认。
 */
export function MemberTreeSelectModal({
  open,
  onOpenChange,
  value = DEFAULT_VALUE,
  onConfirm,
  title,
  multiple = false,
  maxCount,
  excludeIds = DEFAULT_EXCLUDE_IDS,
}: MemberTreeSelectModalProps) {
  const { t } = useTranslation();
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [searchKey, setSearchKey] = useState('');
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());
  const [activeDeptId, setActiveDeptId] = useState<string>('');

  const [departments, setDepartments] = useState<DepartmentNode[]>([]);
  const [deptById, setDeptById] = useState<Map<string, DepartmentNode>>(new Map());
  const [treeRoots, setTreeRoots] = useState<DepartmentNode[]>([]);

  // 部门成员缓存 deptId -> TreeMemberItem[]
  const [deptMembersCache, setDeptMembersCache] = useState<Map<string, TreeMemberItem[]>>(new Map());
  const [loadingDepts, setLoadingDepts] = useState(false);
  const [loadingDeptMembers, setLoadingDeptMembers] = useState(false);

  // 全局搜索结果与缓存
  const [searchResults, setSearchResults] = useState<TreeMemberItem[]>([]);
  const [searching, setSearching] = useState(false);

  // 全局已知成员缓存 id -> TreeMemberItem
  const memberCacheRef = useRef<Map<string, TreeMemberItem>>(new Map());

  // 1. 同步外部选中的值
  const valueKey = Array.isArray(value) ? value.join(',') : String(value || '');
  useEffect(() => {
    if (open) {
      const normalized = Array.isArray(value)
        ? value.filter(Boolean).map(String)
        : typeof value === 'string' && value.trim()
        ? [value.trim()]
        : [];
      setSelectedIds(normalized);
      setSearchKey('');
    }
  }, [open, valueKey]);

  // 2. 加载组织架构部门树
  useEffect(() => {
    if (!open) return;
    let isMounted = true;

    async function loadDepts() {
      setLoadingDepts(true);
      try {
        const resp = await apiGet<any[]>('/org/departments');
        const rows = Array.isArray(resp) ? resp : (resp as any)?.data || [];
        if (!isMounted) return;

        const dMap = new Map<string, DepartmentNode>();
        rows.forEach((r: any) => {
          dMap.set(r.id, {
            id: r.id,
            name: r.name,
            code: r.code,
            parentId: r.parentId || r.parent_id,
            sortOrder: r.sortOrder ?? r.sort_order ?? 0,
            depth: 0,
            children: [],
          });
        });

        const roots: DepartmentNode[] = [];
        dMap.forEach((node) => {
          if (node.parentId && dMap.has(node.parentId)) {
            dMap.get(node.parentId)!.children.push(node);
          } else {
            roots.push(node);
          }
        });

        // 递归计算深度与排序
        const processTree = (nodes: DepartmentNode[], depth: number) => {
          nodes.sort((a, b) => a.sortOrder! - b.sortOrder!);
          nodes.forEach((n) => {
            n.depth = depth;
            processTree(n.children, depth + 1);
          });
        };
        processTree(roots, 0);

        setDepartments(rows);
        setDeptById(dMap);
        setTreeRoots(roots);

        // 默认激活第一个部门并展开
        if (roots.length > 0) {
          setActiveDeptId(roots[0].id);
          const initialExpanded = new Set<string>();
          roots.forEach((r) => {
            initialExpanded.add(r.id);
            r.children.forEach((c) => initialExpanded.add(c.id));
          });
          setExpandedIds(initialExpanded);
        }
      } catch {
        // ignore
      } finally {
        if (isMounted) setLoadingDepts(false);
      }
    }

    void loadDepts();
    return () => {
      isMounted = false;
    };
  }, [open]);

  // 3. 聚焦部门时按需加载直属成员
  useEffect(() => {
    if (!open || !activeDeptId) return;
    if (deptMembersCache.has(activeDeptId)) return;

    let isMounted = true;
    async function loadDeptMembers() {
      setLoadingDeptMembers(true);
      try {
        const resp = await apiGet<any[]>(`/org/departments/${activeDeptId}/members`);
        const rows = Array.isArray(resp) ? resp : (resp as any)?.data || [];
        if (!isMounted) return;

        const currentDept = deptById.get(activeDeptId);
        const mapped: TreeMemberItem[] = rows.map((r: any) => {
          const item: TreeMemberItem = {
            id: r.member_id || r.memberId || r.id,
            name: r.name || r.member_id || r.id,
            position: r.position,
            isPrimary: r.is_primary,
            identifier: r.identifier || r.phone,
            avatar: r.avatar,
            deptName: currentDept?.name,
          };
          memberCacheRef.current.set(item.id, item);
          return item;
        });

        setDeptMembersCache((prev) => new Map(prev).set(activeDeptId, mapped));
      } catch {
        // ignore
      } finally {
        if (isMounted) setLoadingDeptMembers(false);
      }
    }

    void loadDeptMembers();
    return () => {
      isMounted = false;
    };
  }, [open, activeDeptId, deptMembersCache, deptById]);

  // 4. 全局搜索防抖处理
  useEffect(() => {
    if (!open) return;
    const term = searchKey.trim();
    if (!term) {
      setSearchResults([]);
      return;
    }

    let isMounted = true;
    const timer = setTimeout(async () => {
      setSearching(true);
      try {
        const resp = await apiGet<{ items: any[]; total: number }>(
          `/members?keyword=${encodeURIComponent(term)}&pageSize=50`,
        );
        if (!isMounted) return;
        const items = resp?.items || [];
        const mapped: TreeMemberItem[] = items.map((m) => {
          const item: TreeMemberItem = {
            id: m.id,
            name: m.name || m.username || m.id,
            identifier: m.identifier,
            avatar: m.avatar,
          };
          memberCacheRef.current.set(item.id, item);
          return item;
        });
        setSearchResults(mapped);
      } catch {
        if (isMounted) setSearchResults([]);
      } finally {
        if (isMounted) setSearching(false);
      }
    }, 250);

    return () => {
      isMounted = false;
      clearTimeout(timer);
    };
  }, [open, searchKey]);

  // 切换部门展开状态
  const toggleExpand = (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const expandAll = () => {
    const all = new Set<string>();
    const rec = (nodes: DepartmentNode[]) => {
      for (const n of nodes) {
        all.add(n.id);
        if (n.children.length) rec(n.children);
      }
    };
    rec(treeRoots);
    setExpandedIds(all);
  };

  const collapseAll = () => {
    setExpandedIds(new Set());
  };

  // 选择 / 反选人员
  const handleToggleMember = (item: TreeMemberItem) => {
    if (excludeIds.includes(item.id)) return;
    memberCacheRef.current.set(item.id, item);

    if (!multiple) {
      setSelectedIds([item.id]);
      return;
    }

    setSelectedIds((prev) => {
      if (prev.includes(item.id)) {
        return prev.filter((id) => id !== item.id);
      }
      if (typeof maxCount === 'number' && prev.length >= maxCount) {
        return prev;
      }
      return [...prev, item.id];
    });
  };

  // 双击人员快捷确认（单选模式）
  const handleDoubleClickMember = (item: TreeMemberItem) => {
    if (!multiple && !excludeIds.includes(item.id)) {
      memberCacheRef.current.set(item.id, item);
      onConfirm([item.id], [item]);
      onOpenChange(false);
    }
  };

  // 确定提交
  const handleConfirm = () => {
    const selectedMembers = selectedIds.map(
      (id) => memberCacheRef.current.get(id) || { id, name: id },
    );
    onConfirm(selectedIds, selectedMembers);
    onOpenChange(false);
  };

  const activeDept = deptById.get(activeDeptId);
  const activeMembers = deptMembersCache.get(activeDeptId) || [];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[760px] p-0 gap-0 overflow-hidden flex flex-col h-[580px] rounded-xl">
        {/* 弹窗头部 */}
        <DialogHeader className="px-5 py-3 border-b border-border/70 flex flex-row items-center justify-between shrink-0">
          <DialogTitle className="flex items-center gap-2 text-base font-semibold">
            <Users className="h-4.5 w-4.5 text-primary" />
            <span>{title || t('ui:memberPicker.modalTitle', '选择组织成员')}</span>
          </DialogTitle>
          <span className="text-xs text-muted-foreground pr-6 font-normal">
            {t('ui:memberPicker.modalHint', '按部门定位或搜索，双击可快捷确认')}
          </span>
        </DialogHeader>

        {/* 顶部全局搜索输入框 */}
        <div className="px-5 py-2.5 bg-muted/20 border-b border-border/60 shrink-0">
          <div className="relative flex items-center">
            <Search className="absolute left-3 h-4 w-4 text-muted-foreground pointer-events-none" />
            <Input
              value={searchKey}
              onChange={(e) => setSearchKey(e.target.value)}
              placeholder={t('ui:memberPicker.modalSearchPlaceholder', '搜索成员姓名、手机号进行跨部门全局检索...')}
              className="h-9 pl-9 pr-8 text-xs bg-background shadow-xs"
            />
            {searchKey && (
              <button
                type="button"
                onClick={() => setSearchKey('')}
                className="absolute right-2.5 rounded-full p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* 主体区域 */}
        <div className="flex-1 flex min-h-0 overflow-hidden">
          {searchKey.trim() !== '' ? (
            /* 全局搜索结果平铺 */
            <div className="flex-1 flex flex-col min-h-0 bg-background p-3">
              <div className="flex items-center justify-between px-2 py-1.5 text-xs text-muted-foreground border-b border-border/50 mb-2">
                <span>
                  {t('ui:memberPicker.searchFoundCount', {
                    count: searchResults.length,
                    defaultValue: `共找到 ${searchResults.length} 位匹配人员`,
                  })}
                </span>
                <span className="text-[11px]">{t('ui:memberPicker.searchResultHint', '点击选择，双击直接确定')}</span>
              </div>
              <div className="flex-1 overflow-y-auto pr-1 space-y-1">
                {searching ? (
                  <div className="py-16 text-center text-xs text-muted-foreground flex items-center justify-center gap-2">
                    <Loader2 className="h-4 w-4 animate-spin text-primary" />
                    <span>{t('ui:memberPicker.searchingMembers', '正在检索成员...')}</span>
                  </div>
                ) : searchResults.length === 0 ? (
                  <div className="py-16 text-center text-xs text-muted-foreground">
                    {t('ui:memberPicker.noSearchMatch', {
                      keyword: searchKey,
                      defaultValue: `未找到与「${searchKey}」匹配的成员`,
                    })}
                  </div>
                ) : (
                  searchResults.map((m) => {
                    const isSelected = selectedIds.includes(m.id);
                    const isExcluded = excludeIds.includes(m.id);
                    return (
                      <div
                        key={m.id}
                        onClick={() => handleToggleMember(m)}
                        onDoubleClick={() => handleDoubleClickMember(m)}
                        className={cn(
                          'group flex items-center justify-between gap-3 px-3 py-2 rounded-lg border transition-all select-none',
                          isExcluded
                            ? 'opacity-40 cursor-not-allowed bg-muted/20 border-transparent'
                            : 'cursor-pointer hover:bg-accent/70 hover:border-border border-border/40',
                          isSelected && !isExcluded && 'bg-primary/10 border-primary/40 text-primary font-medium',
                        )}
                      >
                        <div className="flex items-center gap-2.5 min-w-0 flex-1">
                          <div className="h-7 w-7 rounded-full bg-primary/10 text-primary flex items-center justify-center font-bold text-xs shrink-0">
                            {m.name.slice(0, 1)}
                          </div>
                          <div className="flex flex-col min-w-0 flex-1">
                            <span className="text-xs truncate font-medium">
                              <HighlightText text={m.name} highlight={searchKey} />
                            </span>
                            {m.identifier && (
                              <span className="text-[10px] text-muted-foreground font-mono">
                                <HighlightText text={m.identifier} highlight={searchKey} />
                              </span>
                            )}
                          </div>
                        </div>

                        <div className="shrink-0 flex items-center gap-1.5">
                          {isExcluded && <span className="text-[10px] text-muted-foreground">{t('ui:memberPicker.alreadyInGroup', '已在组内')}</span>}
                          {!multiple ? (
                            isSelected && !isExcluded && <Check className="h-4 w-4 text-primary" />
                          ) : (
                            <div
                              className={cn(
                                'h-4 w-4 rounded border flex items-center justify-center transition-colors',
                                isSelected && !isExcluded ? 'border-primary bg-primary text-primary-foreground' : 'border-input bg-background',
                              )}
                            >
                              {isSelected && !isExcluded && <Check className="h-3 w-3 stroke-[3]" />}
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          ) : (
            /* 标准双栏视图：左侧架构树 + 右侧部门成员 */
            <>
              {/* 左栏：部门架构树 */}
              <div className="w-[260px] border-r border-border/70 flex flex-col bg-muted/10 shrink-0">
                <div className="flex items-center justify-between px-3 py-2 border-b border-border/50 text-xs font-semibold text-foreground">
                  <div className="flex items-center gap-1.5">
                    <Building2 className="h-3.5 w-3.5 text-primary" />
                    <span>{t('ui:memberPicker.orgStructure', '组织架构')}</span>
                  </div>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      title={t('ui:memberPicker.expandAll', '全部展开')}
                      onClick={expandAll}
                      className="p-1 rounded text-muted-foreground hover:bg-muted hover:text-foreground"
                    >
                      <ChevronsUpDown className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      title={t('ui:memberPicker.collapseAll', '全部折叠')}
                      onClick={collapseAll}
                      className="p-1 rounded text-muted-foreground hover:bg-muted hover:text-foreground"
                    >
                      <ChevronsDownUp className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>

                <div className="flex-1 overflow-y-auto p-2 space-y-0.5">
                  {loadingDepts ? (
                    <div className="py-12 text-center text-xs text-muted-foreground flex items-center justify-center gap-1.5">
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" />
                      <span>{t('ui:memberPicker.loadingDepts', '正在加载部门...')}</span>
                    </div>
                  ) : treeRoots.length === 0 ? (
                    <div className="py-12 text-center text-xs text-muted-foreground">{t('ui:memberPicker.noDepts', '暂无组织部门')}</div>
                  ) : (
                    <OrgDeptTree
                      nodes={treeRoots}
                      selectedId={activeDeptId}
                      onSelect={(dept) => setActiveDeptId(dept.id)}
                      expandedIds={expandedIds}
                      onToggleExpand={toggleExpand}
                    />
                  )}
                </div>
              </div>

              {/* 右栏：当前部门成员列表 */}
              <div className="flex-1 flex flex-col min-h-0 bg-background">
                {activeDept && (
                  <div className="px-4 py-2 border-b border-border/50 bg-muted/20 shrink-0 flex items-center justify-between">
                    <div className="flex items-center gap-1.5 text-xs text-foreground font-semibold">
                      <FolderTree className="h-3.5 w-3.5 text-primary shrink-0" />
                      <span>{activeDept.name}</span>
                      {activeDept.code && (
                        <Badge variant="outline" className="font-mono text-[9px] px-1 py-0 h-4">
                          {activeDept.code}
                        </Badge>
                      )}
                    </div>
                    <span className="text-[11px] text-muted-foreground">
                      {t('ui:memberPicker.directMembersCount', {
                        count: activeMembers.length,
                        defaultValue: `直属成员 ${activeMembers.length} 人`,
                      })}
                    </span>
                  </div>
                )}

                <div className="flex-1 overflow-y-auto p-3">
                  {loadingDeptMembers ? (
                    <div className="py-16 text-center text-xs text-muted-foreground flex items-center justify-center gap-2">
                      <Loader2 className="h-4 w-4 animate-spin text-primary" />
                      <span>{t('ui:memberPicker.loadingDeptMembers', '正在加载部门成员...')}</span>
                    </div>
                  ) : activeMembers.length === 0 ? (
                    <div className="py-16 text-center text-xs text-muted-foreground">{t('ui:memberPicker.noDeptMembers', '该部门下暂无直属成员')}</div>
                  ) : (
                    <div className="grid grid-cols-1 gap-1.5">
                      {activeMembers.map((member) => {
                        const isSelected = selectedIds.includes(member.id);
                        const isExcluded = excludeIds.includes(member.id);

                        return (
                          <div
                            key={member.id}
                            onClick={() => handleToggleMember(member)}
                            onDoubleClick={() => handleDoubleClickMember(member)}
                            className={cn(
                              'group flex items-center justify-between gap-3 px-3 py-2 rounded-lg border transition-all select-none',
                              isExcluded
                                ? 'opacity-40 cursor-not-allowed bg-muted/20 border-transparent'
                                : 'cursor-pointer hover:bg-accent/70 hover:border-border border-border/40',
                              isSelected && !isExcluded && 'bg-primary/10 border-primary/40 text-primary font-medium',
                            )}
                          >
                            <div className="flex items-center gap-2.5 min-w-0 flex-1">
                              <div className="h-7 w-7 rounded-full bg-primary/10 text-primary flex items-center justify-center font-bold text-xs shrink-0">
                                {member.name.slice(0, 1)}
                              </div>
                              <div className="flex flex-col min-w-0 flex-1">
                                <div className="flex items-center gap-1.5">
                                  <span className="text-xs truncate font-semibold">{member.name}</span>
                                  {member.position && (
                                    <span className="rounded bg-muted px-1.5 py-0.2 text-[9px] text-muted-foreground">
                                      {member.position}
                                    </span>
                                  )}
                                </div>
                                {member.identifier && (
                                  <span className="text-[10px] text-muted-foreground font-mono truncate">
                                    {member.identifier}
                                  </span>
                                )}
                              </div>
                            </div>

                            <div className="shrink-0 flex items-center gap-1.5">
                              {isExcluded && <span className="text-[10px] text-muted-foreground">{t('ui:memberPicker.alreadyInGroup', '已在组内')}</span>}
                              {!multiple ? (
                                isSelected && !isExcluded && <Check className="h-4 w-4 text-primary" />
                              ) : (
                                <div
                                  className={cn(
                                    'h-4 w-4 rounded border flex items-center justify-center transition-colors',
                                    isSelected && !isExcluded ? 'border-primary bg-primary text-primary-foreground' : 'border-input bg-background',
                                  )}
                                >
                                  {isSelected && !isExcluded && <Check className="h-3 w-3 stroke-[3]" />}
                                </div>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            </>
          )}
        </div>

        {/* 底部已选状态栏与操作按钮 */}
        <DialogFooter className="px-5 py-3 border-t border-border/70 bg-muted/10 flex flex-row items-center justify-between shrink-0">
          <div className="flex items-center gap-2 text-xs min-w-0 flex-1 mr-3">
            {selectedIds.length === 0 ? (
              <span className="text-muted-foreground">{t('ui:memberPicker.noneSelected', '当前未选择成员')}</span>
            ) : (
              <div className="flex items-center gap-2 min-w-0 flex-wrap">
                <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-primary/15 border border-primary/25 px-2 py-0.5 font-semibold text-primary text-[11px]">
                  <Users className="h-3 w-3" />
                  {t('ui:memberPicker.selectedCount', {
                    count: selectedIds.length,
                    defaultValue: `已选 ${selectedIds.length} 人`,
                  })}
                </span>
                <button
                  type="button"
                  onClick={() => setSelectedIds([])}
                  className="text-[11px] text-muted-foreground hover:text-destructive cursor-pointer transition-colors"
                >
                  {t('ui:memberPicker.clear', '清空')}
                </button>
              </div>
            )}
          </div>

          <div className="flex items-center gap-2">
            <Button variant="outline" size="sm" onClick={() => onOpenChange(false)}>
              {t('ui:memberPicker.cancel', '取消')}
            </Button>
            <Button size="sm" disabled={selectedIds.length === 0} onClick={handleConfirm}>
              {t('ui:memberPicker.confirmSelect', {
                count: selectedIds.length,
                defaultValue: `确定选择 (${selectedIds.length})`,
              })}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
