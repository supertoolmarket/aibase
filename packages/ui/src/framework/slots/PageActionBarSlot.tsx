import React, { useMemo } from 'react';
import { useActionBarItems } from '../extensions/ExtensionContext.js';
import {
  resolveSlotPipeline,
  type PipelineSlotItem,
} from './slotPipeline.js';
import { SlotErrorBoundary } from './SlotErrorBoundary.js';
import { useAuthStore } from '../../stores/auth.store.js';

export interface DefaultActionBarItem {
  id: string;
  component: React.ComponentType<{ context: any }>;
  order?: 'before' | 'after' | 'replace';
  targetItemId?: string;
  requiresPermission?: string[];
}

export interface PageActionBarSlotProps {
  pageId?: string;
  slotId?: string;
  context?: any;
  defaultItems?: DefaultActionBarItem[];
  permissions?: string[];
  className?: string;
}

/**
 * 页面操作栏插槽容器（PageActionBarSlot）
 * 挂载于列表页或详情页标题右侧，自动收集该页面注册的操作栏按钮，执行流水线拓扑排序并渲染
 */
export function PageActionBarSlot({
  pageId,
  slotId,
  context,
  defaultItems = [],
  permissions: propPermissions,
  className = 'flex items-center gap-2',
}: PageActionBarSlotProps) {
  const targetPageId = pageId || slotId || '';
  const storePermissions = useAuthStore((s) => s.permissions);
  const permissions = propPermissions || storePermissions;

  // 从扩展中心获取目标 pageId 的所有扩展操作项
  const rawExtensionItems = useActionBarItems(targetPageId);

  // 格式化为流水线标准项
  const normalizedDefaults: PipelineSlotItem[] = useMemo(() => {
    return defaultItems.map((d: any) => ({
      id: d.id,
      component: d.component,
      order: d.order,
      targetId: d.targetItemId || d.targetId,
      requiresPermission: d.requiresPermission,
    }));
  }, [defaultItems]);

  const normalizedExtensions: PipelineSlotItem[] = useMemo(() => {
    return rawExtensionItems.map((ext: any) => ({
      id: ext.id,
      component: ext.component,
      order: ext.order,
      targetId: ext.targetItemId || ext.targetId,
      requiresPermission: ext.requiresPermission,
    }));
  }, [rawExtensionItems]);

  // 运行流水线拓扑排序与降级引擎
  const sortedItems = useMemo(() => {
    return resolveSlotPipeline(normalizedDefaults, normalizedExtensions, {
      permissions,
    });
  }, [normalizedDefaults, normalizedExtensions, permissions]);

  if (sortedItems.length === 0) {
    return null;
  }

  return (
    <div
      data-slot="page-action-bar-container"
      data-testid={`action-bar-slot-${targetPageId}`}
      className={className}
    >
      {sortedItems.map((item) => {
        const Comp = item.component;
        return (
          <SlotErrorBoundary
            key={item.id}
            slotId={`${targetPageId}-act-${item.id}`}
            entityId={context?.id ?? context?.entityId ?? null}
            fallback={null}
          >
            {({ reportAsyncError, currentToken }) => (
              <Comp
                context={context}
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
