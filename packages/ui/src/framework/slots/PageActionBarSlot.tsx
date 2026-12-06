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

  const rawExtensionItems = useActionBarItems(targetPageId);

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
