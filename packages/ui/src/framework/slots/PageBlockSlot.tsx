import React, { useMemo } from 'react';
import { usePageBlocks } from '../extensions/ExtensionContext.js';
import {
  resolveSlotPipeline,
  type PipelineSlotItem,
} from './slotPipeline.js';
import { SlotErrorBoundary } from './SlotErrorBoundary.js';
import { useAuthStore } from '../../stores/auth.store.js';

export interface DefaultPageBlock {
  blockId?: string;
  id?: string;
  component: React.ComponentType<{ context?: any; entity?: any }>;
  order?: 'before' | 'after' | 'replace';
  targetBlockId?: string;
  requiresPermission?: string[];
}

export interface PageBlockSlotProps {
  pageId?: string;
  slotId?: string;
  context?: any;
  entity?: any;
  defaultBlocks?: DefaultPageBlock[];
  permissions?: string[];
  className?: string;
}

/**
 * 页面卡片区块插槽容器（PageBlockSlot）
 * 挂载于详情页或工作台内容流，自动收集该页面注册的扩展卡片，执行流水线拓扑排序并纵向堆叠渲染
 */
export function PageBlockSlot({
  pageId,
  slotId,
  context,
  entity,
  defaultBlocks = [],
  permissions: propPermissions,
  className = 'flex flex-col gap-4',
}: PageBlockSlotProps) {
  const targetPageId = pageId || slotId || '';
  const effectiveContext = entity !== undefined ? entity : context;
  const storePermissions = useAuthStore((s) => s.permissions);
  const permissions = propPermissions || storePermissions;

  // 从扩展中心获取目标 pageId 的所有卡片区块项
  const rawPageBlocks = usePageBlocks(targetPageId);

  // 格式化为流水线标准项 (blockId/id -> id, targetBlockId/targetId -> targetId)
  const normalizedDefaults: PipelineSlotItem[] = useMemo(() => {
    return defaultBlocks.map((d: any) => ({
      id: d.blockId || d.id,
      component: d.component,
      order: d.order,
      targetId: d.targetBlockId || d.targetId,
      requiresPermission: d.requiresPermission,
    }));
  }, [defaultBlocks]);

  const normalizedExtensions: PipelineSlotItem[] = useMemo(() => {
    return rawPageBlocks.map((ext: any) => ({
      id: ext.blockId || ext.id,
      component: ext.component,
      order: ext.order,
      targetId: ext.targetBlockId || ext.targetId,
      requiresPermission: ext.requiresPermission,
    }));
  }, [rawPageBlocks]);

  // 运行流水线拓扑排序与降级引擎
  const sortedBlocks = useMemo(() => {
    return resolveSlotPipeline(normalizedDefaults, normalizedExtensions, {
      permissions,
    });
  }, [normalizedDefaults, normalizedExtensions, permissions]);

  if (sortedBlocks.length === 0) {
    return null;
  }

  return (
    <div
      data-slot="page-block-container"
      data-testid={`page-block-slot-${targetPageId}`}
      className={className}
    >
      {sortedBlocks.map((block) => {
        const Comp = block.component;
        return (
          <SlotErrorBoundary
            key={block.id}
            slotId={`${targetPageId}-blk-${block.id}`}
            entityId={effectiveContext?.id || effectiveContext?.entityId || null}
          >
            {({ reportAsyncError, currentToken }) => (
              <Comp
                context={effectiveContext}
                entity={effectiveContext}
                reportAsyncError={reportAsyncError}
                currentToken={currentToken}
              />
            )}
          </SlotErrorBoundary>
        );
      })}
    </div>
  );
}
