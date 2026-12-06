import React, { useState, useEffect, useCallback } from 'react';
import { ChevronRight, ChevronDown, Building2, Network, FolderTree } from 'lucide-react';
import { cn } from '../../lib/utils.js';

export interface OrgDeptTreeItem {
  id: string;
  name: string;
  code?: string | null;
  isActive?: boolean;
  children?: OrgDeptTreeItem[];
}

export interface OrgDeptTreeProps<T extends OrgDeptTreeItem = OrgDeptTreeItem> {
  nodes: T[];
  selectedId?: string | null;
  onSelect: (node: T) => void;
  /** 受控展开节点 ID 集合；不传时内部自动默认全部展开 */
  expandedIds?: Set<string>;
  onToggleExpand?: (id: string, e: React.MouseEvent) => void;
  /** 是否显示编码徽标，默认 true（超长自动截断并悬停显示完整编码） */
  showCode?: boolean;
  className?: string;
}

function collectAllParentIds(list: OrgDeptTreeItem[], acc = new Set<string>()): Set<string> {
  for (const item of list) {
    if (item.children && item.children.length > 0) {
      acc.add(item.id);
      collectAllParentIds(item.children, acc);
    }
  }
  return acc;
}

/**
 * 统一企业组织架构部门树组件：
 * - 层级缩进 + 展开/折叠箭头 + 深度区分图标（Building2 / Network / FolderTree）
 * - 名称优先截断展示，长部门编码自动右对齐缩略（悬停显示完整编码）
 * - 柔和主色高亮选中态（bg-primary/10 text-primary），适配亮/暗双主题
 */
export function OrgDeptTree<T extends OrgDeptTreeItem = OrgDeptTreeItem>({
  nodes,
  selectedId,
  onSelect,
  expandedIds: controlledExpandedIds,
  onToggleExpand: controlledOnToggleExpand,
  showCode = true,
  className,
}: OrgDeptTreeProps<T>) {
  const [internalExpandedIds, setInternalExpandedIds] = useState<Set<string>>(() =>
    collectAllParentIds(nodes),
  );

  useEffect(() => {
    if (controlledExpandedIds) return;
    setInternalExpandedIds((prev) => {
      const next = new Set(prev);
      collectAllParentIds(nodes).forEach((id) => next.add(id));
      return next;
    });
  }, [nodes, controlledExpandedIds]);

  const activeExpanded = controlledExpandedIds ?? internalExpandedIds;

  const handleToggle = useCallback(
    (id: string, e: React.MouseEvent) => {
      e.stopPropagation();
      if (controlledOnToggleExpand) {
        controlledOnToggleExpand(id, e);
        return;
      }
      setInternalExpandedIds((prev) => {
        const next = new Set(prev);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
      });
    },
    [controlledOnToggleExpand],
  );

  const renderNode = (node: T, depth: number) => {
    const children = (node.children || []) as T[];
    const hasChildren = children.length > 0;
    const isExpanded = activeExpanded.has(node.id);
    const isSelected = selectedId === node.id;

    return (
      <div key={node.id} className="select-none text-xs">
        <div
          style={{ paddingLeft: `${depth * 14 + 4}px` }}
          className="flex items-center gap-0.5 mb-0.5"
        >
          {hasChildren ? (
            <button
              type="button"
              onClick={(e) => handleToggle(node.id, e)}
              aria-label={isExpanded ? '折叠子部门' : '展开子部门'}
              className="flex h-6 w-5 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-muted/70 hover:text-foreground transition-colors cursor-pointer"
            >
              {isExpanded ? (
                <ChevronDown className="h-3.5 w-3.5" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5" />
              )}
            </button>
          ) : (
            <span className="w-5 shrink-0" />
          )}

          <button
            type="button"
            onClick={() => onSelect(node)}
            title={node.code ? `${node.name} (${node.code})` : node.name}
            className={cn(
              'group flex flex-1 min-w-0 items-center justify-between gap-2 py-1.5 px-2 rounded-md transition-all cursor-pointer text-left',
              isSelected
                ? 'bg-primary/10 text-primary font-semibold'
                : 'text-foreground hover:bg-muted/60 font-medium',
              node.isActive === false && 'opacity-65',
            )}
          >
            <span className="flex items-center gap-1.5 min-w-0 flex-1">
              {depth === 0 ? (
                <Building2
                  className={cn('h-3.5 w-3.5 shrink-0', isSelected ? 'text-primary' : 'text-muted-foreground')}
                />
              ) : depth === 1 ? (
                <Network
                  className={cn('h-3.5 w-3.5 shrink-0', isSelected ? 'text-primary' : 'text-muted-foreground')}
                />
              ) : (
                <FolderTree
                  className={cn('h-3.5 w-3.5 shrink-0', isSelected ? 'text-primary' : 'text-muted-foreground')}
                />
              )}
              <span className="truncate">{node.name}</span>
            </span>

            {showCode && node.code && (
              <span
                className={cn(
                  'max-w-[76px] truncate rounded px-1.5 py-0.5 text-[10px] font-mono shrink-0',
                  isSelected
                    ? 'bg-primary/15 text-primary'
                    : 'bg-muted/70 text-muted-foreground group-hover:bg-muted',
                )}
              >
                {node.code}
              </span>
            )}
          </button>
        </div>

        {hasChildren && isExpanded && (
          <div className="ml-3 pl-1 border-l border-border/50 flex flex-col">
            {children.map((child) => renderNode(child, depth + 1))}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className={cn('space-y-0.5', className)}>
      {nodes.map((node) => renderNode(node, 0))}
    </div>
  );
}
